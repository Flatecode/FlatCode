import { sleep } from '../util'
import { GroqError } from './errors'

/** Longer waits than this are a daily quota, not a blip, so the user should decide. */
export const MAX_WAIT_MS = 120_000
const MAX_ATTEMPTS = 6

export interface RetryInfo {
  attempt: number
  waitMs: number
  error: GroqError
}

export async function withRetry<T>(
  run: () => Promise<T>,
  signal: AbortSignal,
  onRetry: (info: RetryInfo) => void,
  baseDelayMs = 1000
): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await run()
    } catch (error) {
      if (!(error instanceof GroqError) || !error.retryable || attempt >= MAX_ATTEMPTS) throw error
      if ((error.retryAfterMs ?? 0) > MAX_WAIT_MS) throw error
      const backoff = Math.min(30_000, baseDelayMs * 2 ** (attempt - 1))
      // Jitter keeps parallel chats from retrying in lockstep.
      const waitMs = (error.retryAfterMs ?? backoff) + Math.random() * 0.25 * baseDelayMs
      onRetry({ attempt, waitMs, error })
      await sleep(waitMs, signal)
    }
  }
}
