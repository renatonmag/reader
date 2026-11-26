// Nitro auto-imports the wiki library's public API from here. The library
// itself lives in server/lib/wiki/, outside server/utils, so its internals
// aren't auto-imported.
export { TRASH_DAYS, WikiBusyError, WikiError, wikiAt, wikis, type WikiFile, type WikiHandle } from '../lib/wiki'
