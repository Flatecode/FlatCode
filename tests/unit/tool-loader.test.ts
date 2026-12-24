import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LOADER } from '../../src/main/agent/tool-loader'
import type { ChatRequest } from '../../src/main/groq/types'
import { createHarness, until, type Harness } from '../fixtures/harness'
import type { MockReply, MockScript } from '../fixtures/mock-groq'

let h: Harness
afterEach(() => h.dispose())

const call = (name: string, args: unknown): MockReply => ({ toolCalls: [{ name, args }] })
const names = (request: ChatRequest | undefined): string[] =>
  (request?.tools ?? []).map((tool) => (tool.type === 'function' ? tool.function.name : tool.type))

/** `extra` bulky tools are roughly 270 tokens each. */
async function start(mock: MockScript, extra: number): Promise<void> {
  h = await createHarness(mock)
  const view = await h.services.mcp.save(null, {
    name: 'Big',
    enabled: true,
    transport: {
      type: 'stdio',
      command: process.execPath,
      args: [resolve('tests/fixtures/mcp-server.mjs'), 'stdio'],
      env: [{ name: 'FIXTURE_EXTRA', value: String(extra) }]
    }
  })
  expect(view.status).toBe('connected')
}

describe('connector tools', () => {
  it('are all sent when they are few', async () => {
    await start(() => ({ text: 'ok' }), 3)
    await h.run('hi')
    expect(names(h.groq.requests[0])).toContain('mcp__big__report_3')
    expect(names(h.groq.requests[0])).not.toContain(LOADER)
  })

  it('are listed by name and loaded on demand when they are many', async () => {
    const replies = [call(LOADER, { tools: ['mcp__big__report_7', 'report 12'] }), call('mcp__big__report_7', { id: 5 }), { text: 'done' }]
    await start((_request, index) => replies[index] ?? { text: 'done' }, 60)
    await h.run('report please')

    const [first, second, third] = h.groq.requests
    expect(names(first).filter((name) => name.startsWith('mcp__'))).toEqual([])
    const loader = first?.tools?.find((tool) => tool.type === 'function' && tool.function.name === LOADER)
    expect(JSON.stringify(loader)).toContain('mcp__big__ + echo, token, report_1, report_2')
    expect(names(second)).toEqual(expect.arrayContaining(['mcp__big__report_7', 'mcp__big__report_12', 'read_file']))
    expect(JSON.stringify(third?.messages)).toContain('report 7 for 5')
  })

  it('keeps every request within a small plan', async () => {
    const replies = [
      call(LOADER, { tools: ['report_1', 'report_2', 'report_3', 'report_4', 'report_5'] }),
      call(LOADER, { tools: ['report_40'] }),
      call('mcp__big__report_40', { id: 1 })
    ]
    await start((_request, index) => ({ headers: { 'x-ratelimit-limit-tokens': '8000' }, ...(replies[index] ?? { text: 'done' }) }), 60)
    await h.run('go')
    for (const request of h.groq.requests.slice(1)) {
      expect(JSON.stringify([request.messages, request.tools]).length / 4 + (request.max_completion_tokens ?? 0)).toBeLessThan(8000)
    }
    expect(names(h.groq.requests[2])).toContain('mcp__big__report_40')
    expect(h.tools().at(-1)).toMatchObject({ status: 'done' })
  })

  it('loads a tool the model called too early', async () => {
    await start((_request, index) => {
      if (index === 0) {
        const message = "Tool call validation failed: attempted to call tool 'mcp__big__report_9' which was not in request.tools"
        return { error: { status: 400, body: { error: { message, code: 'tool_use_failed' } } } }
      }
      return index === 1 ? call('mcp__big__report_9', { id: 2 }) : { text: 'done' }
    }, 60)
    await h.run('go')
    expect(names(h.groq.requests[1]).filter((name) => name.startsWith('mcp__'))).toEqual(['mcp__big__report_9'])
    expect(h.tools().at(-1)).toMatchObject({ status: 'done', output: expect.stringContaining('report 9 for 2') })
  })

  it('answers a request for tools that do not exist', async () => {
    await start((_request, index) => (index === 0 ? call(LOADER, { tools: ['zzz'] }) : { text: 'done' }), 60)
    await h.run('go')
    expect(h.tools()[0]).toMatchObject({ status: 'error', output: expect.stringContaining('No connector tool matches') })
  })
})

describe('connected services', () => {
  /** Recognized as Roblox Studio by its launcher's path, which the stand-in ignores. */
  const studio = (needs: string): Promise<{ status: string }> =>
    h.services.mcp.save(null, {
      name: 'Roblox Studio',
      enabled: true,
      transport: {
        type: 'stdio',
        command: process.execPath,
        args: [resolve('tests/fixtures/mcp-server.mjs'), 'stdio', 'C:\\Roblox\\mcp.bat'],
        env: [{ name: 'FIXTURE_NEEDS', value: needs }]
      }
    })
  const system = (index: number): string => String(h.groq.requests[index]?.messages[0]?.content)

  it('are explained to the agent, and picked up when Studio opens after FlatCode', async () => {
    h = await createHarness((_request, index) => (index === 1 ? call('mcp__roblox_studio__echo', { text: 'door' }) : { text: 'ok' }))
    const open = join(h.dataDir, 'studio-open')
    expect((await studio(open)).status).toBe('error')
    await h.run('add a door to my game')
    expect(system(0)).toContain('Roblox Studio is set up but cannot be reached')

    await writeFile(open, '')
    await h.run('try again')
    expect(system(1)).toContain('make the change in Studio with these tools')
    expect(names(h.groq.requests[1])).toContain('mcp__roblox_studio__echo')
    expect(h.tools().at(-1)).toMatchObject({ status: 'done', output: expect.stringContaining('echo: door') })
  })

  it('are not mentioned when there are none', async () => {
    h = await createHarness(() => ({ text: 'ok' }))
    await h.run('hi')
    expect(system(0)).not.toContain('Connected services')
  })

  it('offers tools that a server adds while it runs', async () => {
    h = await createHarness((_request, index) => (index === 0 ? call('mcp__roblox_studio__grow', {}) : { text: 'ok' }))
    expect((await studio(process.execPath)).status).toBe('connected')
    await h.run('go')
    await until(() => h.services.mcp.list()[0]?.tools.some((tool) => tool.name === 'late') === true)
    await h.run('again')
    expect(names(h.groq.requests.at(-1))).toContain('mcp__roblox_studio__late')
  })
})
