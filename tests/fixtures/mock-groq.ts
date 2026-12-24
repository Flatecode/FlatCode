import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { ChatRequest } from '../../src/main/groq/types'

export interface MockReply {
  text?: string
  reasoning?: string
  toolCalls?: { name: string; args: unknown }[]
  finishReason?: string
  /** Extra fields merged into the delta, such as executed_tools. */
  delta?: Record<string, unknown>
  headers?: Record<string, string>
  /** Answer with an HTTP error instead. */
  error?: { status: number; body: unknown }
  /** Send this error as an event inside the stream. */
  streamError?: unknown
  /** Milliseconds between chunks. */
  delay?: number
  /** Stop halfway without finishing. */
  cut?: boolean
}
export type MockScript = (request: ChatRequest, index: number) => MockReply | Promise<MockReply>

export const MOCK_MODELS = [
  { id: 'openai/gpt-oss-20b', owned_by: 'OpenAI', active: true, context_window: 131072, max_completion_tokens: 65536 },
  { id: 'openai/gpt-oss-120b', owned_by: 'OpenAI', active: true, context_window: 131072, max_completion_tokens: 65536 },
  { id: 'qwen/qwen3.8-27b', owned_by: 'Alibaba Cloud', active: true, context_window: 131072, max_completion_tokens: 16384 },
  { id: 'llama-3.1-8b-instant', owned_by: 'Meta', active: true, context_window: 131072, max_completion_tokens: 131072 },
  { id: 'whisper-large-v3', owned_by: 'OpenAI', active: true, context_window: 448, max_completion_tokens: 448 },
  { id: 'old/retired-70b', owned_by: 'Old', active: false, context_window: 131072, max_completion_tokens: 8192 }
]

/** A local server that speaks enough of Groq's API to run the whole app without a key. */
export class MockGroq {
  readonly requests: ChatRequest[] = []
  readonly authHeaders: (string | undefined)[] = []
  models: unknown[] = MOCK_MODELS
  rejectKey = false
  private readonly server = createServer((req, res) => {
    this.handle(req, res).catch(() => res.destroy())
  })
  private callId = 0

  constructor(public script: MockScript) {}

  async start(port = 0): Promise<string> {
    await new Promise<void>((done) => this.server.listen(port, '127.0.0.1', done))
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/openai/v1`
  }

  async stop(): Promise<void> {
    this.server.closeAllConnections()
    await new Promise((done) => this.server.close(done))
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    this.authHeaders.push(req.headers.authorization)
    const json = (status: number, body: unknown, headers: Record<string, string> = {}): void => {
      res.writeHead(status, { 'content-type': 'application/json', ...headers }).end(JSON.stringify(body))
    }
    if (this.rejectKey) {
      return json(401, { error: { message: 'Invalid API Key', type: 'invalid_request_error', code: 'invalid_api_key' } })
    }
    if (req.url?.endsWith('/models')) return json(200, { object: 'list', data: this.models })

    const parts: Buffer[] = []
    for await (const part of req) parts.push(part as Buffer)
    const request = JSON.parse(Buffer.concat(parts).toString('utf8')) as ChatRequest
    this.requests.push(request)
    const reply = await this.script(request, this.requests.length - 1)
    if (reply.error) return json(reply.error.status, reply.error.body, reply.headers)

    res.writeHead(200, { 'content-type': 'text/event-stream', ...reply.headers })
    const send = async (payload: unknown): Promise<void> => {
      res.write(`data: ${typeof payload === 'string' ? payload : JSON.stringify(payload)}\n\n`)
      if (reply.delay) await new Promise((done) => setTimeout(done, reply.delay))
    }
    const delta = (fields: unknown, finish_reason: string | null = null): Promise<void> =>
      send({ id: 'chatcmpl-mock', model: request.model, choices: [{ index: 0, delta: fields, finish_reason }] })

    await delta({ role: 'assistant', content: '' })
    for (const piece of chunks(reply.reasoning)) await delta({ reasoning: piece })
    for (const piece of chunks(reply.text)) await delta({ content: piece })
    if (reply.delta) await delta(reply.delta)
    if (reply.cut) return void res.end()
    if (reply.streamError) {
      await send({ error: reply.streamError })
      return void res.end()
    }
    for (const [index, call] of (reply.toolCalls ?? []).entries()) {
      const args = typeof call.args === 'string' ? call.args : JSON.stringify(call.args)
      const id = `call_${++this.callId}`
      await delta({ tool_calls: [{ index, id, type: 'function', function: { name: call.name, arguments: '' } }] })
      const middle = Math.ceil(args.length / 2)
      for (const piece of [args.slice(0, middle), args.slice(middle)]) {
        if (piece) await delta({ tool_calls: [{ index, function: { arguments: piece } }] })
      }
    }
    const size = Math.ceil(JSON.stringify(request.messages).length / 4)
    await send({
      id: 'chatcmpl-mock',
      model: request.model,
      choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason ?? (reply.toolCalls ? 'tool_calls' : 'stop') }],
      x_groq: { usage: { prompt_tokens: size, completion_tokens: 20, total_tokens: size + 20 } }
    })
    await send('[DONE]')
    res.end()
  }
}

function chunks(text: string | undefined): string[] {
  return text?.match(/[\s\S]{1,14}/g) ?? []
}
