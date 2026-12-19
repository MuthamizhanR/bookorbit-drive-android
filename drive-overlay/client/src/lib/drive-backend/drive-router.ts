import { googleDrive } from './drive-api'
import { extractEpubFile, parseEpubBookInfo } from './book-parser'
import {
  getBookCoverBlob,
  getBookFileBlob,
  getSyncStatus,
  importBookBlob,
  scheduleDrivePush,
  syncWithGoogleDrive,
} from './drive-sync'
import { localStore, type LocalBookRecord } from './local-db'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  })
}

function emptyResponse(status = 204): Response {
  return new Response(null, { status })
}

async function parseRequestJson(init?: RequestInit): Promise<Record<string, unknown>> {
  if (!init?.body) return {}
  if (typeof init.body === 'string') {
    try {
      return JSON.parse(init.body) as Record<string, unknown>
    } catch {
      return {}
    }
  }
  return {}
}

function buildAuthUser() {
  const cfg = googleDrive.getConfig()
  return {
    id: 1,
    username: cfg.userEmail?.split('@')[0] || 'reader',
    name: cfg.userName || 'BookOrbit Drive',
    email: cfg.userEmail || 'reader@drive.local',
    active: true,
    isSuperuser: true,
    isDefaultPassword: false,
    avatarUrl: cfg.userPicture || null,
    provisioningMethod: 'local',
    authenticationMethod: 'local',
    permissions: [
      'books:read',
      'books:write',
      'books:delete',
      'books:upload',
      'libraries:read',
      'libraries:write',
      'collections:read',
      'collections:write',
      'annotations:read',
      'annotations:write',
    ],
    settings: {
      showBookRequests: false,
      discoveryAcknowledged: true,
      syncReaderPreferences: true,
      syncThemePreferences: true,
      onboarding: { tourCompleted: true },
      achievementPreferences: { enabled: false },
    },
  }
}

function buildDefaultLibrary(bookCount: number) {
  const now = new Date().toISOString()
  return {
    id: 1,
    accessLevel: 'admin',
    name: googleDrive.isConnected() ? 'Google Drive Library' : 'My Library (Offline / Drive)',
    icon: 'cloud',
    displayOrder: 0,
    coverAspectRatio: '2:3',
    readOnly: false,
    watch: false,
    autoScanCronExpression: null,
    metadataPrecedence: ['epub', 'pdf', 'filename'],
    regexMetadata: null,
    formatPriority: ['epub', 'pdf', 'cbz', 'm4b', 'mp3'],
    allowedFormats: ['epub', 'pdf', 'cbz', 'cbr', 'm4b', 'mp3'],
    organizationMode: 'flat',
    addedAtSource: 'import',
    excludePatterns: [],
    readingThreshold: 5,
    markAsFinishedPercentComplete: 95,
    fileNamingPattern: null,
    fileWriteEnabled: false,
    fileWriteWriteCover: false,
    fileWriteEpubEnabled: false,
    fileWriteEpubMaxFileSizeMb: 50,
    fileWriteFb2Enabled: false,
    fileWriteFb2MaxFileSizeMb: 50,
    fileWritePdfEnabled: false,
    fileWritePdfMaxFileSizeMb: 100,
    fileWriteCbxEnabled: false,
    fileWriteCbxMaxFileSizeMb: 100,
    fileWriteKindleEnabled: false,
    fileWriteKindleMaxFileSizeMb: 50,
    fileWriteAudioEnabled: false,
    fileWriteAudioMaxFileSizeMb: 500,
    fileWriteAllFiles: false,
    fileWriteReadAlongEnabled: false,
    fileWriteReadAlongMaxFileSizeMb: 500,
    fileRenameEnabled: false,
    folders: [{ id: 1, path: 'Google Drive://BookOrbit/books' }],
    bookCount,
    workCount: bookCount,
    createdAt: now,
    updatedAt: now,
  }
}

function toBookOrbitBook(book: LocalBookRecord) {
  const primaryFile = book.files[0]
  return {
    id: book.id,
    libraryId: book.libraryId,
    title: book.title,
    sortTitle: book.sortTitle,
    subtitle: book.subtitle,
    description: book.description,
    language: book.language,
    publisher: book.publisher,
    publishedDate: book.publishedDate,
    isbn13: book.isbn13,
    pageCount: book.pageCount,
    authors: book.authors,
    series: book.series,
    tags: book.tags.map((name, i) => ({ id: i + 1, name })),
    genres: book.genres.map((name, i) => ({ id: i + 1, name })),
    rating: book.rating,
    personalNote: book.personalNote,
    status: book.status,
    readingStatus: book.status,
    progressPercent: book.progressPercent,
    percentComplete: book.progressPercent,
    readingPosition: book.readingPosition,
    hasCover: book.hasCover,
    coverUrl: book.hasCover ? `/api/v1/books/${book.id}/cover` : null,
    primaryFormat: primaryFile?.format || 'epub',
    formats: book.files.map((f) => f.format),
    files: book.files.map((f) => ({
      id: f.id,
      bookId: f.bookId,
      fileName: f.fileName,
      format: f.format,
      mimeType: f.mimeType,
      fileSize: f.sizeBytes,
      sizeBytes: f.sizeBytes,
      isPrimary: f.id === primaryFile?.id,
      driveFileId: f.driveFileId,
      cachedLocally: f.cachedLocally,
      createdAt: f.addedAt,
    })),
    createdAt: book.createdAt,
    updatedAt: book.updatedAt,
    addedAt: book.createdAt,
    lastReadAt: book.lastReadAt,
  }
}

export async function handleDriveApiRequest(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  const url = new URL(rawUrl, window.location.origin)
  const path = url.pathname.replace(/\/+$/, '')
  const method = (init?.method || (input instanceof Request ? input.method : 'GET')).toUpperCase()

  // --- Custom Google Drive Sync & Bridge Endpoints ---
  if (path === '/api/v1/drive/status') {
    return jsonResponse(await getSyncStatus())
  }
  if (path === '/api/v1/drive/sync' && method === 'POST') {
    return jsonResponse(await syncWithGoogleDrive())
  }
  if (path === '/api/v1/drive/connect' && method === 'POST') {
    const body = await parseRequestJson(init)
    if (typeof body.accessToken === 'string' && body.accessToken.trim()) {
      googleDrive.saveConfig({
        accessToken: body.accessToken.trim(),
        expiresAt: Date.now() + 55 * 60 * 1000,
      })
      try {
        await googleDrive.fetchUserProfile()
      } catch {
        // Profile fetch optional
      }
      return jsonResponse(await syncWithGoogleDrive())
    }
    googleDrive.startAndroidOAuth(typeof body.clientId === 'string' ? body.clientId : undefined)
    return jsonResponse({ started: true })
  }
  if (path === '/api/v1/drive/disconnect' && method === 'POST') {
    googleDrive.disconnect()
    return jsonResponse(await getSyncStatus())
  }

  // --- Auth & Session (Native Google Sign-In + Offline Local Mode inside BookOrbit's LoginPage) ---
  if (path === '/api/v1/auth/setup-status') {
    return jsonResponse({ needsSetup: false, allowRegistration: false })
  }
  if (path === '/api/v1/auth/login-options') {
    const googleIconSvg =
      "data:image/svg+xml;utf8,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 48 48'%3E%3Cpath fill='%23EA4335' d='M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z'/%3E%3Cpath fill='%234285F4' d='M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z'/%3E%3Cpath fill='%23FBBC05' d='M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z'/%3E%3Cpath fill='%2334A853' d='M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z'/%3E%3C/svg%3E"
    return jsonResponse({
      passwordLoginEnabled: false,
      allowRegistration: false,
      oidcProviders: [
        {
          slug: 'google-drive',
          displayName: 'Google',
          enabled: true,
          iconUrl: googleIconSvg,
          clientId: 'android-google-drive',
          scopes: 'drive.file',
        },
        {
          slug: 'offline-local',
          displayName: 'Offline Local Library',
          enabled: true,
          iconUrl: null,
          clientId: 'local',
          scopes: 'local',
        },
      ],
    })
  }
  if (path === '/api/v1/auth/refresh' && method === 'POST') {
    const mode = localStorage.getItem('bookorbit:drive-session-mode')
    if (!googleDrive.isConnected() && !mode) {
      return jsonResponse({ message: 'Not signed in' }, 401)
    }
    return jsonResponse({
      accessToken: 'bookorbit-drive-local-token',
      user: buildAuthUser(),
    })
  }
  if (path === '/api/v1/auth/me' || path === '/api/v1/users/me') {
    const mode = localStorage.getItem('bookorbit:drive-session-mode')
    if (!googleDrive.isConnected() && !mode) {
      return jsonResponse({ message: 'Not signed in' }, 401)
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseRequestJson(init)
      const snap = await localStore.getSnapshot()
      snap.userPreferences = { ...snap.userPreferences, ...body }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
    }
    return jsonResponse(buildAuthUser())
  }
  if (path === '/api/v1/auth/logout') {
    localStorage.removeItem('bookorbit:drive-session-mode')
    googleDrive.disconnect()
    return emptyResponse(204)
  }

  // --- App Info & Health ---
  if (path === '/api/v1/app-info') {
    return jsonResponse({
      version: '1.1.0-drive-android',
      storageMode: 'google-drive',
      features: {
        googleDrive: true,
        offlineCache: true,
        multiUser: false,
        bookRequests: false,
      },
    })
  }
  if (path.startsWith('/api/v1/health')) {
    return jsonResponse({ status: 'ok', database: 'indexeddb+google-drive', collationOk: true })
  }

  const snap = await localStore.getSnapshot()

  // --- Libraries ---
  if (path === '/api/v1/libraries' || path === '/api/v1/libraries/overview') {
    const lib = buildDefaultLibrary(snap.books.length)
    return jsonResponse(path.endsWith('/overview') ? { libraries: [lib], totalBooks: snap.books.length } : [lib])
  }
  if (/^\/api\/v1\/libraries\/\d+$/.test(path)) {
    return jsonResponse(buildDefaultLibrary(snap.books.length))
  }

  // --- User Preferences & Theme Sync (expects { settings: ... }) ---
  if (path.startsWith('/api/v1/user-preferences')) {
    const subKey = path.replace('/api/v1/user-preferences', '').replace(/^\//, '') || 'root'
    if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
      const body = await parseRequestJson(init)
      const incoming = (body.settings && typeof body.settings === 'object' ? body.settings : body) as Record<string, unknown>
      snap.userPreferences[subKey] = {
        ...((snap.userPreferences[subKey] as Record<string, unknown>) || {}),
        ...incoming,
      }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse({ settings: snap.userPreferences[subKey] })
    }
    return jsonResponse({ settings: snap.userPreferences[subKey] || {} })
  }

  // --- Reader Defaults & Preferences ---
  if (path === '/api/v1/reader/defaults') {
    return jsonResponse(snap.readerDefaults)
  }
  const readerDefaultMatch = path.match(/^\/api\/v1\/reader\/defaults\/([^/]+)$/)
  if (readerDefaultMatch) {
    const group = readerDefaultMatch[1]!
    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseRequestJson(init)
      snap.readerDefaults[group] = {
        ...((snap.readerDefaults[group] as Record<string, unknown>) || {}),
        ...body,
      }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
    } else if (method === 'DELETE') {
      delete snap.readerDefaults[group]
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }
    return jsonResponse(snap.readerDefaults[group] || {})
  }
  const readerPrefMatch = path.match(/^\/api\/v1\/reader\/preferences\/([^/]+)$/)
  if (readerPrefMatch) {
    const fileId = readerPrefMatch[1]!
    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseRequestJson(init)
      snap.readerPreferences[fileId] = {
        ...(snap.readerPreferences[fileId] || {}),
        ...body,
      }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
    } else if (method === 'DELETE') {
      delete snap.readerPreferences[fileId]
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }
    return jsonResponse(snap.readerPreferences[fileId] || null)
  }

  // --- Browse Counts & Dashboard ---
  if (path === '/api/v1/browse-counts') {
    const authorNames = new Set(snap.books.flatMap((b) => b.authors.map((a) => a.name)))
    const seriesNames = new Set(snap.books.flatMap((b) => b.series.map((s) => s.name)))
    return jsonResponse({
      books: snap.books.length,
      authors: authorNames.size,
      series: seriesNames.size,
      collections: snap.collections.length,
      magazines: 0,
      annotations: snap.annotations.length,
      audiobooks: snap.books.filter((b) => b.files.some((f) => f.format === 'm4b' || f.format === 'mp3')).length,
    })
  }
  if (path === '/api/v1/dashboard/scrollers/batch' && method === 'POST') {
    const body = await parseRequestJson(init)
    const reqItems = Array.isArray(body.items) ? (body.items as Array<{ id: string; type: string; limit?: number }>) : []
    const continueReading = snap.books
      .filter((b) => b.status === 'reading' || (b.progressPercent > 0 && b.progressPercent < 95))
      .sort((a, b) => Date.parse(b.lastReadAt || b.updatedAt) - Date.parse(a.lastReadAt || a.updatedAt))
      .map(toBookOrbitBook)
    const recentlyAdded = [...snap.books]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .map(toBookOrbitBook)
    const results = reqItems.map((reqItem) => {
      const limit = typeof reqItem.limit === 'number' ? reqItem.limit : 20
      const source = reqItem.type === 'continue-reading' || reqItem.type === 'continue_reading' ? continueReading : recentlyAdded
      const sliced = source.slice(0, limit)
      return {
        id: reqItem.id,
        books: sliced,
        items: sliced,
        total: source.length,
      }
    })
    return jsonResponse({ items: results })
  }
  if (path.startsWith('/api/v1/dashboard')) {
    const continueReading = snap.books
      .filter((b) => b.status === 'reading' || (b.progressPercent > 0 && b.progressPercent < 95))
      .sort((a, b) => Date.parse(b.lastReadAt || b.updatedAt) - Date.parse(a.lastReadAt || a.updatedAt))
      .map(toBookOrbitBook)
    const recentlyAdded = [...snap.books]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 20)
      .map(toBookOrbitBook)
    return jsonResponse({
      continueReading,
      recentlyAdded,
      scrollers: [
        { id: 'continue-reading', type: 'continue_reading', title: 'Continue Reading', books: continueReading },
        { id: 'recently-added', type: 'recently_added', title: 'Recently Added', books: recentlyAdded },
      ],
      items: recentlyAdded,
      total: snap.books.length,
    })
  }

  // --- Dashboard Widgets SSE Stream ---
  if (path === '/api/v1/dashboard/widgets/stream' && method === 'POST') {
    const body = await parseRequestJson(init)
    const widgets = Array.isArray(body.widgets) ? (body.widgets as string[]) : []
    const continueReading = snap.books
      .filter((b) => b.status === 'reading' || (b.progressPercent > 0 && b.progressPercent < 95))
      .sort((a, b) => Date.parse(b.lastReadAt || b.updatedAt) - Date.parse(a.lastReadAt || a.updatedAt))
      .map(toBookOrbitBook)
    const recentBooks = [...snap.books]
      .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
      .slice(0, 12)
      .map(toBookOrbitBook)
    const totalSeconds = snap.sessions.reduce((acc, s) => acc + (s.durationSeconds || 0), 0)

    const lines = widgets.map((type) => {
      let data: unknown = {}
      switch (type) {
        case 'CURRENTLY_READING':
        case 'currently-reading':
          data = { books: continueReading, total: continueReading.length }
          break
        case 'READING_GOAL':
        case 'reading-goal':
          data = {
            year: new Date().getFullYear(),
            target: 24,
            completed: snap.books.filter((b) => b.status === 'read').length,
            books: snap.books.filter((b) => b.status === 'read').map(toBookOrbitBook),
          }
          break
        case 'READING_STREAK':
        case 'reading-streak':
          data = { currentStreak: snap.sessions.length > 0 ? 1 : 0, longestStreak: snap.sessions.length > 0 ? 1 : 0, activeToday: snap.sessions.length > 0 }
          break
        case 'HIGHLIGHT_OF_THE_DAY':
        case 'highlight-of-the-day':
          data = { highlight: snap.annotations[0] || null }
          break
        case 'GET_STARTED':
        case 'get-started':
          data = { hasLibraries: true, hasBooks: snap.books.length > 0, bookCount: snap.books.length }
          break
        case 'PICK_FOR_ME':
        case 'pick-for-me':
          data = { books: recentBooks.slice(0, 6) }
          break
        case 'TIME_TO_READ':
        case 'time-to-read':
          data = { totalSeconds, totalMinutes: Math.round(totalSeconds / 60), books: continueReading }
          break
        default:
          data = { items: [], books: [], total: 0 }
      }
      return `data: ${JSON.stringify({ type, failed: false, data })}\n\n`
    })

    return new Response(lines.join(''), {
      status: 200,
      headers: { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-cache' },
    })
  }

  // --- Exact Reading Progress per File (Play Books Phone <-> Tablet Sync) ---
  const rpMatch = path.match(/^\/api\/v1\/reading-progress\/(\d+)$/)
  if (rpMatch) {
    const fileId = rpMatch[1]!
    const fileIdNum = Number(fileId)
    if (method === 'DELETE') {
      if (snap.readingProgressByFile) delete snap.readingProgressByFile[fileId]
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }
    if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
      const body = await parseRequestJson(init)
      const now = new Date().toISOString()
      if (!snap.readingProgressByFile) snap.readingProgressByFile = {}
      const merged = {
        ...(snap.readingProgressByFile[fileId] || {}),
        ...body,
        bookFileId: fileIdNum,
        updatedAt: now,
      }
      snap.readingProgressByFile[fileId] = merged
      const ownerBook = snap.books.find((b) => b.files.some((f) => f.id === fileIdNum))
      if (ownerBook) {
        const pct = Number(body.percentage ?? body.progressPercent ?? body.percentComplete ?? ownerBook.progressPercent)
        if (Number.isFinite(pct)) ownerBook.progressPercent = Math.max(0, Math.min(100, pct))
        ownerBook.readingPosition = merged
        ownerBook.lastReadAt = now
        ownerBook.updatedAt = now
        if (ownerBook.progressPercent >= 95) ownerBook.status = 'read'
        else if (ownerBook.progressPercent > 0 && ownerBook.status === 'unread') ownerBook.status = 'reading'
      }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse(merged)
    }
    const existing = snap.readingProgressByFile?.[fileId]
    if (!existing) return jsonResponse(null, 404)
    return jsonResponse(existing)
  }

  // --- Books Jump Buckets ---
  if (path.endsWith('/jump-buckets')) {
    return jsonResponse([])
  }

  // --- Chunked Upload Sessions & Book Dock Import ---
  const uploadSessions = ((globalThis as unknown as { __boUploads?: Map<string, { id: string; filename: string; sizeBytes: number; contentType: string; target: unknown; chunks: Uint8Array[]; receivedBytes: number }> }).__boUploads ??= new Map())

  if (path === '/api/v1/uploads' && method === 'POST') {
    const body = await parseRequestJson(init)
    const id = `up_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`
    const session = {
      id,
      filename: String(body.filename || 'book.epub'),
      sizeBytes: Number(body.sizeBytes || 0),
      contentType: String(body.contentType || 'application/octet-stream'),
      target: body.target || { kind: 'library', libraryId: 1 },
      chunks: [] as Uint8Array[],
      receivedBytes: 0,
    }
    uploadSessions.set(id, session)
    return jsonResponse({
      id,
      status: 'receiving',
      receivedBytes: 0,
      sizeBytes: session.sizeBytes,
      chunkSizeBytes: 5 * 1024 * 1024,
      target: session.target,
    }, 201)
  }

  const uploadChunkMatch = path.match(/^\/api\/v1\/uploads\/([^/]+)$/)
  if (uploadChunkMatch) {
    const sessionId = uploadChunkMatch[1]!
    const session = uploadSessions.get(sessionId)
    if (method === 'DELETE') {
      uploadSessions.delete(sessionId)
      return emptyResponse(204)
    }
    if (!session) return jsonResponse({ message: 'Upload session not found' }, 404)
    if (method === 'PATCH' || method === 'PUT') {
      let bytes = new Uint8Array(0)
      if (init?.body instanceof Blob) {
        bytes = new Uint8Array(await init.body.arrayBuffer())
      } else if (init?.body instanceof ArrayBuffer) {
        bytes = new Uint8Array(init.body)
      } else if (ArrayBuffer.isView(init?.body)) {
        bytes = new Uint8Array(init.body.buffer, init.body.byteOffset, init.body.byteLength)
      }
      session.chunks.push(bytes)
      session.receivedBytes += bytes.byteLength
    }
    return jsonResponse({
      id: session.id,
      status: 'receiving',
      receivedBytes: session.receivedBytes,
      sizeBytes: session.sizeBytes,
      chunkSizeBytes: 5 * 1024 * 1024,
      target: session.target,
    })
  }

  const uploadCompleteMatch = path.match(/^\/api\/v1\/uploads\/([^/]+)\/complete$/)
  if (uploadCompleteMatch && method === 'POST') {
    const sessionId = uploadCompleteMatch[1]!
    const session = uploadSessions.get(sessionId)
    if (!session) return jsonResponse({ message: 'Upload session not found' }, 404)
    const blob = new Blob(session.chunks as BlobPart[], { type: session.contentType })
    uploadSessions.delete(sessionId)
    const book = await importBookBlob(blob, session.filename)
    return jsonResponse({
      id: session.id,
      status: 'completed',
      receivedBytes: session.receivedBytes,
      sizeBytes: session.sizeBytes,
      chunkSizeBytes: 5 * 1024 * 1024,
      target: session.target,
      bookId: book.id,
    })
  }

  if (
    (path.startsWith('/api/v1/upload') || path.startsWith('/api/v1/book-dock')) &&
    method === 'POST'
  ) {
    if (init?.body instanceof FormData) {
      const imported: LocalBookRecord[] = []
      for (const [, value] of init.body.entries()) {
        if (value instanceof File) {
          imported.push(await importBookBlob(value, value.name))
        }
      }
      return jsonResponse({
        books: imported.map(toBookOrbitBook),
        items: imported.map(toBookOrbitBook),
        count: imported.length,
      })
    }
    return jsonResponse({ id: Date.now(), status: 'ready', items: [] })
  }

  // --- EPUB Info & Internal Chapter/Asset Streaming ---
  const epubInfoMatch = path.match(/^\/api\/v1\/epub\/(\d+)\/info$/)
  if (epubInfoMatch) {
    const bookId = Number(epubInfoMatch[1])
    const fileIdParam = url.searchParams.get('fileId')
    const book = snap.books.find((b) => b.id === bookId)
    const targetFile = fileIdParam
      ? book?.files.find((f) => f.id === Number(fileIdParam))
      : book?.files.find((f) => f.format === 'epub') || book?.files[0]
    if (!targetFile) return jsonResponse({ message: 'EPUB not found' }, 404)
    const data = await getBookFileBlob(targetFile.id)
    if (!data) return jsonResponse({ message: 'Book file unavailable offline' }, 404)
    const info = await parseEpubBookInfo(data.blob)
    return jsonResponse(info)
  }

  const epubFileMatch = path.match(/^\/api\/v1\/epub\/(\d+)\/file\/(.+)$/)
  if (epubFileMatch) {
    const bookId = Number(epubFileMatch[1])
    const href = epubFileMatch[2]!
    const fileIdParam = url.searchParams.get('fileId')
    const book = snap.books.find((b) => b.id === bookId)
    const targetFile = fileIdParam
      ? book?.files.find((f) => f.id === Number(fileIdParam))
      : book?.files.find((f) => f.format === 'epub') || book?.files[0]
    if (!targetFile) return jsonResponse({ message: 'EPUB not found' }, 404)
    const data = await getBookFileBlob(targetFile.id)
    if (!data) return jsonResponse({ message: 'Book file unavailable offline' }, 404)
    const info = await parseEpubBookInfo(data.blob)
    const extracted = await extractEpubFile(data.blob, href, info.rootPath)
    if (!extracted) return jsonResponse({ message: 'EPUB resource not found' }, 404)
    return new Response(extracted.blob, {
      status: 200,
      headers: { 'Content-Type': extracted.mediaType },
    })
  }

  // --- Book File Serving & Download (PDF / EPUB / CBZ / Audio) ---
  const fileServeMatch = path.match(/^\/api\/v1\/books\/files\/(\d+)\/(serve|download)$/)
  if (fileServeMatch) {
    const fileId = Number(fileServeMatch[1])
    const data = await getBookFileBlob(fileId)
    if (!data) return jsonResponse({ message: 'Book file not found' }, 404)
    return new Response(data.blob, {
      status: 200,
      headers: {
        'Content-Type': data.mimeType,
        'Content-Disposition': `inline; filename="${encodeURIComponent(data.fileName)}"`,
        'Accept-Ranges': 'bytes',
      },
    })
  }

  // --- Reading Sessions ---
  const sessionMatch = path.match(/^\/api\/v1\/books\/files\/(\d+)\/sessions$/)
  if (sessionMatch && method === 'POST') {
    const bookFileId = Number(sessionMatch[1])
    const body = await parseRequestJson(init)
    const ownerBook = snap.books.find((b) => b.files.some((f) => f.id === bookFileId))
    const rec = {
      id: snap.nextId++,
      bookId: ownerBook?.id || 0,
      bookFileId,
      startedAt: String(body.startedAt || new Date().toISOString()),
      endedAt: String(body.endedAt || new Date().toISOString()),
      durationSeconds: Number(body.durationSeconds || 0),
      pagesRead: Number(body.pagesRead || 0),
    }
    snap.sessions.push(rec)
    await localStore.saveSnapshot(snap)
    scheduleDrivePush()
    return jsonResponse(rec, 201)
  }

  // --- Book Cover Serving ---
  const coverMatch = path.match(/^\/api\/v1\/books\/(\d+)\/cover/)
  if (coverMatch) {
    const bookId = Number(coverMatch[1])
    const blob = await getBookCoverBlob(bookId)
    if (!blob) return emptyResponse(404)
    return new Response(blob, {
      status: 200,
      headers: { 'Content-Type': blob.type || 'image/jpeg', 'Cache-Control': 'public, max-age=86400' },
    })
  }

  // --- Book List / Query / Search ---
  if (path === '/api/v1/books' || path === '/api/v1/books/query' || path === '/api/v1/books/search') {
    const body = method === 'POST' ? await parseRequestJson(init) : {}
    const q = String(url.searchParams.get('q') || url.searchParams.get('search') || body.search || '').trim().toLowerCase()
    const filtered = q
      ? snap.books.filter(
          (b) =>
            b.title.toLowerCase().includes(q) ||
            b.authors.some((a) => a.name.toLowerCase().includes(q)) ||
            b.series.some((s) => s.name.toLowerCase().includes(q)),
        )
      : snap.books
    const items = filtered.map(toBookOrbitBook)
    return jsonResponse({
      books: items,
      items,
      data: items,
      total: items.length,
      page: 1,
      pageSize: Math.max(items.length, 50),
      totalPages: 1,
    })
  }

  // --- Single Book CRUD & Progress ---
  const bookDetailMatch = path.match(/^\/api\/v1\/books\/(\d+)$/)
  if (bookDetailMatch) {
    const bookId = Number(bookDetailMatch[1])
    const idx = snap.books.findIndex((b) => b.id === bookId)
    if (idx === -1) return jsonResponse({ message: 'Book not found' }, 404)

    if (method === 'DELETE') {
      const [removed] = snap.books.splice(idx, 1)
      if (removed) {
        for (const f of removed.files) {
          await localStore.deleteBlob(`file:${f.id}`)
          if (f.driveFileId && googleDrive.isConnected()) {
            void googleDrive.deleteFile(f.driveFileId).catch(() => {})
          }
        }
        await localStore.deleteBlob(`cover:${removed.id}`)
      }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }

    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseRequestJson(init)
      const book = snap.books[idx]!
      if (typeof body.title === 'string') book.title = body.title
      if (typeof body.description === 'string' || body.description === null) book.description = body.description as string | null
      if (typeof body.rating === 'number' || body.rating === null) book.rating = body.rating as number | null
      if (typeof body.personalNote === 'string' || body.personalNote === null) book.personalNote = body.personalNote as string | null
      book.updatedAt = new Date().toISOString()
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
    }

    return jsonResponse(toBookOrbitBook(snap.books[idx]!))
  }

  const bookSubMatch = path.match(/^\/api\/v1\/books\/(\d+)\/(status|reading-progress|progress|personal-note|rating)$/)
  if (bookSubMatch) {
    const bookId = Number(bookSubMatch[1])
    const action = bookSubMatch[2]!
    const book = snap.books.find((b) => b.id === bookId)
    if (!book) return jsonResponse({ message: 'Book not found' }, 404)
    if (method === 'PATCH' || method === 'PUT' || method === 'POST') {
      const body = await parseRequestJson(init)
      if (action === 'status' && typeof body.status === 'string') {
        book.status = body.status as LocalBookRecord['status']
      } else if (action === 'reading-progress' || action === 'progress') {
        const pct = Number(body.progressPercent ?? body.percentComplete ?? body.progress ?? book.progressPercent)
        book.progressPercent = Number.isFinite(pct) ? Math.max(0, Math.min(100, pct)) : book.progressPercent
        book.readingPosition = { ...(book.readingPosition || {}), ...body }
        book.lastReadAt = new Date().toISOString()
        if (book.progressPercent >= 95) book.status = 'read'
        else if (book.progressPercent > 0 && book.status === 'unread') book.status = 'reading'
      } else if (action === 'personal-note') {
        book.personalNote = typeof body.note === 'string' ? body.note : typeof body.personalNote === 'string' ? body.personalNote : null
      } else if (action === 'rating') {
        book.rating = typeof body.rating === 'number' ? body.rating : null
      }
      book.updatedAt = new Date().toISOString()
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
    }
    return jsonResponse(toBookOrbitBook(book))
  }

  // --- Bookmarks ---
  const bookBookmarksMatch = path.match(/^\/api\/v1\/books\/(\d+)\/bookmarks(?:\/(\d+))?$/)
  if (bookBookmarksMatch) {
    const bookId = Number(bookBookmarksMatch[1])
    const bookmarkId = bookBookmarksMatch[2] ? Number(bookBookmarksMatch[2]) : null
    if (method === 'POST') {
      const body = await parseRequestJson(init)
      const rec = {
        id: snap.nextId++,
        bookId,
        bookFileId: typeof body.bookFileId === 'number' ? body.bookFileId : null,
        label: String(body.label || 'Bookmark'),
        cfi: typeof body.cfi === 'string' ? body.cfi : null,
        pageNumber: typeof body.pageNumber === 'number' ? body.pageNumber : null,
        progressPercent: Number(body.progressPercent || 0),
        createdAt: new Date().toISOString(),
      }
      snap.bookmarks.push(rec)
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse(rec, 201)
    }
    if (method === 'DELETE' && bookmarkId !== null) {
      snap.bookmarks = snap.bookmarks.filter((b) => b.id !== bookmarkId)
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }
    return jsonResponse(snap.bookmarks.filter((b) => b.bookId === bookId))
  }

  // --- Annotations ---
  const bookAnnotationsMatch = path.match(/^\/api\/v1\/books\/(\d+)\/annotations(?:\/(\d+))?$/)
  if (bookAnnotationsMatch) {
    const bookId = Number(bookAnnotationsMatch[1])
    const annotationId = bookAnnotationsMatch[2] ? Number(bookAnnotationsMatch[2]) : null
    if (method === 'POST') {
      const body = await parseRequestJson(init)
      const now = new Date().toISOString()
      const rec = {
        id: snap.nextId++,
        bookId,
        bookFileId: typeof body.bookFileId === 'number' ? body.bookFileId : null,
        text: String(body.text || ''),
        note: typeof body.note === 'string' ? body.note : null,
        color: String(body.color || 'yellow'),
        cfiRange: typeof body.cfiRange === 'string' ? body.cfiRange : null,
        chapterTitle: typeof body.chapterTitle === 'string' ? body.chapterTitle : null,
        createdAt: now,
        updatedAt: now,
      }
      snap.annotations.push(rec)
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse(rec, 201)
    }
    if (method === 'PATCH' && annotationId !== null) {
      const body = await parseRequestJson(init)
      const target = snap.annotations.find((a) => a.id === annotationId)
      if (target) {
        if (typeof body.note === 'string' || body.note === null) target.note = body.note as string | null
        if (typeof body.color === 'string') target.color = body.color
        target.updatedAt = new Date().toISOString()
        await localStore.saveSnapshot(snap)
        scheduleDrivePush()
        return jsonResponse(target)
      }
    }
    if (method === 'DELETE' && annotationId !== null) {
      snap.annotations = snap.annotations.filter((a) => a.id !== annotationId)
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }
    const items = snap.annotations.filter((a) => a.bookId === bookId)
    return jsonResponse({ items, data: items, total: items.length, page: 1, pageSize: 100 })
  }

  // --- Collections Full CRUD & Book Membership ---
  if (path === '/api/v1/collections') {
    if (method === 'POST') {
      const body = await parseRequestJson(init)
      const now = new Date().toISOString()
      const col = {
        id: snap.nextId++,
        name: String(body.name || 'New Collection'),
        description: typeof body.description === 'string' ? body.description : null,
        icon: typeof body.icon === 'string' ? body.icon : null,
        bookIds: [],
        createdAt: now,
        updatedAt: now,
      }
      snap.collections.push(col)
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse(col, 201)
    }
    return jsonResponse(snap.collections.map((c) => ({ ...c, bookCount: c.bookIds.length })))
  }
  if (path === '/api/v1/collections/membership') {
    const bookIdsParam = url.searchParams.get('bookIds') || ''
    const ids = bookIdsParam.split(',').map(Number).filter(Boolean)
    const membership: Record<number, number[]> = {}
    for (const id of ids) {
      membership[id] = snap.collections.filter((c) => c.bookIds.includes(id)).map((c) => c.id)
    }
    return jsonResponse(membership)
  }
  const colDetailMatch = path.match(/^\/api\/v1\/collections\/(\d+)$/)
  if (colDetailMatch) {
    const colId = Number(colDetailMatch[1])
    const idx = snap.collections.findIndex((c) => c.id === colId)
    if (idx === -1) return jsonResponse({ message: 'Collection not found' }, 404)
    if (method === 'DELETE') {
      snap.collections.splice(idx, 1)
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return emptyResponse(204)
    }
    if (method === 'PATCH' || method === 'PUT') {
      const body = await parseRequestJson(init)
      const col = snap.collections[idx]!
      if (typeof body.name === 'string') col.name = body.name
      if (typeof body.description === 'string' || body.description === null) col.description = body.description as string | null
      if (typeof body.icon === 'string' || body.icon === null) col.icon = body.icon as string | null
      col.updatedAt = new Date().toISOString()
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
    }
    const c = snap.collections[idx]!
    return jsonResponse({ ...c, bookCount: c.bookIds.length })
  }
  const colBooksMatch = path.match(/^\/api\/v1\/collections\/(\d+)\/books$/)
  if (colBooksMatch) {
    const colId = Number(colBooksMatch[1])
    const col = snap.collections.find((c) => c.id === colId)
    if (!col) return jsonResponse({ message: 'Collection not found' }, 404)
    if (method === 'POST') {
      const body = await parseRequestJson(init)
      const addIds = Array.isArray(body.bookIds) ? (body.bookIds as number[]) : typeof body.bookId === 'number' ? [body.bookId] : []
      for (const bid of addIds) {
        if (!col.bookIds.includes(bid)) col.bookIds.push(bid)
      }
      col.updatedAt = new Date().toISOString()
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse({ ...col, bookCount: col.bookIds.length })
    }
    if (method === 'DELETE') {
      const body = await parseRequestJson(init)
      const remIds = new Set(Array.isArray(body.bookIds) ? (body.bookIds as number[]) : typeof body.bookId === 'number' ? [body.bookId] : [])
      col.bookIds = col.bookIds.filter((id) => !remIds.has(id))
      col.updatedAt = new Date().toISOString()
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse({ ...col, bookCount: col.bookIds.length })
    }
    const items = snap.books.filter((b) => col.bookIds.includes(b.id)).map(toBookOrbitBook)
    return jsonResponse({ items, books: items, data: items, total: items.length, page: 1, pageSize: 100, totalPages: 1 })
  }

  // --- Authors & Series Index + Detail Pages ---
  if (path === '/api/v1/authors') {
    const map = new Map<string, { id: number; name: string; bookCount: number }>()
    for (const b of snap.books) {
      for (const a of b.authors) {
        const cur = map.get(a.name) || { id: a.id, name: a.name, bookCount: 0 }
        cur.bookCount++
        map.set(a.name, cur)
      }
    }
    const items = Array.from(map.values())
    return jsonResponse({ items, data: items, total: items.length })
  }
  const authorMatch = path.match(/^\/api\/v1\/authors\/(\d+)(\/books)?$/)
  if (authorMatch) {
    const authorId = Number(authorMatch[1])
    const isBooks = Boolean(authorMatch[2])
    const matchingBooks = snap.books.filter((b) => b.authors.some((a) => a.id === authorId))
    const authorObj = matchingBooks[0]?.authors.find((a) => a.id === authorId) || { id: authorId, name: 'Author' }
    if (isBooks) {
      const items = matchingBooks.map(toBookOrbitBook)
      return jsonResponse({ items, books: items, total: items.length })
    }
    return jsonResponse({ ...authorObj, bookCount: matchingBooks.length })
  }
  if (path === '/api/v1/series') {
    const map = new Map<string, { id: number; name: string; bookCount: number }>()
    for (const b of snap.books) {
      for (const s of b.series) {
        const cur = map.get(s.name) || { id: s.id, name: s.name, bookCount: 0 }
        cur.bookCount++
        map.set(s.name, cur)
      }
    }
    const items = Array.from(map.values())
    return jsonResponse({ items, data: items, total: items.length })
  }
  const seriesMatch = path.match(/^\/api\/v1\/series\/(\d+)(\/books)?$/)
  if (seriesMatch) {
    const seriesId = Number(seriesMatch[1])
    const isBooks = Boolean(seriesMatch[2])
    const matchingBooks = snap.books.filter((b) => b.series.some((s) => s.id === seriesId))
    const seriesObj = matchingBooks[0]?.series.find((s) => s.id === seriesId) || { id: seriesId, name: 'Series' }
    if (isBooks) {
      const items = matchingBooks.map(toBookOrbitBook)
      return jsonResponse({ items, books: items, total: items.length })
    }
    return jsonResponse({ ...seriesObj, bookCount: matchingBooks.length })
  }

  // --- Local Statistics & Reading History ---
  if (path.startsWith('/api/v1/user-statistics') || path.startsWith('/api/v1/statistics')) {
    const totalSeconds = snap.sessions.reduce((acc, s) => acc + (s.durationSeconds || 0), 0)
    const finishedCount = snap.books.filter((b) => b.status === 'read').length
    const readingCount = snap.books.filter((b) => b.status === 'reading').length
    return jsonResponse({
      totalBooks: snap.books.length,
      booksFinished: finishedCount,
      booksReading: readingCount,
      booksUnread: snap.books.length - finishedCount - readingCount,
      totalReadingSeconds: totalSeconds,
      totalReadingMinutes: Math.round(totalSeconds / 60),
      totalSessions: snap.sessions.length,
      totalAnnotations: snap.annotations.length,
      currentStreakDays: snap.sessions.length > 0 ? 1 : 0,
      longestStreakDays: snap.sessions.length > 0 ? 1 : 0,
      items: [],
      buckets: [],
    })
  }
  if (path === '/api/v1/reading-history' || path === '/api/v1/reading-history/summary') {
    const historyBooks = snap.books
      .filter((b) => b.lastReadAt || b.status === 'read' || b.status === 'reading')
      .sort((a, b) => Date.parse(b.lastReadAt || b.updatedAt) - Date.parse(a.lastReadAt || a.updatedAt))
      .map((b) => ({
        id: b.id,
        bookId: b.id,
        book: toBookOrbitBook(b),
        status: b.status,
        progressPercent: b.progressPercent,
        rating: b.rating,
        startedAt: b.createdAt,
        finishedAt: b.status === 'read' ? b.updatedAt : null,
        lastReadAt: b.lastReadAt || b.updatedAt,
      }))
    return jsonResponse({
      items: historyBooks,
      total: historyBooks.length,
      finishedCount: historyBooks.filter((x) => x.status === 'read').length,
      readingCount: historyBooks.filter((x) => x.status === 'reading').length,
    })
  }

  // --- Global Annotations Notebook & Markdown/JSON Export ---
  if (path === '/api/v1/annotations/export') {
    const fmt = url.searchParams.get('format') || 'markdown'
    if (fmt === 'json') {
      return new Response(JSON.stringify(snap.annotations, null, 2), {
        status: 200,
        headers: { 'Content-Type': 'application/json', 'Content-Disposition': 'attachment; filename="bookorbit-annotations.json"' },
      })
    }
    const md = snap.annotations
      .map((a) => {
        const book = snap.books.find((b) => b.id === a.bookId)
        return `### ${book?.title || 'Book'}\n> ${a.text}\n${a.note ? `\nNote: ${a.note}\n` : ''}\n---`
      })
      .join('\n\n')
    return new Response(md || '# No annotations yet\n', {
      status: 200,
      headers: { 'Content-Type': 'text/markdown; charset=utf-8', 'Content-Disposition': 'attachment; filename="bookorbit-annotations.md"' },
    })
  }
  if (path === '/api/v1/annotations/overview' || path === '/api/v1/annotations/books' || path === '/api/v1/annotations') {
    const items = snap.annotations.map((a) => {
      const book = snap.books.find((b) => b.id === a.bookId)
      return { ...a, bookTitle: book?.title || 'Book', book: book ? toBookOrbitBook(book) : null }
    })
    return jsonResponse({ items, data: items, total: items.length, books: snap.books.filter((b) => snap.annotations.some((a) => a.bookId === b.id)).map(toBookOrbitBook) })
  }

  // --- Audiobooks Manifest & Playback State ---
  const audioManifestMatch = path.match(/^\/api\/v1\/audiobooks\/(\d+)\/manifest$/)
  if (audioManifestMatch) {
    const bookId = Number(audioManifestMatch[1])
    const book = snap.books.find((b) => b.id === bookId)
    if (!book) return jsonResponse({ message: 'Audiobook not found' }, 404)
    const audioFiles = book.files.filter((f) => f.format === 'm4b' || f.format === 'mp3')
    return jsonResponse({
      bookId: book.id,
      title: book.title,
      coverUrl: book.hasCover ? `/api/v1/books/${book.id}/cover` : null,
      tracks: audioFiles.map((f, idx) => ({
        id: f.id,
        index: idx,
        title: f.fileName,
        url: `/api/v1/books/files/${f.id}/serve`,
        mimeType: f.mimeType,
        sizeBytes: f.sizeBytes,
      })),
      chapters: [],
    })
  }
  const audioStateMatch = path.match(/^\/api\/v1\/audiobooks\/(\d+)\/playback-state$/)
  if (audioStateMatch) {
    const key = `audio:${audioStateMatch[1]}`
    if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
      const body = await parseRequestJson(init)
      if (!snap.readingProgressByFile) snap.readingProgressByFile = {}
      snap.readingProgressByFile[key] = { ...(snap.readingProgressByFile[key] || {}), ...body, updatedAt: new Date().toISOString() }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse(snap.readingProgressByFile[key])
    }
    return jsonResponse(snap.readingProgressByFile?.[key] || { positionSeconds: 0, playbackRate: 1 })
  }

  // --- Native Android TTS Preferences & Position ---
  if (path.startsWith('/api/v1/tts/preferences') || path.startsWith('/api/v1/tts/position')) {
    const key = `tts:${path}`
    if (method === 'PUT' || method === 'PATCH' || method === 'POST') {
      const body = await parseRequestJson(init)
      snap.userPreferences[key] = { ...((snap.userPreferences[key] as Record<string, unknown>) || {}), ...body }
      await localStore.saveSnapshot(snap)
      scheduleDrivePush()
      return jsonResponse(snap.userPreferences[key])
    }
    return jsonResponse(snap.userPreferences[key] || { rate: 1.0, pitch: 1.0, provider: 'android-native-tts' })
  }

  // --- Endpoints expecting raw arrays ---
  if (path === '/api/v1/smart-scopes' || path === '/api/v1/fonts') {
    return jsonResponse([])
  }

  // --- Tier-2 Graceful Empty Envelopes (Self-Hosted-Only Modules) ---
  if (
    path.includes('/smart-scopes') ||
    path.includes('/notifications') ||
    path.includes('/jobs') ||
    path.includes('/fonts') ||
    path.includes('/custom-icons') ||
    path.includes('/achievements') ||
    path.includes('/annotations') ||
    path.includes('/reading-history') ||
    path.includes('/book-requests') ||
    path.includes('/release-notes')
  ) {
    return jsonResponse({ items: [], data: [], total: 0, unreadCount: 0 })
  }

  return jsonResponse({
    data: null,
    items: [],
    total: 0,
    meta: { storageMode: 'google-drive', endpoint: path },
  })
}
