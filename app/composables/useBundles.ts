import { bundleStore, type StoredBundle } from '~/utils/storage'

export type Bundle = StoredBundle

/** A folder or note in the bundles tree. `path` is `<bundleId>/<path in bundle>`. */
export interface TreeNode {
  name: string
  path: string
  children?: TreeNode[]
  /** Wiki sources (F4): PDF sources get their own icon. */
  kind?: 'url' | 'pdf' | 'text'
  /** F6: the source's ingest status, shown as a dot. */
  ingest?: import('~~/shared/types').SourceIngest
}

let saveTimer: ReturnType<typeof setTimeout> | undefined

const MD = /\.(md|markdown)$/i
const SKIP = /(^|\/)(\.[^/]*|node_modules)(\/|$)/

/** Bundles of markdown notes picked from local folders (for testing), kept in IndexedDB. */
export function useBundles() {
  const bundles = useState<Bundle[]>('bundles', () => [])
  /** Tree path of the selected note, e.g. `my-notes/ideas/x.md`. */
  const selectedPath = useState<string | null>('selected-note', () => null)
  const loaded = useState('bundles-loaded', () => false)

  async function load() {
    if (loaded.value) return
    loaded.value = true
    bundles.value = (await bundleStore.load().catch(() => undefined)) ?? []
  }

  const persist = () => bundleStore.save(bundles.value)

  /** Files from `<input webkitdirectory>`: the picked folder becomes one bundle. */
  async function addFromFiles(files: FileList | File[]) {
    const md = [...files].filter((f) => {
      const rel = f.webkitRelativePath || f.name
      return MD.test(f.name) && !SKIP.test(rel)
    })
    if (md.length === 0) return 0
    const name = (md[0]!.webkitRelativePath || md[0]!.name).split('/')[0]!
    const notes = await Promise.all(
      md.map(async (f) => ({
        // Drop the root folder: paths are relative to the bundle.
        path: (f.webkitRelativePath || f.name).split('/').slice(1).join('/') || f.name,
        text: await f.text(),
      })),
    )
    notes.sort((a, b) => a.path.localeCompare(b.path))
    const bundle: Bundle = { id: name, name, notes }
    bundles.value = [...bundles.value.filter((b) => b.id !== name), bundle]
    await persist()
    return notes.length
  }

  /** Edits from the note editor. Kept in memory at once, saved to IndexedDB shortly after. */
  function updateNote(bundleId: string, path: string, text: string) {
    const note = bundles.value.find((b) => b.id === bundleId)?.notes.find((n) => n.path === path)
    if (!note || note.text === text) return
    note.text = text
    clearTimeout(saveTimer)
    saveTimer = setTimeout(persist, 400)
  }

  async function remove(id: string) {
    bundles.value = bundles.value.filter((b) => b.id !== id)
    if (selectedPath.value?.startsWith(`${id}/`)) selectedPath.value = null
    await persist()
  }

  /** The bundle and note a tree path points at, if it is a note. */
  function resolve(path: string | null) {
    if (!path) return null
    for (const bundle of bundles.value) {
      const prefix = `${bundle.id}/`
      if (!path.startsWith(prefix)) continue
      const note = bundle.notes.find((n) => n.path === path.slice(prefix.length))
      if (note) return { bundle, note }
    }
    return null
  }

  const selected = computed(() => resolve(selectedPath.value))

  /** One root folder per bundle, with its notes nested by folder. Folders first. */
  const tree = computed<TreeNode[]>(() =>
    bundles.value.map((b) => {
      const root: TreeNode = { name: b.name, path: b.id, children: [] }
      for (const note of b.notes) {
        let node = root
        const parts = note.path.split('/')
        parts.forEach((part, i) => {
          const path = `${node.path}/${part}`
          if (i === parts.length - 1) {
            node.children!.push({ name: part, path })
            return
          }
          let next = node.children!.find((c) => c.path === path && c.children)
          if (!next) {
            next = { name: part, path, children: [] }
            node.children!.push(next)
          }
          node = next
        })
      }
      const sort = (n: TreeNode) => {
        n.children?.sort((a, b) => Number(!!b.children) - Number(!!a.children) || a.name.localeCompare(b.name))
        n.children?.forEach(sort)
      }
      sort(root)
      return root
    }),
  )

  return { bundles, tree, selectedPath, selected, resolve, load, addFromFiles, updateNote, remove }
}

export const bundleDocId = (bundleId: string) => `bundle:${bundleId}`

/** What the chat list is scoped to: the bundle of the selected note, or the open PDF. */
export interface ChatScope {
  kind: 'bundle' | 'pdf'
  name: string
}
