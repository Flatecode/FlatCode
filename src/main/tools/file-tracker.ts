import { createHash } from 'node:crypto'

/** Remembers what the agent last saw of each file, to enforce read-before-edit. */
export class FileTracker {
  private readonly seen = new Map<string, string>()

  record(abs: string, raw: Buffer): void {
    this.seen.set(abs, digest(raw))
  }

  /** 'unread' if never read, 'stale' if the file changed since. */
  check(abs: string, raw: Buffer): 'ok' | 'unread' | 'stale' {
    const known = this.seen.get(abs)
    if (!known) return 'unread'
    return known === digest(raw) ? 'ok' : 'stale'
  }

  has(abs: string): boolean {
    return this.seen.has(abs)
  }
}

function digest(raw: Buffer): string {
  return createHash('sha256').update(raw).digest('hex')
}
