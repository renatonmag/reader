// Wiki templates (F2). Each is a folder in server/templates/<id>/ with a
// template.json manifest and the files it seeds (SCHEMA.md, wiki/welcome.md).
// They are bundled as Nitro server assets, so this file is server-only.
import type { WikiTemplateInfo } from '../../shared/types'
import type { RepoFile } from './wiki-repo'

export interface WikiTemplate extends WikiTemplateInfo {
  files: RepoFile[]
}

/** Display order in the picker. */
const ORDER = ['research', 'learning', 'market', 'project', 'blank']

let cache: Promise<WikiTemplate[]> | undefined

async function load(): Promise<WikiTemplate[]> {
  const storage = useStorage('assets:templates')
  const keys = await storage.getKeys()
  const byId = new Map<string, WikiTemplate>()
  const files = new Map<string, RepoFile[]>()

  for (const key of keys) {
    const [id, ...rest] = key.split(':')
    const relPath = rest.join('/')
    const raw = await storage.getItemRaw(key)
    const content = typeof raw === 'string' ? raw : Buffer.from(raw as Uint8Array).toString('utf8')
    if (relPath === 'template.json') {
      const manifest = JSON.parse(content) as WikiTemplateInfo
      byId.set(id!, { ...manifest, id: id!, files: [] })
    } else {
      files.set(id!, [...(files.get(id!) ?? []), { path: relPath, content }])
    }
  }
  for (const [id, t] of byId) t.files = files.get(id) ?? []
  return [...byId.values()].sort((a, b) => ORDER.indexOf(a.id) - ORDER.indexOf(b.id))
}

export function getWikiTemplates() {
  // Re-read in dev so template edits show up without a restart.
  if (import.meta.dev) return load()
  cache ??= load()
  return cache
}

export async function getWikiTemplate(id: string) {
  return (await getWikiTemplates()).find((t) => t.id === id)
}

/** The files a new wiki starts with: the template's, plus the common ones. */
export function seedFiles(template: WikiTemplate, wikiName: string, date = new Date()): RepoFile[] {
  const createdDate = date.toISOString().slice(0, 10)
  const fill = (s: string) => s.replaceAll('{{wikiName}}', wikiName).replaceAll('{{createdDate}}', createdDate)
  return [
    ...template.files.map((f) => ({ path: f.path, content: fill(f.content) })),
    {
      path: 'index.md',
      content: `# Index\n\nEvery page in this wiki, with a one-line summary. The agent keeps this list up to date.\n\n<!-- One line per page: - [[slug]]: summary -->\n`,
    },
    {
      path: 'log.md',
      content: `# Log\n\nWhat changed in this wiki and why, newest last. The agent only appends to it.\n\n## ${createdDate} · Created\n\nCreated from the *${template.name}* template.\n`,
    },
    { path: 'raw/.gitkeep', content: '' },
  ]
}
