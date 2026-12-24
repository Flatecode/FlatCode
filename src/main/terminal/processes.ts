import { spawn, type ChildProcess } from 'node:child_process'
import { join } from 'node:path'
import type { ProcessEvent, ProcessInfo } from '@shared/types'
import { AbortError, newId } from '../util'
import { childEnv, commandPlan, type Shell } from './shells'

const BUFFER_CHARS = 400_000
const KEEP_FINISHED = 20

interface Entry {
  info: ProcessInfo
  child: ChildProcess
  output: string
  /** Characters dropped from the front of `output`, so read positions stay valid. */
  dropped: number
  readTo: number
  exited: Promise<void>
}

export interface RunOptions {
  command: string
  cwd: string
  shell: Shell
}
export interface RunResult {
  exitCode: number | null
  output: string
  timedOut: boolean
}

/** Runs the agent's commands: short ones to completion, dev servers in the background. */
export class ProcessManager {
  private readonly entries = new Map<string, Entry>()

  constructor(private readonly emit: (event: ProcessEvent) => void) {}

  async run(
    options: RunOptions,
    timeoutMs: number,
    signal: AbortSignal,
    onOutput: (text: string) => void
  ): Promise<RunResult> {
    if (signal.aborted) throw new AbortError()
    const entry = this.spawn(options, onOutput)
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      void killTree(entry.child)
    }, timeoutMs)
    const onAbort = (): void => void killTree(entry.child)
    signal.addEventListener('abort', onAbort, { once: true })
    try {
      await entry.exited
    } finally {
      clearTimeout(timer)
      signal.removeEventListener('abort', onAbort)
    }
    if (signal.aborted) throw new AbortError()
    return { exitCode: entry.info.exitCode, output: entry.output, timedOut }
  }

  /** Starts a long-running process and returns whatever it printed in the first moments. */
  async startBackground(options: RunOptions, settleMs: number, signal: AbortSignal): Promise<ProcessInfo> {
    const id = newId('p')
    const entry = this.spawn(options, (data) => this.emit({ type: 'data', id, data }), id)
    this.entries.set(id, entry)
    void entry.exited.then(() => {
      this.prune()
      this.emitList()
    })
    this.emitList()
    await this.settle(entry, settleMs, signal)
    return entry.info
  }

  /** Output since the last read. Waits up to `waitMs` for the process to end. */
  async readNew(id: string, waitMs: number, signal: AbortSignal): Promise<{ info: ProcessInfo; output: string } | null> {
    const entry = this.entries.get(id)
    if (!entry) return null
    if (waitMs > 0) await this.settle(entry, waitMs, signal)
    const output = entry.output.slice(Math.max(0, entry.readTo - entry.dropped))
    entry.readTo = entry.dropped + entry.output.length
    return { info: entry.info, output }
  }

  output(id: string): string {
    return this.entries.get(id)?.output ?? ''
  }

  list(): ProcessInfo[] {
    return [...this.entries.values()].map((entry) => ({ ...entry.info }))
  }

  async stop(id: string): Promise<boolean> {
    const entry = this.entries.get(id)
    if (!entry) return false
    if (entry.info.running) {
      await killTree(entry.child)
      await Promise.race([entry.exited, new Promise((resolve) => setTimeout(resolve, 5000))])
    }
    return true
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.entries.keys()].map((id) => this.stop(id)))
  }

  private async settle(entry: Entry, ms: number, signal: AbortSignal): Promise<void> {
    if (!entry.info.running) return
    await new Promise<void>((resolve, reject) => {
      const onAbort = (): void => finish(() => reject(new AbortError()))
      const timer = setTimeout(() => finish(resolve), ms)
      const finish = (done: () => void): void => {
        clearTimeout(timer)
        signal.removeEventListener('abort', onAbort)
        done()
      }
      signal.addEventListener('abort', onAbort, { once: true })
      void entry.exited.then(() => finish(resolve))
    })
  }

  private spawn(options: RunOptions, onOutput: (text: string) => void, id = newId('p')): Entry {
    const plan = commandPlan(options.shell, options.command)
    const child = spawn(plan.file, plan.args, {
      cwd: options.cwd,
      env: childEnv({ TERM: 'dumb', NO_COLOR: '1', PAGER: 'cat', GIT_PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' }),
      // No stdin: a command that prompts fails at once instead of hanging until the timeout.
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: plan.windowsVerbatimArguments,
      detached: process.platform !== 'win32'
    })
    const info: ProcessInfo = { id, command: options.command, running: true, exitCode: null, startedAt: Date.now() }
    const entry: Entry = { info, child, output: '', dropped: 0, readTo: 0, exited: Promise.resolve() }

    const append = (text: string): void => {
      if (!text) return
      entry.output += text
      if (entry.output.length > BUFFER_CHARS) {
        const excess = entry.output.length - BUFFER_CHARS
        entry.output = entry.output.slice(excess)
        entry.dropped += excess
      }
      onOutput(text)
    }
    for (const stream of [child.stdout, child.stderr]) {
      const decoder = new TextDecoder()
      stream?.on('data', (data: Buffer) => append(decoder.decode(data, { stream: true })))
    }

    entry.exited = new Promise<void>((resolve) => {
      let settled = false
      const finish = (code: number | null): void => {
        if (settled) return
        settled = true
        info.running = false
        info.exitCode = code
        resolve()
      }
      child.on('error', (error) => {
        append(`Could not start the shell: ${error.message}\n`)
        finish(-1)
      })
      child.on('close', (code) => finish(code))
      // A grandchild that keeps the pipes open must not hold up a command that has exited.
      child.on('exit', (code) => setTimeout(() => finish(code), 500))
    })
    return entry
  }

  private prune(): void {
    const finished = [...this.entries.values()].filter((entry) => !entry.info.running)
    for (const entry of finished.slice(0, Math.max(0, finished.length - KEEP_FINISHED))) {
      this.entries.delete(entry.info.id)
    }
  }

  private emitList(): void {
    this.emit({ type: 'list', processes: this.list() })
  }
}

/** Ends a process and everything it started. */
export async function killTree(child: ChildProcess): Promise<void> {
  const pid = child.pid
  if (!pid || child.exitCode !== null) return
  if (process.platform === 'win32') {
    const taskkill = join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe')
    await new Promise<void>((resolve) => {
      const killer = spawn(taskkill, ['/pid', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => {
        child.kill()
        resolve()
      })
      killer.on('close', () => resolve())
    })
    return
  }
  const signalGroup = (name: NodeJS.Signals): void => {
    try {
      process.kill(-pid, name)
    } catch {
      // Already gone.
    }
  }
  signalGroup('SIGTERM')
  setTimeout(() => signalGroup('SIGKILL'), 2000).unref()
}
