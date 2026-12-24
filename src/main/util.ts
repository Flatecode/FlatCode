import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'

export function newId(prefix = ''): string {
  return prefix + randomBytes(9).toString('base64url').replace(/-/g, '0')
}

const writeQueue = new Map<string, Promise<void>>()

/** Write to a temp file and rename, so a crash never leaves half a file. Writes to one path run in order. */
export function writeFileAtomic(path: string, data: string): Promise<void> {
  const previous = writeQueue.get(path) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(() => replaceFile(path, data))
  writeQueue.set(path, next)
  const cleanup = (): void => {
    if (writeQueue.get(path) === next) writeQueue.delete(path)
  }
  next.then(cleanup, cleanup)
  return next
}

async function replaceFile(path: string, data: string): Promise<void> {
  await fs.mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(temp, data, { encoding: 'utf8', mode: 0o600 })
  try {
    await fs.rename(temp, path)
  } catch (error) {
    await fs.rm(temp, { force: true })
    throw error
  }
}

export async function readJson(path: string): Promise<unknown> {
  let raw: string
  try {
    raw = await fs.readFile(path, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
  try {
    return JSON.parse(raw)
  } catch {
    // Keep the damaged file for recovery rather than silently overwriting it.
    await fs.rename(path, `${path}.damaged-${Date.now()}`).catch(() => undefined)
    return undefined
  }
}

const SECRET_PATTERNS: [RegExp, string][] = [
  [/gsk_[A-Za-z0-9]{8,}/g, 'gsk_[redacted]'],
  [/\b(github_pat|gh[opsur])_[A-Za-z0-9_]{8,}/g, '$1_[redacted]'],
  [/(bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi, '$1[redacted]']
]
export function redact(text: string): string {
  return SECRET_PATTERNS.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
}

export function errorMessage(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error))
}

export function logError(context: string, error: unknown): void {
  const detail = error instanceof Error ? (error.stack ?? error.message) : String(error)
  console.error(`[flatcode] ${context}: ${redact(detail)}`)
}

/** Keep the head and tail of long text and say how much was dropped. */
export function truncateMiddle(text: string, max: number): string {
  if (text.length <= max) return text
  const head = Math.floor(max * 0.6)
  const tail = max - head
  return `${text.slice(0, head)}\n\n[... ${text.length - max} characters omitted ...]\n\n${text.slice(-tail)}`
}

/** Rejects as soon as the signal aborts, so Stop never waits for a slow operation. */
export function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(new AbortError())
  return new Promise<T>((resolve, reject) => {
    const onAbort = (): void => reject(new AbortError())
    signal.addEventListener('abort', onAbort, { once: true })
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort))
  })
}

export class AbortError extends Error {
  constructor() {
    super('Stopped')
    this.name = 'AbortError'
  }
}

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new AbortError())
    const onAbort = (): void => {
      clearTimeout(timer)
      reject(new AbortError())
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}
