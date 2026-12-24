import { existsSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createHarness, script, until, type Harness } from '../fixtures/harness'
import type { MockReply } from '../fixtures/mock-groq'

let h: Harness
afterEach(() => h.dispose())

const call = (name: string, args: unknown): MockReply => ({ toolCalls: [{ name, args }] })
const node = `"${process.execPath}"`

describe('agent loop', () => {
  it('reads, edits, runs the tests, fixes its own mistake and finishes', async () => {
    h = await createHarness(
      script(
        call('read_file', { path: 'add.js' }),
        call('edit_file', { path: 'add.js', old_string: 'a - b', new_string: 'a * b' }),
        call('run_command', { command: 'node test.js' }),
        call('edit_file', { path: 'add.js', old_string: 'a * b', new_string: 'a + b' }),
        call('run_command', { command: 'node test.js' }),
        { text: 'Fixed `add` and the test passes.' }
      ),
      {
        files: {
          'add.js': 'module.exports = (a, b) => a - b\n',
          'test.js': "const add = require('./add')\nif (add(2, 3) !== 5) { console.error('expected 5, got ' + add(2, 3)); process.exit(1) }\nconsole.log('ok')\n"
        }
      }
    )
    await h.run('Fix add')

    expect(await readFile(join(h.project, 'add.js'), 'utf8')).toBe('module.exports = (a, b) => a + b\n')
    expect(h.tools().map((tool) => tool.status)).toEqual(['done', 'done', 'error', 'done', 'done'])
    // The failure reached the model, which is what lets it correct itself.
    expect(JSON.stringify(h.groq.requests[3]?.messages)).toContain('expected 5, got 6')
    expect(h.lastText()).toContain('test passes')
    expect(h.chat.title).toBe('Fix add')
  })

  it('sends the key, tools and a system prompt, and picks the strongest model', async () => {
    h = await createHarness(script({ text: 'Hi' }), { files: { 'FLATCODE.md': 'Always use tabs.' } })
    await h.run('hello')
    const request = h.groq.requests[0]
    expect(h.groq.authHeaders.at(-1)).toBe('Bearer gsk_test_key_1234567890')
    expect(request?.model).toBe('openai/gpt-oss-120b')
    expect(request?.messages[0]?.content).toContain('Always use tabs.')
    expect(request?.tools).toHaveLength(12)
    expect(request).toMatchObject({ stream: true, reasoning_effort: 'medium', tool_choice: 'auto' })
  })

  it('uses the model picked mid-chat from the next step on', async () => {
    h = await createHarness(script({ text: 'one' }, { text: 'two' }))
    await h.run('first')
    h.chat.model = 'qwen/qwen3.8-27b'
    await h.run('second')
    expect(h.groq.requests.map((request) => request.model)).toEqual(['openai/gpt-oss-120b', 'qwen/qwen3.8-27b'])
    expect(h.groq.requests[1]).toMatchObject({ reasoning_format: 'parsed' })
  })

  it('stops at the step limit and can continue', async () => {
    let n = 0
    h = await createHarness(() => (n++ < 4 ? call('list_folder', { path: n % 2 ? '.' : 'sub' }) : { text: 'finished' }), {
      files: { 'sub/a.txt': 'a' }
    })
    await h.services.store.updateSettings({ stepLimit: 3 })
    await h.run('loop')
    expect(h.groq.requests).toHaveLength(3)
    expect(h.notices().at(-1)).toMatchObject({ action: 'continue' })
    await h.services.agent.continue(h.chat.id)
    await h.services.agent.settled(h.chat.id)
    expect(h.lastText()).toBe('finished')
  })

  it('pauses when the model repeats the same call', async () => {
    h = await createHarness(() => call('list_folder', {}))
    await h.run('go')
    expect(h.groq.requests).toHaveLength(4)
    expect(h.notices().at(-1)?.text).toContain('repeated')
  })

  it('Stop kills a running command and leaves a valid history', async () => {
    h = await createHarness(
      script(call('run_command', { command: `${node} -e "console.log('started'); setTimeout(() => {}, 60000)"` }), {
        text: 'ok'
      })
    )
    await h.services.agent.send(h.chat.id, 'run it')
    await until(() => h.tools()[0]?.output.includes('started') ?? false)
    const begin = Date.now()
    await h.services.agent.stop(h.chat.id)
    expect(Date.now() - begin).toBeLessThan(5000)
    expect(h.tools()[0]?.status).toBe('cancelled')
    expect(h.notices().at(-1)?.text).toBe('Stopped.')
    await h.run('and now')
    const roles = h.groq.requests[1]?.messages.map((message) => message.role)
    expect(roles).toEqual(['system', 'user', 'assistant', 'tool', 'user'])
  })

  it('Stop interrupts a streaming answer and keeps what was said', async () => {
    h = await createHarness(script({ text: 'word '.repeat(400), delay: 5 }))
    await h.services.agent.send(h.chat.id, 'talk')
    await until(() => h.lastText().length > 30)
    await h.services.agent.stop(h.chat.id)
    expect(h.lastText().length).toBeLessThan(1900)
    expect(h.services.agent.state(h.chat.id).run.phase).toBe('idle')
  })

  it('delivers messages sent during a run before the next step', async () => {
    h = await createHarness(async (_request, index) => {
      if (index === 0) await h.services.agent.send(h.chat.id, 'use blue')
      return index === 0 ? call('list_folder', {}) : { text: 'blue it is' }
    })
    await h.run('paint')
    expect(h.groq.requests[1]?.messages.at(-1)).toEqual({ role: 'user', content: 'use blue' })
    expect(h.groq.requests).toHaveLength(2)
  })

  it('asks for a check once after edits when the project has one', async () => {
    h = await createHarness(script(call('write_file', { path: 'a.txt', content: 'x' }), { text: 'Done' }, { text: 'No check needed' }), {
      files: { 'package.json': JSON.stringify({ scripts: { test: 'node test.js' } }) }
    })
    await h.run('make a file')
    expect(h.groq.requests).toHaveLength(3)
    expect(h.groq.requests[2]?.messages.at(-1)?.content).toContain('npm run test')
  })

  it('restores todos and answers unknown tools and bad arguments', async () => {
    h = await createHarness(
      script(
        call('update_todos', { todos: [{ content: 'one', status: 'in_progress' }] }),
        call('make_coffee', {}),
        call('read_file', { file: 'x' }),
        { text: 'ok' }
      )
    )
    await h.run('go')
    expect(h.chat.todos).toEqual([{ content: 'one', status: 'in_progress' }])
    expect(h.tools()[1]?.output).toContain('no tool called make_coffee')
    expect(h.tools()[2]?.output).toContain('Invalid arguments')
  })
})

describe('Groq failures', () => {
  const rateLimited = (retryAfter: string): MockReply => ({
    headers: { 'retry-after': retryAfter },
    error: { status: 429, body: { error: { message: 'Rate limit reached', type: 'tokens', code: 'rate_limit_exceeded' } } }
  })

  it('waits as told on a rate limit, says so, and carries on', async () => {
    h = await createHarness(script(rateLimited('0.05'), { text: 'back' }))
    await h.run('hi')
    expect(h.lastText()).toBe('back')
    const waiting = h.events.find((event) => event.type === 'run' && event.run.phase === 'retrying')
    expect(waiting).toMatchObject({ run: { message: expect.stringContaining('Groq rate limit reached') } })
  })

  it('does not sit through a daily limit', async () => {
    h = await createHarness(script(rateLimited('2580')))
    await h.run('hi')
    expect(h.groq.requests).toHaveLength(1)
    expect(h.notices().at(-1)).toMatchObject({ level: 'error', text: expect.stringContaining('43m') })
  })

  it('retries a stream that was cut off without duplicating text', async () => {
    h = await createHarness(script({ text: 'half of an ans', cut: true }, { text: 'whole answer' }))
    await h.run('hi')
    expect(h.chat.items.filter((item) => item.kind === 'assistant')).toHaveLength(1)
    expect(h.lastText()).toBe('whole answer')
  })

  it('feeds rejected tool calls back to the model', async () => {
    h = await createHarness(
      script(
        {
          error: {
            status: 400,
            body: { error: { message: 'Failed to call a function.', code: 'tool_use_failed', failed_generation: '{"name": bad}' } }
          }
        },
        { streamError: { message: 'Tool call validation failed', code: 'tool_use_failed', status_code: 400 } },
        { text: 'recovered' }
      )
    )
    await h.run('hi')
    expect(h.lastText()).toBe('recovered')
    expect(h.groq.requests[1]?.messages.at(-1)?.content).toContain('{"name": bad}')
  })

  it('learns the plan limit from a 413 and shrinks the request', async () => {
    const big = 'line of text\n'.repeat(4000)
    h = await createHarness(
      (request) => {
        const size = JSON.stringify(request.messages).length / 4 + (request.max_completion_tokens ?? 0)
        if (size > 8000) {
          return {
            error: {
              status: 413,
              body: {
                error: {
                  message: `Request too large for model \`openai/gpt-oss-120b\` on tokens per minute (TPM): Limit 8000, Requested ${Math.round(size)}`,
                  type: 'tokens',
                  code: 'rate_limit_exceeded'
                }
              }
            }
          }
        }
        return request.messages.some((message) => message.role === 'tool') ? { text: 'fits' } : call('read_file', { path: 'big.txt' })
      },
      { files: { 'big.txt': big } }
    )
    await h.run('read it')
    expect(h.lastText()).toBe('fits')
    expect(h.services.agent.state(h.chat.id).usage?.budget).toBeLessThan(8000)
  })

  it('explains a rejected key and offers Settings', async () => {
    h = await createHarness(script({ text: 'x' }))
    await h.services.models.list()
    h.groq.rejectKey = true
    await h.run('hi')
    expect(h.notices().at(-1)).toMatchObject({ level: 'error', action: 'settings' })
  })

  it('drops reasoning options a model does not accept', async () => {
    h = await createHarness((request) =>
      request.reasoning_effort
        ? { error: { status: 400, body: { error: { message: '`reasoning_effort` is not supported with this model' } } } }
        : { text: 'fine' }
    )
    await h.run('hi')
    expect(h.lastText()).toBe('fine')
  })
})

describe('long chats', () => {
  it('summarizes older messages, keeps them visible and keeps the latest request', async () => {
    let step = 0
    h = await createHarness(
      (request) => {
        if (!request.tools) return { text: 'SUMMARY: user wants the parts read.' }
        step++
        return step <= 8 ? call('read_file', { path: `part${step}.txt` }) : { text: 'read them all' }
      },
      { files: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`part${i + 1}.txt`, `${i} lorem ipsum\n`.repeat(1500)])) }
    )
    h.groq.models = [{ id: 'openai/gpt-oss-120b', owned_by: 'OpenAI', context_window: 24_000, max_completion_tokens: 8000 }]
    await h.run('Read every part and remember the word FALCON')

    expect(h.lastText()).toBe('read them all')
    expect(h.chat.summary?.text).toContain('SUMMARY')
    expect(h.tools()).toHaveLength(8)
    const last = JSON.stringify(h.groq.requests.at(-1)?.messages)
    expect(last).toContain('SUMMARY: user wants')
    expect(last).toContain('FALCON')
    for (const request of h.groq.requests) {
      expect(JSON.stringify(request.messages).length / 3.6).toBeLessThan(24_000)
      // Every tool result answers a call that is still in the conversation.
      const ids = new Set(request.messages.flatMap((m) => (m.role === 'assistant' ? (m.tool_calls ?? []).map((c) => c.id) : [])))
      for (const message of request.messages) if (message.role === 'tool') expect(ids.has(message.tool_call_id)).toBe(true)
    }
  })
})

describe('permissions in a run', () => {
  it('shows the exact diff and writes nothing until it is accepted', async () => {
    let contentsWhenAsked = ''
    h = await createHarness(
      script(call('read_file', { path: 'a.txt' }), call('edit_file', { path: 'a.txt', old_string: 'old', new_string: 'new' }), { text: 'ok' }),
      {
        mode: 'ask',
        files: { 'a.txt': 'old\n' },
        onApproval: (item) => {
          contentsWhenAsked = JSON.stringify(item.display)
          return 'once'
        }
      }
    )
    await h.run('edit')
    expect(JSON.parse(contentsWhenAsked)).toEqual({ type: 'diff', path: 'a.txt', before: 'old\n', after: 'new\n', isNew: false })
    expect(await readFile(join(h.project, 'a.txt'), 'utf8')).toBe('new\n')
  })

  it('a rejection cancels the rest of the step and hands control back', async () => {
    h = await createHarness(
      script({
        toolCalls: [
          { name: 'write_file', args: { path: 'a.txt', content: '1' } },
          { name: 'write_file', args: { path: 'b.txt', content: '2' } }
        ]
      }),
      { mode: 'ask', onApproval: () => 'deny' }
    )
    await h.run('write')
    expect(h.tools().map((tool) => tool.status)).toEqual(['denied', 'cancelled'])
    expect(existsSync(join(h.project, 'a.txt'))).toBe(false)
    expect(existsSync(join(h.project, 'b.txt'))).toBe(false)
    expect(h.groq.requests).toHaveLength(1)
  })

  it('remembers an exact command, and only that command', async () => {
    let asked = 0
    h = await createHarness(
      script(
        call('run_command', { command: 'echo one' }),
        call('run_command', { command: 'echo one' }),
        call('run_command', { command: 'echo one && echo two' }),
        { text: 'ok' }
      ),
      { mode: 'ask', onApproval: () => (asked++, 'remember') }
    )
    await h.run('go')
    expect(asked).toBe(2)
  })

  it('refuses an approved edit when the file changed while waiting', async () => {
    h = await createHarness(
      script(call('read_file', { path: 'a.txt' }), call('edit_file', { path: 'a.txt', old_string: 'old', new_string: 'new' }), { text: 'ok' }),
      { mode: 'ask', files: { 'a.txt': 'old\n' } }
    )
    await h.services.agent.send(h.chat.id, 'edit')
    await until(() => h.tools()[1]?.status === 'awaiting')
    await writeFile(join(h.project, 'a.txt'), 'old but edited by me\n')
    h.services.agent.approve(h.tools()[1]?.approval?.id ?? '', 'once')
    await h.services.agent.settled(h.chat.id)
    expect(h.tools()[1]?.output).toContain('changed since you read it')
    expect(await readFile(join(h.project, 'a.txt'), 'utf8')).toBe('old but edited by me\n')
  })

  it('asks before leaving the project, even in Full auto', async () => {
    const reasons: string[] = []
    h = await createHarness(script(call('read_file', { path: '../secret.txt' }), { text: 'ok' }), {
      mode: 'full',
      onApproval: (item) => (reasons.push(item.approval?.reason ?? ''), 'deny')
    })
    await h.run('peek')
    expect(reasons[0]).toContain('outside the open project folder')
  })
})
