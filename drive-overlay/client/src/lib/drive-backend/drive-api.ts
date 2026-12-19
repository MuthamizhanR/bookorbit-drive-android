const DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3'
const DRIVE_UPLOAD_BASE = 'https://www.googleapis.com/upload/drive/v3'
const CONFIG_STORAGE_KEY = 'bookorbit:drive-config:v1'
const FOLDER_MIME = 'application/vnd.google-apps.folder'

// Capture unpatched native fetch before the local /api/v1 interceptor wraps window.fetch
const nativeFetch: typeof fetch = window.fetch.bind(window)

export interface DriveConfig {
  accessToken: string | null
  refreshToken: string | null
  expiresAt: number | null
  clientId: string | null
  rootFolderId: string | null
  booksFolderId: string | null
  coversFolderId: string | null
  dbFileId: string | null
  lastSyncToken: string | null
  lastSyncedAt: string | null
  userEmail: string | null
  userName: string | null
  userPicture: string | null
}

export interface DriveFileMeta {
  id: string
  name: string
  mimeType: string
  size?: string
  modifiedTime?: string
  md5Checksum?: string
}

const DEFAULT_CONFIG: DriveConfig = {
  accessToken: null,
  refreshToken: null,
  expiresAt: null,
  clientId: null,
  rootFolderId: null,
  booksFolderId: null,
  coversFolderId: null,
  dbFileId: null,
  lastSyncToken: null,
  lastSyncedAt: null,
  userEmail: null,
  userName: null,
  userPicture: null,
}

export class GoogleDriveClient {
  private config: DriveConfig

  constructor() {
    this.config = this.loadConfig()
  }

  private loadConfig(): DriveConfig {
    try {
      const raw = localStorage.getItem(CONFIG_STORAGE_KEY)
      if (!raw) return { ...DEFAULT_CONFIG }
      return { ...DEFAULT_CONFIG, ...(JSON.parse(raw) as Partial<DriveConfig>) }
    } catch {
      return { ...DEFAULT_CONFIG }
    }
  }

  getConfig(): DriveConfig {
    return { ...this.config }
  }

  saveConfig(partial: Partial<DriveConfig>): DriveConfig {
    this.config = { ...this.config, ...partial }
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(this.config))
    } catch {
      // Ignore storage quota errors
    }
    return this.getConfig()
  }

  isConnected(): boolean {
    if (!this.config.accessToken) return false
    if (this.config.expiresAt && Date.now() >= this.config.expiresAt - 60_000) {
      return false
    }
    return true
  }

  disconnect(): void {
    this.config = { ...DEFAULT_CONFIG, clientId: this.config.clientId }
    try {
      localStorage.setItem(CONFIG_STORAGE_KEY, JSON.stringify(this.config))
    } catch {
      // Ignore
    }
  }

  private async authedFetch(url: string, init?: RequestInit): Promise<Response> {
    if (!this.config.accessToken) {
      throw new Error('Google Drive is not connected')
    }
    const headers = new Headers(init?.headers)
    headers.set('Authorization', `Bearer ${this.config.accessToken}`)
    const res = await nativeFetch(url, { ...init, headers })
    if (res.status === 401) {
      // Attempt native Android silent token refresh if available
      const android = (window as unknown as { BookOrbitAndroid?: { refreshGoogleToken?: () => string | null } }).BookOrbitAndroid
      const refreshed = android?.refreshGoogleToken?.()
      if (refreshed) {
        this.saveConfig({ accessToken: refreshed, expiresAt: Date.now() + 50 * 60 * 1000 })
        headers.set('Authorization', `Bearer ${refreshed}`)
        return nativeFetch(url, { ...init, headers })
      }
      throw new Error('Google Drive token expired — please reconnect Google Drive')
    }
    return res
  }

  async fetchUserProfile(): Promise<{ email: string; name: string; picture?: string }> {
    const res = await this.authedFetch('https://www.googleapis.com/oauth2/v3/userinfo')
    if (!res.ok) throw new Error(`Failed to fetch Google profile (${res.status})`)
    const data = (await res.json()) as { email?: string; name?: string; picture?: string }
    const profile = {
      email: data.email || 'reader@drive.local',
      name: data.name || data.email?.split('@')[0] || 'BookOrbit Reader',
      picture: data.picture,
    }
    this.saveConfig({
      userEmail: profile.email,
      userName: profile.name,
      userPicture: profile.picture || null,
    })
    return profile
  }

  private async findOrCreateFolder(name: string, parentId?: string): Promise<string> {
    const parentClause = parentId ? ` and '${parentId}' in parents` : ` and 'root' in parents`
    const q = encodeURIComponent(`name = '${name}' and mimeType = '${FOLDER_MIME}' and trashed = false${parentClause}`)
    const listRes = await this.authedFetch(`${DRIVE_API_BASE}/files?q=${q}&fields=files(id,name)&pageSize=1`)
    if (!listRes.ok) throw new Error(`Drive folder query failed (${listRes.status})`)
    const listData = (await listRes.json()) as { files?: Array<{ id: string }> }
    if (listData.files && listData.files.length > 0 && listData.files[0]) {
      return listData.files[0].id
    }

    const createRes = await this.authedFetch(`${DRIVE_API_BASE}/files?fields=id`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name,
        mimeType: FOLDER_MIME,
        ...(parentId ? { parents: [parentId] } : {}),
      }),
    })
    if (!createRes.ok) throw new Error(`Drive folder creation failed (${createRes.status})`)
    const created = (await createRes.json()) as { id: string }
    return created.id
  }

  async ensureWorkspaceFolders(): Promise<{ rootFolderId: string; booksFolderId: string; coversFolderId: string }> {
    const rootFolderId = this.config.rootFolderId || (await this.findOrCreateFolder('BookOrbit'))
    const [booksFolderId, coversFolderId] = await Promise.all([
      this.config.booksFolderId || this.findOrCreateFolder('books', rootFolderId),
      this.config.coversFolderId || this.findOrCreateFolder('covers', rootFolderId),
    ])
    this.saveConfig({ rootFolderId, booksFolderId, coversFolderId })
    return { rootFolderId, booksFolderId, coversFolderId }
  }

  async listBookFiles(): Promise<DriveFileMeta[]> {
    const { booksFolderId } = await this.ensureWorkspaceFolders()
    const q = encodeURIComponent(`'${booksFolderId}' in parents and trashed = false`)
    const files: DriveFileMeta[] = []
    let pageToken: string | undefined

    do {
      const tokenParam = pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''
      const res = await this.authedFetch(
        `${DRIVE_API_BASE}/files?q=${q}&fields=nextPageToken,files(id,name,mimeType,size,modifiedTime,md5Checksum)&pageSize=100${tokenParam}`,
      )
      if (!res.ok) throw new Error(`Failed to list Drive books (${res.status})`)
      const data = (await res.json()) as { files?: DriveFileMeta[]; nextPageToken?: string }
      for (const f of data.files || []) {
        if (/\.(epub|pdf|cbz|cbr|m4b|m4a|mp3)$/i.test(f.name)) {
          files.push(f)
        }
      }
      pageToken = data.nextPageToken
    } while (pageToken)

    return files
  }

  async downloadFile(fileId: string): Promise<Blob> {
    const res = await this.authedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`)
    if (!res.ok) throw new Error(`Drive download failed (${res.status})`)
    return res.blob()
  }

  async uploadFile(
    folderId: string,
    name: string,
    blob: Blob,
    mimeType: string,
    existingFileId?: string,
  ): Promise<DriveFileMeta> {
    const metadata: Record<string, unknown> = existingFileId
      ? { name, mimeType }
      : { name, mimeType, parents: [folderId] }

    // Multipart upload for files <= 5MB, Resumable upload for larger books/audiobooks
    if (blob.size <= 5 * 1024 * 1024) {
      const boundary = `bookorbit_${Date.now()}`
      const metaPart = `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n`
      const mediaHeader = `--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`
      const closePart = `\r\n--${boundary}--`
      const body = new Blob([metaPart, mediaHeader, blob, closePart])

      const url = existingFileId
        ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingFileId)}?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime`
        : `${DRIVE_UPLOAD_BASE}/files?uploadType=multipart&fields=id,name,mimeType,size,modifiedTime`

      const res = await this.authedFetch(url, {
        method: existingFileId ? 'PATCH' : 'POST',
        headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
        body,
      })
      if (!res.ok) throw new Error(`Drive upload failed (${res.status})`)
      return (await res.json()) as DriveFileMeta
    }

    // Resumable upload session for >5MB files
    const initUrl = existingFileId
      ? `${DRIVE_UPLOAD_BASE}/files/${encodeURIComponent(existingFileId)}?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime`
      : `${DRIVE_UPLOAD_BASE}/files?uploadType=resumable&fields=id,name,mimeType,size,modifiedTime`

    const initRes = await this.authedFetch(initUrl, {
      method: existingFileId ? 'PATCH' : 'POST',
      headers: {
        'Content-Type': 'application/json; charset=UTF-8',
        'X-Upload-Content-Type': mimeType,
        'X-Upload-Content-Length': String(blob.size),
      },
      body: JSON.stringify(metadata),
    })
    if (!initRes.ok) throw new Error(`Drive resumable init failed (${initRes.status})`)
    const uploadUrl = initRes.headers.get('Location')
    if (!uploadUrl) throw new Error('Drive resumable session missing Location header')

    const putRes = await nativeFetch(uploadUrl, {
      method: 'PUT',
      headers: { 'Content-Type': mimeType },
      body: blob,
    })
    if (!putRes.ok) throw new Error(`Drive resumable PUT failed (${putRes.status})`)
    return (await putRes.json()) as DriveFileMeta
  }

  async deleteFile(fileId: string): Promise<void> {
    await this.authedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}`, {
      method: 'DELETE',
    })
  }

  async readLibrarySnapshot<T>(): Promise<{ data: T | null; modifiedTime: string | null; fileId: string | null }> {
    const { rootFolderId } = await this.ensureWorkspaceFolders()
    let fileId = this.config.dbFileId

    if (!fileId) {
      const q = encodeURIComponent(
        `name = 'bookorbit-library.json' and '${rootFolderId}' in parents and trashed = false`,
      )
      const listRes = await this.authedFetch(
        `${DRIVE_API_BASE}/files?q=${q}&fields=files(id,modifiedTime)&pageSize=1`,
      )
      if (listRes.ok) {
        const listData = (await listRes.json()) as { files?: Array<{ id: string; modifiedTime?: string }> }
        if (listData.files?.[0]) {
          fileId = listData.files[0].id
          this.saveConfig({ dbFileId: fileId })
        }
      }
    }

    if (!fileId) return { data: null, modifiedTime: null, fileId: null }

    const [metaRes, mediaRes] = await Promise.all([
      this.authedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,modifiedTime`),
      this.authedFetch(`${DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`),
    ])

    if (!mediaRes.ok) return { data: null, modifiedTime: null, fileId }
    const meta = metaRes.ok ? ((await metaRes.json()) as { modifiedTime?: string }) : {}
    const data = (await mediaRes.json()) as T
    return { data, modifiedTime: meta.modifiedTime || null, fileId }
  }

  async writeLibrarySnapshot<T>(data: T): Promise<{ fileId: string; modifiedTime: string }> {
    const { rootFolderId } = await this.ensureWorkspaceFolders()
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const uploaded = await this.uploadFile(
      rootFolderId,
      'bookorbit-library.json',
      blob,
      'application/json',
      this.config.dbFileId || undefined,
    )
    const modifiedTime = uploaded.modifiedTime || new Date().toISOString()
    this.saveConfig({ dbFileId: uploaded.id, lastSyncedAt: modifiedTime })
    return { fileId: uploaded.id, modifiedTime }
  }

  async checkDeltaChanges(): Promise<{ hasChanges: boolean; newStartPageToken: string }> {
    if (!this.config.lastSyncToken) {
      const res = await this.authedFetch(`${DRIVE_API_BASE}/changes/startPageToken`)
      if (!res.ok) return { hasChanges: true, newStartPageToken: '' }
      const data = (await res.json()) as { startPageToken: string }
      this.saveConfig({ lastSyncToken: data.startPageToken })
      return { hasChanges: true, newStartPageToken: data.startPageToken }
    }

    const res = await this.authedFetch(
      `${DRIVE_API_BASE}/changes?pageToken=${encodeURIComponent(this.config.lastSyncToken)}&fields=newStartPageToken,changes(fileId,removed)`,
    )
    if (!res.ok) return { hasChanges: false, newStartPageToken: this.config.lastSyncToken }
    const data = (await res.json()) as { newStartPageToken?: string; changes?: Array<{ fileId: string }> }
    const nextToken = data.newStartPageToken || this.config.lastSyncToken
    this.saveConfig({ lastSyncToken: nextToken })
    return { hasChanges: (data.changes?.length || 0) > 0, newStartPageToken: nextToken }
  }

  startAndroidOAuth(clientId?: string): void {
    const cid = clientId || this.config.clientId || ''
    if (cid) this.saveConfig({ clientId: cid })
    const android = (window as unknown as { BookOrbitAndroid?: { startGoogleSignIn?: (clientId: string) => void } })
      .BookOrbitAndroid
    if (android?.startGoogleSignIn) {
      android.startGoogleSignIn(cid)
      return
    }
    if (!cid) return
    const redirectUri = `${window.location.origin}/oauth2callback`
    const scope = encodeURIComponent(
      'https://www.googleapis.com/auth/drive.file https://www.googleapis.com/auth/userinfo.email https://www.googleapis.com/auth/userinfo.profile',
    )
    const url =
      `https://accounts.google.com/o/oauth2/v2/auth?client_id=${encodeURIComponent(cid)}` +
      `&redirect_uri=${encodeURIComponent(redirectUri)}` +
      `&response_type=token&scope=${scope}&prompt=consent`
    window.open(url, '_blank', 'noopener')
  }
}

export const googleDrive = new GoogleDriveClient()
