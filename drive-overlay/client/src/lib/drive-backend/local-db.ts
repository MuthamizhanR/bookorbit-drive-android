const DB_NAME = 'bookorbit-drive-local-v1'
const DB_VERSION = 1
const STATE_STORE = 'state'
const BLOB_STORE = 'blobs'
const STATE_KEY = 'library-snapshot'

export interface LocalBookFileRecord {
  id: number
  bookId: number
  fileName: string
  format: 'epub' | 'pdf' | 'cbz' | 'm4b' | 'mp3'
  mimeType: string
  sizeBytes: number
  driveFileId: string | null
  cachedLocally: boolean
  addedAt: string
}

export interface LocalBookRecord {
  id: number
  libraryId: number
  title: string
  sortTitle: string
  subtitle: string | null
  description: string | null
  language: string | null
  publisher: string | null
  publishedDate: string | null
  isbn13: string | null
  pageCount: number | null
  authors: Array<{ id: number; name: string }>
  series: Array<{ id: number; name: string; index: number | null }>
  tags: string[]
  genres: string[]
  rating: number | null
  personalNote: string | null
  status: 'unread' | 'reading' | 'read' | 'dnf' | 'paused'
  progressPercent: number
  readingPosition: Record<string, unknown> | null
  hasCover: boolean
  coverDriveFileId: string | null
  files: LocalBookFileRecord[]
  createdAt: string
  updatedAt: string
  lastReadAt: string | null
}

export interface LocalBookmarkRecord {
  id: number
  bookId: number
  bookFileId: number | null
  label: string
  cfi: string | null
  pageNumber: number | null
  progressPercent: number
  createdAt: string
}

export interface LocalAnnotationRecord {
  id: number
  bookId: number
  bookFileId: number | null
  text: string
  note: string | null
  color: string
  cfiRange: string | null
  chapterTitle: string | null
  createdAt: string
  updatedAt: string
}

export interface LocalCollectionRecord {
  id: number
  name: string
  description: string | null
  icon: string | null
  bookIds: number[]
  createdAt: string
  updatedAt: string
}

export interface LocalReadingSessionRecord {
  id: number
  bookId: number
  bookFileId: number
  startedAt: string
  endedAt: string
  durationSeconds: number
  pagesRead: number
}

export interface LibrarySnapshot {
  version: number
  updatedAt: string
  nextId: number
  books: LocalBookRecord[]
  bookmarks: LocalBookmarkRecord[]
  annotations: LocalAnnotationRecord[]
  collections: LocalCollectionRecord[]
  sessions: LocalReadingSessionRecord[]
  readingProgressByFile: Record<string, Record<string, unknown>>
  userPreferences: Record<string, unknown>
  readerDefaults: Record<string, unknown>
  readerPreferences: Record<string, Record<string, unknown>>
}

export function createEmptySnapshot(): LibrarySnapshot {
  return {
    version: 1,
    updatedAt: new Date().toISOString(),
    nextId: 100,
    books: [],
    bookmarks: [],
    annotations: [],
    collections: [],
    sessions: [],
    readingProgressByFile: {},
    userPreferences: {
      theme: {},
      display: {},
      locale: 'en',
    },
    readerDefaults: {
      epub: {
        fontSize: 18,
        lineHeight: 1.6,
        margin: 24,
        flow: 'paginated',
        theme: 'auto',
      },
      pdf: {
        zoom: 'fit-width',
        viewMode: 'single',
      },
      cbz: {
        fitMode: 'contain',
        readingDirection: 'ltr',
      },
    },
    readerPreferences: {},
  }
}

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains(STATE_STORE)) {
        db.createObjectStore(STATE_STORE)
      }
      if (!db.objectStoreNames.contains(BLOB_STORE)) {
        db.createObjectStore(BLOB_STORE)
      }
    }
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

export class LocalLibraryStore {
  private dbPromise: Promise<IDBDatabase> | null = null
  private snapshotCache: LibrarySnapshot | null = null

  private getDb(): Promise<IDBDatabase> {
    if (!this.dbPromise) this.dbPromise = openDb()
    return this.dbPromise
  }

  async getSnapshot(): Promise<LibrarySnapshot> {
    if (this.snapshotCache) return this.snapshotCache
    const db = await this.getDb()
    const loaded = await new Promise<LibrarySnapshot | null>((resolve, reject) => {
      const tx = db.transaction(STATE_STORE, 'readonly')
      const req = tx.objectStore(STATE_STORE).get(STATE_KEY)
      req.onsuccess = () => resolve((req.result as LibrarySnapshot | undefined) ?? null)
      req.onerror = () => reject(req.error)
    })
    this.snapshotCache = loaded ? { ...createEmptySnapshot(), ...loaded } : createEmptySnapshot()
    return this.snapshotCache
  }

  async saveSnapshot(snapshot: LibrarySnapshot): Promise<void> {
    snapshot.updatedAt = new Date().toISOString()
    this.snapshotCache = snapshot
    const db = await this.getDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STATE_STORE, 'readwrite')
      tx.objectStore(STATE_STORE).put(snapshot, STATE_KEY)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }

  async putBlob(key: string, blob: Blob): Promise<void> {
    const db = await this.getDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite')
      tx.objectStore(BLOB_STORE).put(blob, key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }

  async getBlob(key: string): Promise<Blob | null> {
    const db = await this.getDb()
    return new Promise<Blob | null>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readonly')
      const req = tx.objectStore(BLOB_STORE).get(key)
      req.onsuccess = () => resolve((req.result as Blob | undefined) ?? null)
      req.onerror = () => reject(req.error)
    })
  }

  async deleteBlob(key: string): Promise<void> {
    const db = await this.getDb()
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(BLOB_STORE, 'readwrite')
      tx.objectStore(BLOB_STORE).delete(key)
      tx.oncomplete = () => resolve()
      tx.onerror = () => reject(tx.error)
    })
  }
}

export const localStore = new LocalLibraryStore()
