import { mkdtemp, realpath, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AgentEvent, ApprovalDecision, Chat, ChatItem, NoticeItem, PermissionMode, ToolItem } from '../../src/shared/types'
import type { Encryptor } from '../../src/main/secrets'
import { createServices, type Services } from '../../src/main/services'
import { MockGroq, type MockReply, type MockScript } from './mock-groq'

/** Reversible stand-in for safeStorage. Not encryption, but the output never contains the input. */
export const fakeEncryptor: Encryptor = {
  available: async () => true,
  encrypt: async (plain) => Buffer.from(plain, 'utf8').map((byte) => byte ^ 0x5a) as Buffer,
  decrypt: async (cipher) => Buffer.from(cipher.map((byte) => byte ^ 0x5a)).toString('utf8')
}

export async function tempDir(): Promise<string> {
  return realpath(await mkdtemp(join(tmpdir(), 'flatcode-test-')))
}

export async function writeFiles(dir: string, files: Record<string, string>): Promise<void> {
  for (const [name, text] of Object.entries(files)) {
    await mkdir(dirname(join(dir, name)), { recursive: true })
    await writeFile(join(dir, name), text)
  }
}

export interface Harness {
  services: Services
  groq: MockGroq
  project: string
  dataDir: string
  chat: Chat
  events: AgentEvent[]
  /** Sends a message and waits for the run to finish. */
  run: (text: string) => Promise<void>
  tools: () => ToolItem[]
  notices: () => NoticeItem[]
  lastText: () => string
  dispose: () => Promise<void>
}

interface Options {
  mode?: PermissionMode
  files?: Record<string, string>
  /** Answers approvals. Without it, a run that asks will wait. */
  onApproval?: (item: ToolItem) => ApprovalDecision
}

export function script(...replies: MockReply[]): MockScript {
  return (_request, index) => replies[index] ?? { text: 'Done.' }
}

export async function createHarness(mock: MockScript, options: Options = {}): Promise<Harness> {
  const [project, dataDir] = await Promise.all([tempDir(), tempDir()])
  await writeFiles(project, options.files ?? {})
  const groq = new MockGroq(mock)
  const groqBaseUrl = await groq.start()
  const events: AgentEvent[] = []
  let services: Services | null = null
  const answered = new Set<string>()

  services = await createServices({
    dataDir,
    version: '0.0.0',
    encryptor: fakeEncryptor,
    fetch: (url, init) => fetch(url, init),
    groqBaseUrl,
    setTitleBar: () => undefined,
    emit: {
      agent: (event) => {
        events.push(structuredClone(event))
        if (event.type !== 'item' || event.item.kind !== 'tool' || !event.item.approval || !options.onApproval) return
        const { id } = event.item.approval
        if (answered.has(id)) return
        answered.add(id)
        const decision = options.onApproval(structuredClone(event.item))
        queueMicrotask(() => services?.agent.approve(id, decision))
      },
      terminal: () => undefined,
      processes: () => undefined,
      mcp: () => undefined,
      files: () => undefined
    }
  })
  await services.secrets.setGroqKey('gsk_test_key_1234567890')
  const chat = await services.store.createChat(project, null, options.mode ?? 'full')
  const ofKind = <K extends ChatItem['kind']>(kind: K): Extract<ChatItem, { kind: K }>[] =>
    chat.items.filter((item): item is Extract<ChatItem, { kind: K }> => item.kind === kind)

  const current = services
  return {
    services: current,
    groq,
    project,
    dataDir,
    chat,
    events,
    run: async (text) => {
      await current.agent.send(chat.id, text)
      await current.agent.settled(chat.id)
    },
    tools: () => ofKind('tool'),
    notices: () => ofKind('notice'),
    lastText: () => ofKind('assistant').at(-1)?.text ?? '',
    dispose: async () => {
      await current.shutdown()
      await groq.stop()
      await Promise.all([project, dataDir].map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 5 })))
    }
  }
}

export async function until(check: () => boolean, ms = 10_000): Promise<void> {
  const end = Date.now() + ms
  while (!check()) {
    if (Date.now() > end) throw new Error('Timed out waiting')
    await new Promise((done) => setTimeout(done, 10))
  }
}
