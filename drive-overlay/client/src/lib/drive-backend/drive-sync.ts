import { googleDrive } from './drive-api'
import { detectBookFormat, mimeTypeForFormat, parseBookFile } from './book-parser'
import { enrichBookMetadataOnline } from './metadata-enricher'
import {
  localStore,
  type LibrarySnapshot,
  type LocalBookRecord,
} from './local-db'

export interface DriveSyncStatus {
  connected: boolean
  syncing: boolean
  userEmail: string | null
  userName: string | null
  lastSyncedAt: string | null
  bookCount: number
  lastError: string | null
}

let syncing = false
let lastError: string | null = null
let pushTimer: ReturnType<typeof setTimeout> | null = null

export async function getSyncStatus(): Promise<DriveSyncStatus> {
  const cfg = googleDrive.getConfig()
  const snap = await localStore.getSnapshot()
  return {
    connected: googleDrive.isConnected(),
    syncing,
    userEmail: cfg.userEmail,
    userName: cfg.userName,
    lastSyncedAt: cfg.lastSyncedAt,
    bookCount: snap.books.length,
    lastError,
  }
}

export function scheduleDrivePush(): void {
  if (!googleDrive.isConnected()) return
  if (pushTimer !== null) clearTimeout(pushTimer)
  pushTimer = setTimeout(() => {
    pushTimer = null
    void pushSnapshotToDrive().catch((err) => {
      lastError = err instanceof Error ? err.message : String(err)
    })
  }, 1500)
}

export async function pushSnapshotToDrive(): Promise<void> {
  if (!googleDrive.isConnected()) return
  const snap = await localStore.getSnapshot()
  await googleDrive.writeLibrarySnapshot(snap)
  lastError = null
}

export async function importBookBlob(
  blob: Blob,
  fileName: string,
  existingDriveFileId: string | null = null,
): Promise<LocalBookRecord> {
  const snap = await localStore.getSnapshot()
  const parsed = await parseBookFile(blob, fileName)
  const now = new Date().toISOString()

  // Play Books-grade client-side metadata & cover enrichment if cover or description is missing
  if (!parsed.coverBlob || !parsed.description) {
    const enriched = await enrichBookMetadataOnline(
      parsed.title,
      parsed.authors[0],
      !parsed.coverBlob,
    )
    if (enriched) {
      if (!parsed.description && enriched.description) parsed.description = enriched.description
      if (!parsed.publisher && enriched.publisher) parsed.publisher = enriched.publisher
      if (!parsed.isbn && enriched.isbn13) parsed.isbn = enriched.isbn13
      if (parsed.authors[0] === 'Unknown Author' && enriched.authors?.length) {
        parsed.authors = enriched.authors
      }
      if (!parsed.coverBlob && enriched.coverBlob) {
        parsed.coverBlob = enriched.coverBlob
        parsed.coverMimeType = enriched.coverMimeType || 'image/jpeg'
      }
    }
  }

  const bookId = snap.nextId++
  const fileId = snap.nextId++

  let driveFileId = existingDriveFileId
  let coverDriveFileId: string | null = null

  await localStore.putBlob(`file:${fileId}`, blob)
  if (parsed.coverBlob) {
    await localStore.putBlob(`cover:${bookId}`, parsed.coverBlob)
  }

  if (googleDrive.isConnected()) {
    try {
      const { booksFolderId, coversFolderId } = await googleDrive.ensureWorkspaceFolders()
      if (!driveFileId) {
        const uploaded = await googleDrive.uploadFile(
          booksFolderId,
          fileName,
          blob,
          mimeTypeForFormat(parsed.format),
        )
        driveFileId = uploaded.id
      }
      if (parsed.coverBlob) {
        const ext = parsed.coverMimeType?.includes('png') ? 'png' : 'jpg'
        const coverUploaded = await googleDrive.uploadFile(
          coversFolderId,
          `${bookId}.${ext}`,
          parsed.coverBlob,
          parsed.coverMimeType || 'image/jpeg',
        )
        coverDriveFileId = coverUploaded.id
      }
    } catch (err) {
      lastError = err instanceof Error ? err.message : String(err)
    }
  }

  const authors = parsed.authors.map((name, idx) => ({
    id: bookId * 10 + idx + 1,
    name,
  }))

  const series = parsed.seriesName
    ? [{ id: bookId * 10 + 9, name: parsed.seriesName, index: parsed.seriesIndex }]
    : []

  const record: LocalBookRecord = {
    id: bookId,
    libraryId: 1,
    title: parsed.title,
    sortTitle: parsed.title.replace(/^(the|a|an)\s+/i, '').trim() || parsed.title,
    subtitle: null,
    description: parsed.description,
    language: parsed.language,
    publisher: parsed.publisher,
    publishedDate: null,
    isbn13: parsed.isbn,
    pageCount: null,
    authors,
    series,
    tags: [],
    genres: [],
    rating: null,
    personalNote: null,
    status: 'unread',
    progressPercent: 0,
    readingPosition: null,
    hasCover: Boolean(parsed.coverBlob),
    coverDriveFileId,
    files: [
      {
        id: fileId,
        bookId,
        fileName,
        format: parsed.format,
        mimeType: mimeTypeForFormat(parsed.format),
        sizeBytes: blob.size,
        driveFileId,
        cachedLocally: true,
        addedAt: now,
      },
    ],
    createdAt: now,
    updatedAt: now,
    lastReadAt: null,
  }

  snap.books.unshift(record)
  await localStore.saveSnapshot(snap)
  scheduleDrivePush()
  return record
}

export async function getBookFileBlob(fileId: number): Promise<{ blob: Blob; mimeType: string; fileName: string } | null> {
  const snap = await localStore.getSnapshot()
  let targetFile = null as LocalBookRecord['files'][number] | null
  for (const book of snap.books) {
    const f = book.files.find((x) => x.id === fileId)
    if (f) {
      targetFile = f
      break
    }
  }
  if (!targetFile) return null

  const cached = await localStore.getBlob(`file:${fileId}`)
  if (cached) {
    return { blob: cached, mimeType: targetFile.mimeType, fileName: targetFile.fileName }
  }

  if (targetFile.driveFileId && googleDrive.isConnected()) {
    const downloaded = await googleDrive.downloadFile(targetFile.driveFileId)
    await localStore.putBlob(`file:${fileId}`, downloaded)
    targetFile.cachedLocally = true
    await localStore.saveSnapshot(snap)
    return { blob: downloaded, mimeType: targetFile.mimeType, fileName: targetFile.fileName }
  }

  return null
}

export async function getBookCoverBlob(bookId: number): Promise<Blob | null> {
  const cached = await localStore.getBlob(`cover:${bookId}`)
  if (cached) return cached

  const snap = await localStore.getSnapshot()
  const book = snap.books.find((b) => b.id === bookId)
  if (!book?.coverDriveFileId || !googleDrive.isConnected()) return null

  const downloaded = await googleDrive.downloadFile(book.coverDriveFileId)
  await localStore.putBlob(`cover:${bookId}`, downloaded)
  return downloaded
}

function mergeSnapshots(local: LibrarySnapshot, remote: LibrarySnapshot): LibrarySnapshot {
  const mergedBooks = new Map<number, LocalBookRecord>()
  for (const b of remote.books) mergedBooks.set(b.id, b)
  for (const lb of local.books) {
    const rb = mergedBooks.get(lb.id)
    if (!rb) {
      mergedBooks.set(lb.id, lb)
    } else {
      // Last-write-wins per book based on updatedAt / lastReadAt
      const localTs = Date.parse(lb.updatedAt || lb.lastReadAt || '1970-01-01')
      const remoteTs = Date.parse(rb.updatedAt || rb.lastReadAt || '1970-01-01')
      mergedBooks.set(lb.id, localTs >= remoteTs ? lb : rb)
    }
  }

  const mergeById = <T extends { id: number }>(a: T[], b: T[]): T[] => {
    const map = new Map<number, T>()
    for (const item of b) map.set(item.id, item)
    for (const item of a) map.set(item.id, item)
    return Array.from(map.values())
  }

  return {
    version: Math.max(local.version, remote.version),
    updatedAt: new Date().toISOString(),
    nextId: Math.max(local.nextId, remote.nextId) + 1,
    books: Array.from(mergedBooks.values()),
    bookmarks: mergeById(local.bookmarks, remote.bookmarks),
    annotations: mergeById(local.annotations, remote.annotations),
    collections: mergeById(local.collections, remote.collections),
    sessions: mergeById(local.sessions, remote.sessions),
    readingProgressByFile: {
      ...(remote.readingProgressByFile || {}),
      ...(local.readingProgressByFile || {}),
    },
    userPreferences: { ...remote.userPreferences, ...local.userPreferences },
    readerDefaults: { ...remote.readerDefaults, ...local.readerDefaults },
    readerPreferences: { ...remote.readerPreferences, ...local.readerPreferences },
  }
}

export async function syncWithGoogleDrive(): Promise<DriveSyncStatus> {
  if (!googleDrive.isConnected()) {
    return getSyncStatus()
  }
  if (syncing) return getSyncStatus()

  syncing = true
  lastError = null
  try {
    await googleDrive.ensureWorkspaceFolders()
    const localSnap = await localStore.getSnapshot()

    // 1. Pull remote library snapshot & merge Phone <-> Tablet state
    const remoteRes = await googleDrive.readLibrarySnapshot<LibrarySnapshot>()
    let merged = remoteRes.data ? mergeSnapshots(localSnap, remoteRes.data) : localSnap

    // 2. Auto-discover any book files dropped directly into BookOrbit/books/ on Drive
    const driveFiles = await googleDrive.listBookFiles()
    const knownDriveIds = new Set<string>()
    for (const b of merged.books) {
      for (const f of b.files) {
        if (f.driveFileId) knownDriveIds.add(f.driveFileId)
      }
    }

    await localStore.saveSnapshot(merged)

    for (const df of driveFiles) {
      if (knownDriveIds.has(df.id)) continue
      try {
        const format = detectBookFormat(df.name)
        // Download smaller EPUB/CBZ for instant metadata+cover extraction; for huge files, register metadata lazily
        const sizeBytes = Number(df.size || 0)
        if (sizeBytes > 0 && sizeBytes <= 25 * 1024 * 1024) {
          const blob = await googleDrive.downloadFile(df.id)
          await importBookBlob(blob, df.name, df.id)
        } else {
          const current = await localStore.getSnapshot()
          const bookId = current.nextId++
          const fileId = current.nextId++
          const now = df.modifiedTime || new Date().toISOString()
          const cleanTitle = df.name.replace(/\.[^/.]+$/, '').replace(/_/g, ' ').trim()
          current.books.unshift({
            id: bookId,
            libraryId: 1,
            title: cleanTitle,
            sortTitle: cleanTitle,
            subtitle: null,
            description: null,
            language: 'en',
            publisher: null,
            publishedDate: null,
            isbn13: null,
            pageCount: null,
            authors: [{ id: bookId * 10 + 1, name: 'Google Drive' }],
            series: [],
            tags: [],
            genres: [],
            rating: null,
            personalNote: null,
            status: 'unread',
            progressPercent: 0,
            readingPosition: null,
            hasCover: false,
            coverDriveFileId: null,
            files: [
              {
                id: fileId,
                bookId,
                fileName: df.name,
                format,
                mimeType: mimeTypeForFormat(format),
                sizeBytes,
                driveFileId: df.id,
                cachedLocally: false,
                addedAt: now,
              },
            ],
            createdAt: now,
            updatedAt: now,
            lastReadAt: null,
          })
          await localStore.saveSnapshot(current)
        }
      } catch {
        // Continue importing other Drive files if one fails
      }
    }

    // 3. Upload any local-only books that don't yet exist on Drive
    merged = await localStore.getSnapshot()
    const { booksFolderId, coversFolderId } = await googleDrive.ensureWorkspaceFolders()
    for (const book of merged.books) {
      for (const file of book.files) {
        if (!file.driveFileId) {
          const blob = await localStore.getBlob(`file:${file.id}`)
          if (blob) {
            const uploaded = await googleDrive.uploadFile(booksFolderId, file.fileName, blob, file.mimeType)
            file.driveFileId = uploaded.id
          }
        }
      }
      if (book.hasCover && !book.coverDriveFileId) {
        const cover = await localStore.getBlob(`cover:${book.id}`)
        if (cover) {
          const uploaded = await googleDrive.uploadFile(
            coversFolderId,
            `${book.id}.jpg`,
            cover,
            cover.type || 'image/jpeg',
          )
          book.coverDriveFileId = uploaded.id
        }
      }
    }

    await localStore.saveSnapshot(merged)
    await googleDrive.writeLibrarySnapshot(merged)
    await googleDrive.checkDeltaChanges()
  } catch (err) {
    lastError = err instanceof Error ? err.message : String(err)
  } finally {
    syncing = false
  }
  return getSyncStatus()
}
