// Run stages for agent runs (F6). A run holds the wiki's lease for its whole
// duration and writes into `.runs/<runId>/` instead of the wiki: `put/` holds
// the pages it wrote, `deleted.json` the ones it removed. Reads go through
// the stage first. When the run ends, the stage becomes one `run.applied`
// change (no review); a failed or cancelled run is discarded and logged.
//
// The live wiki directory can't change while the run holds the lease, so the
// sandbox can mount it read-only as a stable snapshot.
import path from 'node:path'
import type { ActivityEntry } from '../../../shared/types'
import { getPool } from '../../utils/db'
import { activityTitle, insertActivity } from './activity'
import { applyChange, type ChangeOptions } from './changes'
import { ChangeRuleError } from './errors'
import { exists, listFiles, readText, removeTree, writeAtomic } from './files'
import { newId, resolveIn, runDir, runsRoot, wikiDir } from './layout'
import { assertHeld, type Lease } from './lock'
import { checkChange } from './rules'

export class RunStage {
  private readonly dir: string
  private readonly putRoot: string

  constructor(
    private readonly lease: Lease,
    readonly runId: string,
  ) {
    if (lease.holder.kind !== 'run') throw new Error('A run stage needs a run lease.')
    this.dir = runDir(runId)
    this.putRoot = path.join(this.dir, 'put')
  }

  private get wikiRoot() {
    return wikiDir(this.lease.wikiId)
  }

  private deleted(): Set<string> {
    const text = readText(runsRoot(), path.join(this.dir, 'deleted.json'))
    return new Set(text ? (JSON.parse(text) as string[]) : [])
  }

  private saveDeleted(set: Set<string>) {
    writeAtomic(runsRoot(), path.join(this.dir, 'deleted.json'), JSON.stringify([...set].sort()))
  }

  private abs(root: string, p: string) {
    const a = resolveIn(root, p)
    if (!a) throw new ChangeRuleError(`Invalid path: ${JSON.stringify(p)}`, p)
    return a
  }

  private live(p: string) {
    return readText(this.wikiRoot, this.abs(this.wikiRoot, p))
  }

  /** The file as the run sees it: its own write, else the live file; null if missing or deleted by the run. */
  async read(p: string): Promise<string | null> {
    if (!resolveIn(this.wikiRoot, p)) return null
    const staged = readText(runsRoot(), this.abs(this.putRoot, p))
    if (staged !== null) return staged
    if (this.deleted().has(p)) return null
    return this.live(p)
  }

  /** Every path as the run sees it. */
  async tree(): Promise<string[]> {
    const gone = this.deleted()
    const all = new Set([...listFiles(this.wikiRoot).filter((p) => !gone.has(p)), ...listFiles(this.putRoot)])
    return [...all].sort()
  }

  /** Writes a page in the stage. Checked against the agent's rules now, not only at the end. */
  async put(p: string, content: string) {
    await assertHeld(this.lease)
    checkChange('agent', [{ path: p, op: 'put', content, before: this.live(p) }])
    writeAtomic(runsRoot(), this.abs(this.putRoot, p), content)
    const gone = this.deleted()
    if (gone.delete(p)) this.saveDeleted(gone)
  }

  /** Deletes a page in the stage (a page the run wrote, or a live one). */
  async delete(p: string) {
    await assertHeld(this.lease)
    const stagedAbs = this.abs(this.putRoot, p)
    const live = this.live(p)
    if (live === null && !exists(stagedAbs)) throw new ChangeRuleError(`${p} doesn't exist.`, p)
    if (live !== null) checkChange('agent', [{ path: p, op: 'delete', before: live }])
    removeTree(stagedAbs)
    if (live !== null) {
      const gone = this.deleted()
      gone.add(p)
      this.saveDeleted(gone)
    }
  }

  /** Applies everything the run wrote as one `run.applied` change and removes the stage. Null if the run changed nothing. */
  async apply(summary: string, details: Record<string, unknown> = {}, opts: ChangeOptions = {}): Promise<ActivityEntry | null> {
    const gone = [...this.deleted()]
    const put = listFiles(this.putRoot)
      .map((p) => ({ path: p, content: readText(runsRoot(), this.abs(this.putRoot, p))! }))
      .filter((f) => f.content !== this.live(f.path))
    if (!put.length && !gone.length) {
      await this.discard('The run changed nothing.', details)
      return null
    }
    const entry = await applyChange(
      this.lease,
      { kind: 'run.applied', actor: 'agent', title: summary, details: { ...details, runId: this.runId }, put, delete: gone },
      opts,
    )
    removeTree(this.dir)
    return entry
  }

  /** Throws the stage away and logs `run.discarded` with the reason. */
  async discard(reason: string, details: Record<string, unknown> = {}) {
    removeTree(this.dir)
    await insertActivity(getPool(), {
      id: newId(),
      wikiId: this.lease.wikiId,
      at: new Date().toISOString(),
      kind: 'run.discarded',
      actor: 'agent',
      title: activityTitle(reason),
      details: { ...details, runId: this.runId },
      files: [],
    })
  }
}
