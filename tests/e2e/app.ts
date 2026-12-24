import { mkdir, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { _electron, type ElectronApplication, type Page } from '@playwright/test'
import { tempDir, writeFiles } from '../fixtures/harness'
import { MockGroq, type MockScript } from '../fixtures/mock-groq'

export interface RunningApp {
  app: ElectronApplication
  page: Page
  groq: MockGroq
  project: string
  dataDir: string
  /** Saves a screenshot when SCREENSHOT_DIR is set. */
  shot: (name: string) => Promise<void>
  relaunch: () => Promise<void>
  close: () => Promise<void>
}

/** Starts the built app, or the packaged one when FLATCODE_EXE points at it. */
export async function launch(script: MockScript, files: Record<string, string> = {}, extraEnv: Record<string, string> = {}): Promise<RunningApp> {
  const root = await tempDir()
  const project = join(root, 'todo-api')
  const dataDir = join(root, 'data')
  await mkdir(project, { recursive: true })
  await writeFiles(project, files)
  const groq = new MockGroq(script)
  const baseUrl = await groq.start()
  const executablePath = process.env.FLATCODE_EXE

  const open = async (): Promise<{ app: ElectronApplication; page: Page }> => {
    const args = [`--user-data-dir=${dataDir}`]
    // Containers run as root, where Chromium's sandbox cannot start.
    if (process.getuid?.() === 0) args.push('--no-sandbox')
    if (process.platform === 'linux') args.push('--password-store=basic', '--disable-gpu')
    const { NODE_OPTIONS: _drop, ...env } = process.env
    const app = await _electron.launch({
      ...(executablePath ? { executablePath } : {}),
      args: executablePath ? args : [resolve('.'), ...args],
      env: { ...env, ...extraEnv, FLATCODE_GROQ_BASE_URL: baseUrl } as Record<string, string>
    })
    const page = await app.firstWindow()
    page.on('pageerror', (error) => console.error('page error:', error))
    page.on('console', (message) => {
      if (message.type() === 'error') console.error('page console:', message.text())
    })
    return { app, page }
  }

  const running: RunningApp = {
    ...(await open()),
    groq,
    project,
    dataDir,
    shot: async (name) => {
      const dir = process.env.SCREENSHOT_DIR
      if (dir) await running.page.screenshot({ path: join(dir, `${name}.png`) })
    },
    relaunch: async () => {
      await running.app.close()
      Object.assign(running, await open())
    },
    close: async () => {
      await running.app.close()
      await groq.stop()
      await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => undefined)
    }
  }
  return running
}

/** Answers the system folder dialog, which tests cannot click. */
export async function stubFolderDialog(app: ElectronApplication, path: string): Promise<void> {
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = () => Promise.resolve({ canceled: false, filePaths: [folder] })
  }, path)
}

export async function setUp({ app, page, project }: RunningApp): Promise<void> {
  await stubFolderDialog(app, project)
  await page.getByLabel('Groq API key').fill('gsk_e2e_test_key_000000000000')
  await page.getByRole('button', { name: 'Check and save' }).click()
  await page.getByText('Your key works and is saved.').waitFor()
  await page.getByRole('button', { name: 'Open folder' }).click()
  await page.getByRole('heading', { name: /What should we build/ }).waitFor()
}

export async function send(page: Page, text: string): Promise<void> {
  await page.getByLabel('Message', { exact: true }).fill(text)
  await page.keyboard.press('Enter')
}
