export class GroqError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly code: string | null = null,
    readonly type: string | null = null,
    readonly retryAfterMs: number | null = null,
    readonly failedGeneration: string | null = null
  ) {
    super(message)
    this.name = 'GroqError'
  }

  /** The request alone is larger than the per-minute token allowance, so waiting cannot help. */
  get tooLarge(): boolean {
    return (
      this.status === 413 ||
      this.code === 'context_length_exceeded' ||
      /reduce the length of the messages|request too large|maximum context length/i.test(this.message)
    )
  }

  get retryable(): boolean {
    if (this.tooLarge) return false
    // 498 is Groq's "flex tier at capacity". 0 is a dropped connection.
    return [0, 408, 409, 429, 498, 500, 502, 503, 504].includes(this.status)
  }

  get badToolCall(): boolean {
    return (
      this.code === 'tool_use_failed' ||
      /tool call validation failed|failed to call a function|failed to parse tool call|model called a tool/i.test(
        this.message
      )
    )
  }

  /** "Limit 8000, Used 7000, Requested 9500" from the message, if present. */
  get tokenLimit(): number | null {
    if (!/tokens per minute|TPM/i.test(this.message)) return null
    const match = /limit:?\s*([\d,]+)/i.exec(this.message)
    return match?.[1] ? Number(match[1].replace(/,/g, '')) : null
  }
}

/** Parses "2m59.56s", "7.66s", "120ms" and plain seconds. */
export function parseDuration(value: string | null | undefined): number | null {
  if (!value) return null
  const text = value.trim()
  if (/^\d+(\.\d+)?$/.test(text)) return Number(text) * 1000
  const units: Record<string, number> = { d: 86_400_000, h: 3_600_000, m: 60_000, s: 1000, ms: 1 }
  let total = 0
  let matched = ''
  for (const part of text.matchAll(/(\d+(?:\.\d+)?)(ms|d|h|m|s)/g)) {
    total += Number(part[1]) * (units[part[2] ?? 's'] ?? 0)
    matched += part[0]
  }
  return matched === text && matched !== '' ? total : null
}

export function formatDuration(ms: number): string {
  const seconds = Math.ceil(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return seconds % 60 ? `${minutes}m ${seconds % 60}s` : `${minutes}m`
  const hours = Math.floor(minutes / 60)
  return minutes % 60 ? `${hours}h ${minutes % 60}m` : `${hours}h`
}

/** Turns an API failure into something a user can act on. */
export function explainGroqError(error: GroqError, model: string): string {
  if (error.status === 401) return 'Groq rejected the API key. Check it in Settings.'
  if (error.status === 403) return `Groq refused access to ${model}: ${error.message}`
  if (error.status === 404 || error.code === 'model_not_found' || error.code === 'model_decommissioned') {
    return `${model} is not available to your account. Pick another model.`
  }
  if (error.tooLarge) {
    const limit = error.tokenLimit
    return limit
      ? `This request does not fit your Groq plan's limit of ${limit.toLocaleString('en-US')} tokens per minute for ${model}, even after trimming. Switch models, start a new chat, or raise the limit in the Groq console.`
      : `This request is too long for ${model}. Switch models or start a new chat.`
  }
  if (error.status === 429) {
    const wait = error.retryAfterMs ? ` It resets in ${formatDuration(error.retryAfterMs)}.` : ''
    return `Groq's rate limit for ${model} is used up.${wait} Wait, or switch to another model.`
  }
  if (error.status === 0) return `Could not reach Groq: ${error.message}`
  if (error.status >= 500) return `Groq is having trouble right now (${error.status}). Try again in a moment.`
  return `Groq returned an error (${error.status}): ${error.message}`
}
