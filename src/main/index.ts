import { promises as fs } from 'node:fs'
import { extname, join, resolve } from 'node:path'
import { app, BrowserWindow, Menu, nativeTheme, protocol, safeStorage, session, shell } from 'electron'
import { registerIpc, sendEvent } from './ipc'
import { netFetch } from './net-fetch'
import { createServices, type Services } from './services'
import { isInside } from './tools/paths'
import { logError } from './util'

/** Filled in by the build, empty when it had no key. */
declare const __BUILT_IN_GROQ_KEY__: string

const SCHEME = 'flatcode'
const APP_ORIGIN = `${SCHEME}://app`
const RENDERER_DIR = join(import.meta.dirname, '../renderer')
const DEV_URL = app.isPackaged ? undefined : process.env.ELECTRON_RENDERER_URL

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.json': 'application/json'
}

// Everything comes from the app itself. Remote images are blocked too, because an image URL in a
// model's answer could otherwise carry data out.
const CSP = [
  "default-src 'none'",
  "script-src 'self'",
  "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data:",
  "connect-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'"
].join('; ')

let window: BrowserWindow | null = null
let services: Services | null = null

protocol.registerSchemesAsPrivileged([{ scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true } }])

const TITLE_BAR_HEIGHT = 40
function overlay(dark: boolean): Electron.TitleBarOverlay {
  return dark
    ? { color: '#0f1113', symbolColor: '#a2a9b1', height: TITLE_BAR_HEIGHT - 1 }
    : { color: '#f3f4f5', symbolColor: '#555c64', height: TITLE_BAR_HEIGHT - 1 }
}

function isTrustedUrl(url: string): boolean {
  return url.startsWith(`${APP_ORIGIN}/`) || (DEV_URL !== undefined && url.startsWith(DEV_URL))
}

/** Lets tests point the app at a mock server. Only this computer is accepted, so it cannot leak the key. */
function groqBaseUrl(): string | undefined {
  const value = process.env.FLATCODE_GROQ_BASE_URL
  return value && /^http:\/\/127\.0\.0\.1:\d+(\/|$)/.test(value) ? value : undefined
}

function createWindow(): void {
  const dark = nativeTheme.shouldUseDarkColors
  window = new BrowserWindow({
    width: 1360,
    height: 860,
    minWidth: 900,
    minHeight: 560,
    show: false,
    title: 'FlatCode',
    backgroundColor: dark ? '#0f1113' : '#f3f4f5',
    titleBarStyle: 'hidden',
    titleBarOverlay: overlay(dark),
    webPreferences: {
      preload: join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: false
    }
  })
  window.once('ready-to-show', () => window?.show())
  window.on('closed', () => (window = null))

  const { webContents } = window
  webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  webContents.on('will-navigate', (event, url) => {
    if (!isTrustedUrl(url)) event.preventDefault()
  })
  webContents.on('will-attach-webview', (event) => event.preventDefault())

  void window.loadURL(DEV_URL ?? `${APP_ORIGIN}/index.html`)
}

function serveRenderer(): void {
  protocol.handle(SCHEME, async (request) => {
    const { host, pathname } = new URL(request.url)
    const file = resolve(RENDERER_DIR, `.${decodeURIComponent(pathname)}`)
    if (host !== 'app' || !isInside(RENDERER_DIR, file)) return new Response('Not found', { status: 404 })
    try {
      return new Response(new Uint8Array(await fs.readFile(file)), {
        headers: {
          'Content-Type': MIME[extname(file)] ?? 'application/octet-stream',
          'Content-Security-Policy': CSP,
          'X-Content-Type-Options': 'nosniff'
        }
      })
    } catch {
      return new Response('Not found', { status: 404 })
    }
  })
}

async function start(): Promise<void> {
  Menu.setApplicationMenu(null)
  serveRenderer()
  // Without both of these, Chromium downloads a dictionary from Google at every start.
  session.defaultSession.setSpellCheckerLanguages([])
  session.defaultSession.setSpellCheckerEnabled(false)
  session.defaultSession.setPermissionRequestHandler((_contents, permission, callback) =>
    callback(permission === 'clipboard-sanitized-write')
  )
  session.defaultSession.setPermissionCheckHandler((_contents, permission) => permission === 'clipboard-sanitized-write')

  services = await createServices({
    dataDir: app.getPath('userData'),
    version: app.getVersion(),
    encryptor: {
      available: () => safeStorage.isAsyncEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptStringAsync(plain),
      decrypt: async (cipher) => (await safeStorage.decryptStringAsync(cipher)).result
    },
    fetch: netFetch,
    groqBaseUrl: groqBaseUrl(),
    // The stand-in server used by tests never gets the real key.
    builtInKey: groqBaseUrl() ? null : __BUILT_IN_GROQ_KEY__ || null,
    setTitleBar: (dark) => {
      if (window && process.platform !== 'darwin') window.setTitleBarOverlay(overlay(dark))
    },
    emit: {
      agent: (event) => sendEvent(window, 'agent:event', event),
      terminal: (event) => sendEvent(window, 'terminal:event', event),
      processes: (event) => sendEvent(window, 'processes:event', event),
      mcp: (servers) => sendEvent(window, 'mcp:changed', servers),
      files: (projectPath) => sendEvent(window, 'files:changed', { projectPath })
    }
  })
  registerIpc(services, () => window, isTrustedUrl)
  createWindow()
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (window?.isMinimized()) window.restore()
    window?.focus()
  })
  app.on('window-all-closed', () => app.quit())
  let cleanedUp = false
  app.on('before-quit', (event) => {
    if (cleanedUp || !services) return
    event.preventDefault()
    // Stop child processes and save chats first, but never hang on exit.
    const limit = new Promise((done) => setTimeout(done, 6000))
    void Promise.race([services.shutdown(), limit])
      .catch((error: unknown) => logError('shutting down', error))
      .finally(() => {
        cleanedUp = true
        app.quit()
      })
  })
  app
    .whenReady()
    .then(start)
    .catch((error: unknown) => {
      logError('starting', error)
      app.exit(1)
    })
} else {
  app.quit()
}
