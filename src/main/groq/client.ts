import { AbortError, errorMessage } from '../util'
import { GroqError, parseDuration } from './errors'
import type { ChatRequest, ChatResult, ExecutedTool, GroqToolCall, Usage } from './types'

export type FetchLike = (url: string, init?: RequestInit) => Promise<Response>

const DEFAULT_BASE_URL = 'https://api.groq.com/openai/v1'
const IDLE_TIMEOUT_MS = 120_000

interface Chunk {
  choices?: {
    delta?: {
      content?: string | null
      reasoning?: string | null
      tool_calls?: { index?: number; id?: string; function?: { name?: string; arguments?: string } }[]
      executed_tools?: (ExecutedTool & { index?: number })[]
    }
    finish_reason?: string | null
  }[]
  usage?: Usage | null
  x_groq?: { usage?: Usage | null; error?: string | null }
  error?: ErrorBody | string
}
interface ErrorBody {
  message?: string
  type?: string
  code?: string
  failed_generation?: string
  status_code?: number
}

export interface StreamHandlers {
  onText?: (text: string) => void
  onReasoning?: (text: string) => void
}

export class GroqClient {
  constructor(
    private readonly getKey: () => Promise<string | null>,
    private readonly fetchFn: FetchLike,
    private readonly baseUrl: string = DEFAULT_BASE_URL,
    private readonly idleTimeoutMs: number = IDLE_TIMEOUT_MS
  ) {}

  async listModels(): Promise<unknown[]> {
    const response = await this.request('/models', { method: 'GET' }, AbortSignal.timeout(20_000))
    const body = (await response.json()) as { data?: unknown[] }
    return Array.isArray(body.data) ? body.data : []
  }

  async streamChat(body: ChatRequest, signal: AbortSignal, handlers: StreamHandlers = {}): Promise<ChatResult> {
    const idle = new AbortController()
    let timer = setTimeout(() => idle.abort(), this.idleTimeoutMs)
    const keepAlive = (): void => {
      clearTimeout(timer)
      timer = setTimeout(() => idle.abort(), this.idleTimeoutMs)
    }
    try {
      const response = await this.request(
        '/chat/completions',
        { method: 'POST', body: JSON.stringify({ ...body, stream: true }) },
        AbortSignal.any([signal, idle.signal])
      )
      return await this.readStream(response, handlers, keepAlive)
    } catch (error) {
      if (signal.aborted) throw new AbortError()
      if (error instanceof GroqError) throw error
      throw new GroqError(idle.signal.aborted ? 'the connection went quiet' : errorMessage(error), 0)
    } finally {
      clearTimeout(timer)
    }
  }

  private async request(path: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
    const key = await this.getKey()
    if (!key) throw new GroqError('No Groq API key is set. Add one in Settings.', 401, 'no_key')
    let response: Response
    try {
      response = await this.fetchFn(this.baseUrl + path, {
        ...init,
        signal,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }
      })
    } catch (error) {
      if (signal.aborted) throw error
      throw new GroqError(errorMessage(error), 0)
    }
    if (!response.ok) throw await toError(response)
    return response
  }

  private async readStream(response: Response, handlers: StreamHandlers, keepAlive: () => void): Promise<ChatResult> {
    const result: ChatResult = {
      text: '',
      reasoning: '',
      toolCalls: [],
      executedTools: [],
      finishReason: null,
      usage: null,
      tokensPerMinute: Number(response.headers.get('x-ratelimit-limit-tokens')) || null
    }
    const calls = new Map<number, GroqToolCall>()
    const executed = new Map<number, ExecutedTool>()
    let finished = false

    for await (const data of sseData(response, keepAlive)) {
      if (data === '[DONE]') {
        finished = true
        break
      }
      let chunk: Chunk
      try {
        chunk = JSON.parse(data) as Chunk
      } catch {
        continue
      }
      if (chunk.error) throw fromBody(chunk.error, 0, null)
      if (chunk.x_groq?.error) throw new GroqError(chunk.x_groq.error, 0)
      result.usage = chunk.usage ?? chunk.x_groq?.usage ?? result.usage
      const choice = chunk.choices?.[0]
      if (!choice) continue
      if (choice.delta?.content) {
        result.text += choice.delta.content
        handlers.onText?.(choice.delta.content)
      }
      if (choice.delta?.reasoning) {
        result.reasoning += choice.delta.reasoning
        handlers.onReasoning?.(choice.delta.reasoning)
      }
      for (const part of choice.delta?.tool_calls ?? []) {
        const index = part.index ?? calls.size
        const call = calls.get(index) ?? { id: '', type: 'function', function: { name: '', arguments: '' } }
        if (part.id) call.id = part.id
        call.function.name += part.function?.name ?? ''
        call.function.arguments += part.function?.arguments ?? ''
        calls.set(index, call)
      }
      for (const tool of choice.delta?.executed_tools ?? []) {
        const index = tool.index ?? executed.size
        executed.set(index, { ...executed.get(index), ...tool })
      }
      if (choice.finish_reason) result.finishReason = choice.finish_reason
    }
    if (!finished && !result.finishReason) throw new GroqError('the response was cut off', 0)

    result.toolCalls = [...calls.entries()].sort(([a], [b]) => a - b).map(([, call]) => call)
    result.executedTools = [...executed.values()]
    return result
  }
}

async function* sseData(response: Response, keepAlive: () => void): AsyncGenerator<string> {
  if (!response.body) throw new GroqError('empty response', 0)
  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    for (;;) {
      const { done, value } = await reader.read()
      keepAlive()
      buffer += decoder.decode(value, { stream: !done })
      const lines = buffer.split(/\r?\n/)
      buffer = done ? '' : (lines.pop() ?? '')
      for (const line of lines) {
        if (line.startsWith('data:')) yield line.slice(5).trim()
      }
      if (done) return
    }
  } finally {
    reader.cancel().catch(() => undefined)
  }
}

async function toError(response: Response): Promise<GroqError> {
  const retryAfter = parseDuration(response.headers.get('retry-after'))
  const text = await response.text().catch(() => '')
  let body: { error?: ErrorBody | string } = {}
  try {
    body = JSON.parse(text) as typeof body
  } catch {
    // Proxies and outages answer with HTML; the status is all we need then.
  }
  return fromBody(body.error ?? { message: response.statusText || 'no details given' }, response.status, retryAfter)
}

function fromBody(error: ErrorBody | string, status: number, retryAfterMs: number | null): GroqError {
  if (typeof error === 'string') return new GroqError(error, status, null, null, retryAfterMs)
  const message = errorMessage(error.message ?? 'no details given')
  const hinted = /try again in ([\dhms.]+[hms])/i.exec(message)?.[1]
  return new GroqError(
    message,
    status || (error.status_code ?? (error.code === 'rate_limit_exceeded' ? 429 : error.code ? 400 : 0)),
    error.code ?? null,
    error.type ?? null,
    retryAfterMs ?? parseDuration(hinted),
    error.failed_generation ?? null
  )
}
