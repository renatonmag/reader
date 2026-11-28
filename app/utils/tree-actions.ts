import type { InjectionKey } from 'vue'

/** What the wiki tree's context menus can do (F5). Provided by the workspace page. */
export interface TreeActions {
  /** **New page** on Sources. */
  newPage(): void
  /** **Open** on a text source. */
  open(path: string): void
  /** **Delete…** on a pasted-text source. */
  deleteSource(path: string): void
  /** False while a page can't be created (an agent run, a create in flight). */
  canCreate(): boolean
}

export const TREE_ACTIONS: InjectionKey<TreeActions> = Symbol('tree-actions')
