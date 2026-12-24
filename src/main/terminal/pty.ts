import { basename } from 'node:path'
import * as nodePty from 'node-pty'
import type { ShellChoice, TerminalEvent } from '@shared/types'
import { newId } from '../util'
import { childEnv, resolveShell } from './shells'

const MAX_TERMINALS = 12

/** The user's own interactive terminals. The agent never types into these. */
export class TerminalManager {
  private readonly terminals = new Map<string, nodePty.IPty>()

  constructor(private readonly emit: (event: TerminalEvent) => void) {}

  create(cwd: string, cols: number, rows: number, choice: ShellChoice): { id: string; shell: string } {
    if (this.terminals.size >= MAX_TERMINALS) throw new Error(`Close a terminal first. The limit is ${MAX_TERMINALS}.`)
    const shell = resolveShell(choice)
    const file = shell.kind === 'bash' && process.platform !== 'win32' ? (process.env.SHELL ?? shell.path) : shell.path
    const args = shell.kind === 'bash' && process.platform === 'win32' ? ['--login', '-i'] : []
    const pty = nodePty.spawn(file, args, {
      name: 'xterm-256color',
      cols,
      rows,
      cwd,
      env: childEnv({ COLORTERM: 'truecolor', CHERE_INVOKING: '1' })
    })
    const id = newId('t')
    this.terminals.set(id, pty)
    pty.onData((data) => this.emit({ type: 'data', id, data }))
    pty.onExit(({ exitCode }) => {
      this.terminals.delete(id)
      this.emit({ type: 'exit', id, exitCode })
    })
    return { id, shell: basename(file).replace(/\.exe$/i, '') }
  }

  write(id: string, data: string): void {
    this.terminals.get(id)?.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    this.terminals.get(id)?.resize(cols, rows)
  }

  kill(id: string): void {
    this.terminals.get(id)?.kill()
    this.terminals.delete(id)
  }

  killAll(): void {
    for (const id of [...this.terminals.keys()]) this.kill(id)
  }
}
