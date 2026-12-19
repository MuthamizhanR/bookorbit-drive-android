import { googleDrive } from './drive-api'
import { handleDriveApiRequest } from './drive-router'
import { importBookBlob, syncWithGoogleDrive } from './drive-sync'

let installed = false

declare global {
  interface Window {
    __BOOKORBIT_DRIVE_MODE__?: boolean
    __bookorbitDriveAuthCallback?: (
      accessToken: string,
      expiresInSeconds: number,
      email?: string,
      name?: string,
      picture?: string,
    ) => Promise<void>
    __bookorbitImportFile?: (fileName: string, base64Data: string, mimeType?: string) => Promise<void>
    __bookorbitVolumeKey?: (direction: 'prev' | 'next') => void
    __bookorbitSetSafeInsets?: (top: number, right: number, bottom: number, left: number) => void
    __bookorbitTriggerDriveSync?: () => Promise<void>
    BookOrbitAndroid?: {
      startGoogleSignIn?: (clientId: string) => void
      refreshGoogleToken?: () => string | null
      setKeepScreenOn?: (enabled: boolean) => void
      pickLocalBookFile?: () => void
      openDriveSettings?: () => void
    }
  }
}

function isApiV1Request(input: RequestInfo | URL): boolean {
  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
  if (urlStr.startsWith('/api/v1')) return true
  try {
    const parsed = new URL(urlStr, window.location.origin)
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/v1')
  } catch {
    return false
  }
}

function base64ToBlob(base64: string, mimeType: string): Blob {
  const binary = atob(base64)
  const len = binary.length
  const bytes = new Uint8Array(len)
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return new Blob([bytes], { type: mimeType })
}

export function installDriveBackend(): void {
  if (installed) return
  installed = true
  window.__BOOKORBIT_DRIVE_MODE__ = true

  const originalFetch = window.fetch.bind(window)
  window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    if (isApiV1Request(input)) {
      return handleDriveApiRequest(input, init)
    }
    return originalFetch(input, init)
  }

  // Native Android OAuth2 PKCE token callback
  window.__bookorbitDriveAuthCallback = async (
    accessToken: string,
    expiresInSeconds: number,
    email?: string,
    name?: string,
    picture?: string,
  ) => {
    localStorage.setItem('bookorbit:drive-session-mode', 'google-drive')
    googleDrive.saveConfig({
      accessToken,
      expiresAt: Date.now() + Math.max(300, expiresInSeconds || 3600) * 1000,
      ...(email ? { userEmail: email } : {}),
      ...(name ? { userName: name } : {}),
      ...(picture ? { userPicture: picture } : {}),
    })
    if (!email) {
      await googleDrive.fetchUserProfile().catch(() => {})
    }
    await syncWithGoogleDrive()
    window.dispatchEvent(new CustomEvent('bookorbit:drive-synced'))
    if (window.location.pathname === '/login' || window.location.pathname === '/setup') {
      window.location.href = '/dashboard'
    }
  }

  // Native Android Google Account Picker sign-in fallback (zero OAuth prompts)
  ;(window as unknown as { __bookorbitGoogleLocalSignIn?: (email: string, name?: string) => void }).__bookorbitGoogleLocalSignIn = (
    email: string,
    name?: string,
  ) => {
    localStorage.setItem('bookorbit:drive-session-mode', 'google-account')
    googleDrive.saveConfig({
      userEmail: email,
      userName: name || email.split('@')[0] || 'BookOrbit Reader',
    })
    window.dispatchEvent(new CustomEvent('bookorbit:drive-synced'))
    if (window.location.pathname === '/login' || window.location.pathname === '/setup') {
      window.location.href = '/dashboard'
    }
  }

  // Native Android "Open With / Share to BookOrbit" intent handler
  window.__bookorbitImportFile = async (fileName: string, base64Data: string, mimeType = 'application/octet-stream') => {
    const blob = base64ToBlob(base64Data, mimeType)
    const book = await importBookBlob(blob, fileName)
    window.dispatchEvent(new CustomEvent('bookorbit:book-imported', { detail: { bookId: book.id, title: book.title } }))
  }

  // Native Android Hardware Volume-Key page turning inside the reader
  window.__bookorbitVolumeKey = (direction: 'prev' | 'next') => {
    const key = direction === 'next' ? 'ArrowRight' : 'ArrowLeft'
    window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }))
  }

  // Native Android Edge-to-Edge WindowInsetsCompat CSS injection
  window.__bookorbitSetSafeInsets = (top: number, right: number, bottom: number, left: number) => {
    const root = document.documentElement.style
    root.setProperty('--android-inset-top', `${top}px`)
    root.setProperty('--android-inset-right', `${right}px`)
    root.setProperty('--android-inset-bottom', `${bottom}px`)
    root.setProperty('--android-inset-left', `${left}px`)
  }

  window.__bookorbitTriggerDriveSync = async () => {
    await syncWithGoogleDrive()
    window.dispatchEvent(new CustomEvent('bookorbit:drive-synced'))
  }

  // Auto-sync on startup & when returning to foreground if Google Drive is connected
  if (googleDrive.isConnected()) {
    void syncWithGoogleDrive().catch(() => {})
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && googleDrive.isConnected()) {
      void syncWithGoogleDrive().catch(() => {})
    }
  })
}
