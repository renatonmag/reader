import type { LockHolderKind } from '../../../shared/types'

/** An expected failure with an HTTP status and a stable error code. */
export class WikiError extends Error {
  /** Extra fields for the error body, e.g. the earlier source on `duplicate`. */
  extra?: Record<string, unknown>
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly field?: string,
  ) {
    super(message)
  }
}

const BUSY_MESSAGES: Record<LockHolderKind, string> = {
  run: 'The agent is updating this wiki. Try again when it finishes.',
  ingest: 'A source is being added to this wiki. Try again in a moment.',
  edit: 'This wiki is being changed. Try again in a moment.',
}

/** Someone else holds the wiki's lease: `409 run_active` for a run, `409 busy` otherwise. */
export class WikiBusyError extends WikiError {
  constructor(readonly holder: LockHolderKind, message = BUSY_MESSAGES[holder]) {
    super(409, holder === 'run' ? 'run_active' : 'busy', message)
    this.extra = { holder }
  }
}

/** A change the storage rules don't allow. Nothing was written. */
export class ChangeRuleError extends WikiError {
  constructor(message: string, readonly path?: string) {
    super(422, 'rule', message)
    if (path) this.extra = { path }
  }
}
