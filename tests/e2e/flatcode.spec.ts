import { existsSync } from 'node:fs'
import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join, resolve } from 'node:path'
import { expect, test } from '@playwright/test'
import { startHttp } from '../fixtures/mcp-server.mjs'
import type { MockReply } from '../fixtures/mock-groq'
import { tempDir, writeFiles } from '../fixtures/harness'
import { launch, send, setUp, type RunningApp } from './app'

let running: RunningApp
test.afterEach(() => running.close())

const PROJECT = {
  'package.json': JSON.stringify({ name: 'todo-api', type: 'module', scripts: { test: 'node --test' } }, null, 2) + '\n',
  'FLATCODE.md': 'Use plain ES modules and no dependencies.\n',
  'README.md': '# todo-api\n\nA small in-memory to-do store.\n',
  'src/store.js': `const items = []

export function add(title) {
  const item = { id: items.length + 1, title, done: false }
  items.push(item)
  return item
}

export function list() {
  return [...items]
}
`,
  'test/store.test.js': `import assert from 'node:assert/strict'
import { test } from 'node:test'
import { add, list } from '../src/store.js'

test('adds an item', () => {
  add('Buy milk')
  assert.equal(list()[0].title, 'Buy milk')
})
`
}
const call = (name: string, args: unknown, extra: MockReply = {}): MockReply => ({ ...extra, toolCalls: [{ name, args }] })
const todos = (...states: string[]): MockReply =>
  call('update_todos', {
    todos: ['Read the store and its tests', 'Add complete(id) with tests', 'Run the test suite'].map((content, i) => ({ content, status: states[i] }))
  })
const TEST_ADDITION = `
test('completes an item by id', () => {
  const item = add('Walk the dog')
  complete(item.id)
  assert.equal(list().find((entry) => entry.id === item.id).done, true)
})

test('rejects an unknown id', () => {
  assert.throws(() => complete(999), /No item 999/)
})
`

/** The model's side of a realistic task, including a mistake that only the tests reveal. */
const FEATURE: MockReply[] = [
  todos('in_progress', 'pending', 'pending'),
  call('read_file', { path: 'src/store.js' }, { reasoning: 'I need to see the store first.', text: "I'll look at the store and its tests first." }),
  call('read_file', { path: 'test/store.test.js' }),
  todos('completed', 'in_progress', 'pending'),
  call('edit_file', {
    path: 'src/store.js',
    old_string: 'export function list() {',
    new_string: `export function complete(id) {
  const item = items[id]
  if (!item) throw new Error(\`No item \${id}\`)
  item.done = true
  return item
}

export function list() {`
  }),
  call('edit_file', { path: 'test/store.test.js', old_string: 'import { add, list }', new_string: 'import { add, complete, list }' }),
  call('edit_file', {
    path: 'test/store.test.js',
    old_string: "  assert.equal(list()[0].title, 'Buy milk')\n})\n",
    new_string: "  assert.equal(list()[0].title, 'Buy milk')\n})\n" + TEST_ADDITION
  }),
  call('run_command', { command: 'npm test' }),
  call('edit_file', { path: 'src/store.js', old_string: 'items[id]', new_string: 'items.find((entry) => entry.id === id)' }, {
    text: 'The new test fails: `items[id]` looks up by position, but ids start at 1. I will look the item up by id instead.'
  }),
  call('run_command', { command: 'npm test' }),
  todos('completed', 'completed', 'completed'),
  {
    text: `You can now mark items as done with \`complete(id)\`.

- **src/store.js**: \`complete(id)\` finds the item by its id, sets \`done\` and returns it. An unknown id throws \`No item <id>\`.
- **test/store.test.js**: two new tests, one for each case.

\`\`\`js
import { add, complete } from './src/store.js'

const item = add('Buy milk')
complete(item.id) // { id: 1, title: 'Buy milk', done: true }
\`\`\`

My first version looked items up by position, which the tests caught. All 3 tests pass now.`
  }
]

test('first run, then a feature from request to passing tests', async () => {
  running = await launch((_request, index) => FEATURE[index] ?? { text: 'Done.' }, PROJECT)
  const { page, project, dataDir, shot } = running
  await expect(page.getByRole('heading', { name: 'Set up FlatCode' })).toBeVisible()
  await shot('01-setup')
  running.groq.rejectKey = true
  await page.getByLabel('Groq API key').fill('gsk_wrong_key_0000000000')
  await page.getByRole('button', { name: 'Check and save' }).click()
  await expect(page.getByRole('alert')).toHaveText('Groq rejected this key. Check that you copied all of it.')
  running.groq.rejectKey = false
  await setUp(running)
  await expect(page.getByRole('button', { name: 'Model' })).toContainText('gpt-oss-120b')
  await shot('02-new-chat')

  await send(page, 'Add a way to mark items as done, with tests')
  const first = page.locator('[data-tool=edit_file][data-status=awaiting]')
  await expect(first).toBeVisible()
  await expect(first).toContainText('+export function complete(id) {')
  expect(await readFile(join(project, 'src/store.js'), 'utf8')).not.toContain('complete')
  await shot('03-approve-edit')
  await first.getByRole('button', { name: 'Accept' }).click()

  // The rest of the edits run on their own, but commands still ask.
  await page.getByRole('button', { name: 'Permissions' }).click()
  await page.getByRole('option', { name: /Auto-accept edits/ }).click()
  const second = page.locator('[data-tool=edit_file][data-status=awaiting]')
  await expect(second).toBeVisible()
  await second.getByRole('button', { name: 'Accept' }).click()
  const command = page.locator('[data-tool=run_command][data-status=awaiting]')
  await expect(command).toContainText('npm test')
  await shot('04-approve-command')
  await command.getByRole('button', { name: 'Allow this exact command' }).click()

  await expect(page.getByText('All 3 tests pass now.')).toBeVisible({ timeout: 60_000 })
  await expect(page.locator('[data-tool=run_command][data-status=error]')).toHaveCount(1)
  await expect(page.locator('[data-tool=run_command][data-status=done]')).toHaveCount(1)
  expect(await readFile(join(project, 'src/store.js'), 'utf8')).toContain('items.find((entry) => entry.id === id)')
  await shot('05-finished')
  if (process.env.SCREENSHOT_DIR) {
    await page.keyboard.press('Control+k')
    await page.getByRole('combobox').fill('dark theme')
    await page.keyboard.press('Enter')
  }

  // Review the result, then undo one file.
  await page.getByRole('tab', { name: /Changes/ }).click()
  await expect(page.getByText('2 files to review')).toBeVisible()
  await expect(page.locator('.monaco-diff-editor')).toBeVisible()
  await expect(page.locator('.monaco-diff-editor .view-line').filter({ hasText: 'complete' }).first()).toBeVisible()
  await page.waitForTimeout(600)
  await shot('06-changes')
  await page.getByRole('button', { name: 'Accept changes to src/store.js' }).click()
  await expect(page.getByText('1 file to review')).toBeVisible()
  await page.getByRole('button', { name: 'Reject changes to test/store.test.js' }).click()
  await expect(page.getByText('No changes to review')).toBeVisible()
  expect(await readFile(join(project, 'test/store.test.js'), 'utf8')).toBe(PROJECT['test/store.test.js'])
  expect(await readFile(join(project, 'src/store.js'), 'utf8')).toContain('complete')

  // The key is nowhere on disk in readable form.
  for (const name of await readdir(dataDir, { recursive: true })) {
    const text = await readFile(join(dataDir, name)).catch(() => Buffer.alloc(0))
    expect(text.includes('gsk_e2e_test_key'), name).toBe(false)
  }

  // Chats, the key and settings survive a restart.
  await running.relaunch()
  await running.page.getByRole('button', { name: /Add a way to mark items as done/ }).first().click()
  await expect(running.page.getByText('All 3 tests pass now.')).toBeVisible()
  await expect(running.page.getByRole('button', { name: 'Model' })).toContainText('gpt-oss-120b')
})

test('terminal, files, palette, themes and settings', async () => {
  running = await launch(() => ({ text: 'Hello.' }), PROJECT)
  const { page, shot } = running
  await setUp(running)

  await page.getByRole('treeitem', { name: 'src' }).click()
  await page.getByRole('treeitem', { name: 'store.js' }).click()
  await expect(page.locator('.monaco-editor .view-line').first()).toContainText('const items')
  await page.waitForTimeout(400)
  await shot('07-files')

  await page.keyboard.press('Control+`')
  const terminal = page.getByTestId('terminal')
  await expect(terminal.locator('.xterm-rows')).toBeVisible()
  await terminal.click()
  await page.keyboard.type('node -p "6*7+1000"\r')
  await expect(terminal).toContainText('1042')
  await page.keyboard.type('npm test\r')
  await expect(terminal).toContainText(/pass 1/, { timeout: 30_000 })
  await shot('08-terminal')

  await page.getByLabel('Message', { exact: true }).click()
  await page.keyboard.press('Control+k')
  await page.getByRole('combobox').fill('theme')
  await page.waitForTimeout(200)
  await shot('09-palette')
  const before = await page.evaluate(() => document.documentElement.dataset.theme)
  await page.keyboard.press('Enter')
  await expect.poll(() => page.evaluate(() => document.documentElement.dataset.theme)).not.toBe(before)
  await send(page, 'hi')
  await expect(page.getByText('Hello.')).toBeVisible()
  await shot('10-other-theme')

  await page.keyboard.press('Control+,')
  await expect(page.getByText('Ends in')).toBeVisible()
  await page.waitForTimeout(200)
  await shot('11-settings')
  await page.getByRole('tab', { name: 'Agent' }).click()
  await page.getByLabel('Step limit').fill('7')
  await page.getByLabel('Step limit').blur()
  await shot('12-settings-agent')
  await page.keyboard.press('Escape')
  const settings = await page.evaluate(() => window.flatcode.invoke('settings:get', undefined))
  expect(settings).toMatchObject({ ok: true, value: { stepLimit: 7 } })
})

test('connectors can be tested, added, turned off, and stop at 10', async () => {
  const fixture = resolve('tests/fixtures/mcp-server.mjs')
  running = await launch((request) => (request.messages.some((m) => m.role === 'tool') ? { text: 'The server said hi.' } : call('mcp__fixture__echo', { text: 'hi' })), PROJECT)
  const { page, shot } = running
  await setUp(running)
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: 'Connectors' }).click()
  await shot('13-connectors-empty')
  await page.getByRole('button', { name: 'Add connector' }).click()
  await page.getByLabel('Name', { exact: true }).fill('Fixture')
  await page.getByLabel('Command', { exact: true }).fill('node')
  await page.getByLabel('Arguments').fill(`"${fixture}" stdio`)
  await page.getByRole('button', { name: 'Test connection' }).click()
  await expect(page.getByText('Connected. 2 tools available.')).toBeVisible({ timeout: 30_000 })
  await shot('14-connector-form')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByTestId('connector-count')).toHaveText('1 of 10 on')

  const add = (name: string) =>
    page.evaluate(
      (n) => window.flatcode.invoke('mcp:save', { id: null, server: { name: n, enabled: true, transport: { type: 'http', url: 'http://127.0.0.1:59999/mcp', headers: [] } } }),
      name
    )
  for (let i = 2; i <= 10; i++) expect(await add(`Server ${i}`)).toMatchObject({ ok: true })
  expect(await add('Server 11')).toMatchObject({ ok: false, error: expect.stringContaining('up to 10') })
  await expect(page.getByTestId('connector-count')).toHaveText('10 of 10 on')
  await page.getByRole('button', { name: 'Add connector' }).click()
  await expect(page.getByText('will be saved turned off')).toBeVisible()
  await page.getByRole('button', { name: 'All connectors' }).click()
  await shot('15-connectors')
  await page.getByRole('switch', { name: 'Server 10 on or off' }).click()
  await expect(page.getByTestId('connector-count')).toHaveText('9 of 10 on')
  await page.keyboard.press('Escape')

  await send(page, 'Say hi to the server')
  const card = page.locator('[data-tool=mcp__fixture__echo]')
  await expect(card).toContainText('"text": "hi"')
  await shot('16-connector-approval')
  await card.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.getByText('The server said hi.')).toBeVisible()
})

test('stop, background servers, rate limits and a bad key', async () => {
  let limited = true
  running = await launch((request, index) => {
    if (index === 0) return call('run_command', { command: `node -e "setInterval(() => console.log('listening on 4321'), 300)"`, background: true })
    if (index === 1) return { text: 'word '.repeat(2000), delay: 10 }
    if (limited) {
      limited = false
      return { headers: { 'retry-after': '4' }, error: { status: 429, body: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } } } }
    }
    return { text: `Back, using ${request.model}.` }
  }, PROJECT)
  const { page, groq, project, shot } = running
  await setUp(running)
  await page.evaluate(() => window.flatcode.invoke('settings:update', { theme: 'dark' }))
  await page.keyboard.press('Shift+Tab')
  await page.keyboard.press('Shift+Tab')
  await expect(page.getByRole('button', { name: 'Permissions' })).toContainText('Full auto')
  await send(page, 'Start the server')
  await expect(page.getByText(/word word word/)).toBeVisible()
  await page.getByTestId('stop').click()
  await expect(page.getByText('Stopped.')).toBeVisible()
  await page.getByRole('tab', { name: /Terminal/ }).click()
  await page.getByRole('tab', { name: /listening/ }).click()
  await expect(page.locator('.xterm-rows').last()).toContainText('listening on 4321')
  await page.getByRole('button', { name: 'Stop this process' }).click()
  await expect(page.getByRole('button', { name: 'Stop this process' })).toBeHidden()

  await page.getByRole('button', { name: 'Model' }).click()
  await page.getByRole('option', { name: /qwen3.8/ }).click()
  await send(page, 'Are you there?')
  await expect(page.getByText(/Groq rate limit reached.*Retrying in [1-5]s/)).toBeVisible()
  await shot('17-rate-limit')
  await expect(page.getByText('Back, using qwen/qwen3.8-27b.')).toBeVisible()

  groq.rejectKey = true
  await send(page, 'And now?')
  await expect(page.getByText('Groq rejected the API key. Check it in Settings.')).toBeVisible()
  await shot('18-bad-key')
  expect(existsSync(project)).toBe(true)
})

test('a Streamable HTTP connector works, and a refused login says so', async () => {
  const server = await startHttp('abc12345')
  try {
    running = await launch((_request, index) => (index === 0 ? call('mcp__remote__echo', { text: 'over http' }) : { text: 'All good.' }))
    const { page } = running
    await setUp(running)
    await page.keyboard.press('Control+,')
    await page.getByRole('tab', { name: 'Connectors' }).click()
    await page.getByRole('button', { name: 'Add connector' }).click()
    await page.getByLabel('Name', { exact: true }).fill('Remote')
    await page.getByRole('radio', { name: /HTTP/ }).click()
    await page.getByLabel('URL').fill(server.url)
    await page.getByRole('button', { name: 'Test connection' }).click()
    await expect(page.getByText(/refused the credentials/)).toBeVisible()
    await page.getByRole('button', { name: 'Add header' }).click()
    await page.getByLabel('Headers name').fill('Authorization')
    await page.getByLabel('Value for Authorization').fill('Bearer abc12345')
    await page.getByRole('button', { name: 'Test connection' }).click()
    await expect(page.getByText('Connected. 2 tools available.')).toBeVisible()
    await page.getByRole('button', { name: 'Save', exact: true }).click()
    await expect(page.getByTestId('connector-count')).toHaveText('1 of 10 on')
    await page.keyboard.press('Escape')

    await send(page, 'Try the remote server')
    const card = page.locator('[data-tool=mcp__remote__echo]')
    await card.getByRole('button', { name: 'Allow', exact: true }).click()
    await expect(page.getByText('All good.')).toBeVisible()
    expect(JSON.stringify(running.groq.requests.at(-1)?.messages)).toContain('echo: over http')
  } finally {
    server.close()
  }
})

test('GitHub and Roblox Studio have their own connect buttons', async () => {
  const windows = process.platform === 'win32'
  const local = join(await tempDir(), 'Local App Data')
  if (windows) {
    // The same launcher file Roblox Studio puts here, starting a stand-in server. The space is deliberate.
    const fixture = resolve('tests/fixtures/mcp-server.mjs')
    await writeFiles(local, { 'Roblox/mcp.bat': `@echo off\r\nnode "${fixture}" stdio\r\n` })
  }
  running = await launch((_request, index) => (index === 0 ? call('mcp__roblox_studio__echo', { text: 'studio' }) : { text: 'All good.' }), {}, { LOCALAPPDATA: local })
  const { page, shot } = running
  await setUp(running)
  await page.waitForTimeout(200)
  await shot('19-start-connect')

  await page.getByRole('button', { name: 'Connect GitHub' }).click()
  const link = page.getByRole('link', { name: 'Create a token on GitHub' })
  await expect(link).toHaveAttribute('href', /^https:\/\/github\.com\/settings\/personal-access-tokens\/new\?.*contents=write/)
  await expect(page.getByRole('button', { name: 'Connect', exact: true })).toBeDisabled()
  await page.getByLabel('GitHub token').fill('too short')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  await expect(page.getByRole('alert')).toHaveText('That does not look like a GitHub token.')
  await shot('20-connect-github')
  await page.getByRole('button', { name: 'All connectors' }).click()
  await page.waitForTimeout(200)
  await shot('21-connectors-services')

  await page.getByRole('dialog').getByRole('button', { name: 'Connect Roblox Studio', exact: true }).click()
  await shot('22-connect-roblox')
  await page.getByRole('button', { name: 'Connect', exact: true }).click()
  if (!windows) {
    await expect(page.getByRole('alert')).toContainText(/Roblox Studio (only runs on|was not found)/)
    return
  }
  await expect(page.getByText('Roblox Studio is connected.')).toBeVisible({ timeout: 30_000 })
  await expect(page.getByTestId('connector-count')).toHaveText('1 of 10 on')
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Connect Roblox Studio', exact: true })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await send(page, 'Say hi in Studio')
  await page.locator('[data-tool=mcp__roblox_studio__echo]').getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(page.getByText('All good.')).toBeVisible()
  expect(JSON.stringify(running.groq.requests.at(-1)?.messages)).toContain('echo: studio')
})

test('web pages are fetched live, with redirects to other sites held back', async () => {
  const hits: string[] = []
  const site = createServer((request, response) => {
    hits.push(request.url ?? '')
    if (request.url === '/old') response.writeHead(301, { location: '/docs' }).end()
    else if (request.url === '/away') response.writeHead(302, { location: `http://localhost:${port()}/internal` }).end()
    else response.setHeader('content-type', 'text/html; charset=utf-8').end('<title>Docs</title><h1>Caf\u00e9 guide</h1><p>Port 8080 is the default.</p>')
  })
  const port = (): number => (site.address() as AddressInfo).port
  await new Promise<void>((done) => site.listen(0, '127.0.0.1', done))
  try {
    running = await launch((_request, index) => {
      if (index === 0) return call('web_fetch', { url: `http://127.0.0.1:${port()}/old` })
      if (index === 1) return call('web_fetch', { url: `http://127.0.0.1:${port()}/away` })
      return { text: 'Read it.' }
    })
    const { page } = running
    await setUp(running)
    await send(page, 'Read the docs')
    const waiting = page.locator('[data-tool=web_fetch][data-status=awaiting]')
    await expect(waiting).toContainText('/old')
    expect(hits).toEqual([])
    await waiting.getByRole('button', { name: /Allow pages from/ }).click()
    await expect(page.getByText('Read it.')).toBeVisible()
    const sent = JSON.stringify(running.groq.requests.at(-1))
    expect(sent).toContain('Caf\u00e9 guide')
    expect(sent).toContain('untrusted-')
    expect(sent).toContain('redirects to another site')
    expect(hits).toEqual(['/old', '/docs', '/away'])
  } finally {
    site.close()
  }
})

test('the renderer is locked down', async () => {
  running = await launch(() => ({ text: '![x](https://example.com/leak.png) [bad](javascript:alert(1))' }))
  const { app, page } = running
  await setUp(running)
  expect(await page.evaluate(() => [typeof (window as { require?: unknown }).require, typeof (window as { process?: unknown }).process])).toEqual(['undefined', 'undefined'])
  const prefs = await app.evaluate(({ BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents as unknown as { getLastWebPreferences: () => Electron.WebPreferences }
    const { contextIsolation, nodeIntegration, sandbox, webSecurity } = contents.getLastWebPreferences()
    return { contextIsolation, nodeIntegration, sandbox, webSecurity }
  })
  expect(prefs).toEqual({ contextIsolation: true, nodeIntegration: false, sandbox: true, webSecurity: true })
  const refused = await page.evaluate(() =>
    Promise.all([
      window.flatcode.invoke('files:read', { projectPath: '/', path: 'etc/passwd' }),
      window.flatcode.invoke('chats:get', { chatId: '../secrets' }),
      window.flatcode.invoke('nope' as 'chats:list', undefined).catch((error: Error) => ({ ok: false, error: error.message }))
    ])
  )
  for (const result of refused) expect(result).toMatchObject({ ok: false })
  await send(page, 'image')
  await expect(page.getByRole('log')).toContainText('bad')
  await expect(page.locator('[role=log] img')).toHaveCount(0)
  await expect(page.locator('a[href^="javascript"]')).toHaveCount(0)
})
