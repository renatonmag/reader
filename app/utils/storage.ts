// Tiny IndexedDB wrapper for keeping the open PDF across reloads.
const DB = 'pdf-reader'
const STORE = 'files'

function open() {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB, 1)
    req.onupgradeneeded = () => req.result.createObjectStore(STORE)
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>) {
  const db = await open()
  return new Promise<T>((resolve, reject) => {
    const req = fn(db.transaction(STORE, mode).objectStore(STORE))
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export interface StoredPdf {
  id: string
  name: string
  data: ArrayBuffer
}

export const pdfStore = {
  save: (pdf: StoredPdf) => tx('readwrite', (s) => s.put(pdf, 'current')),
  load: () => tx<StoredPdf | undefined>('readonly', (s) => s.get('current')),
}

/** A note bundle: markdown files from one local folder, kept by relative path. */
export interface StoredBundle {
  id: string
  name: string
  notes: { path: string; text: string }[]
}

export const bundleStore = {
  save: (bundles: StoredBundle[]) =>
    tx('readwrite', (s) => s.put(JSON.parse(JSON.stringify(bundles)), 'bundles')),
  load: () => tx<StoredBundle[] | undefined>('readonly', (s) => s.get('bundles')),
}
