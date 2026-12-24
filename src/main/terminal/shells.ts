import { existsSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import type { ShellChoice } from '@shared/types'

export type ShellKind = 'bash' | 'pwsh' | 'powershell' | 'cmd'
export interface Shell {
  kind: ShellKind
  path: string
  /** Shown to the user and to the model, so it writes the right syntax. */
  label: string
}

function onPath(name: string): string | null {
  for (const dir of (process.env.PATH ?? process.env.Path ?? '').split(delimiter)) {
    if (!dir) continue
    const candidate = join(dir, name)
    if (existsSync(candidate)) return candidate
  }
  return null
}

/** Whether Windows would find this command. PATHEXT is what makes `npx` find npx.cmd. */
export function windowsCommandExists(command: string): boolean {
  const extensions = ['', ...(process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD').split(';')]
  if (/[\\/]/.test(command)) return extensions.some((extension) => existsSync(command + extension))
  return extensions.some((extension) => onPath(command + extension) !== null)
}

function windowsShells(): Shell[] {
  const env = process.env
  const root = env.SystemRoot ?? 'C:\\Windows'
  const found: Shell[] = []
  const gitExe = onPath('git.exe')
  const bashCandidates = [
    join(env.ProgramFiles ?? 'C:\\Program Files', 'Git', 'bin', 'bash.exe'),
    env.LOCALAPPDATA ? join(env.LOCALAPPDATA, 'Programs', 'Git', 'bin', 'bash.exe') : null,
    // <Git>\cmd\git.exe -> <Git>\bin\bash.exe. Never System32\bash.exe, which is WSL.
    gitExe ? join(gitExe, '..', '..', 'bin', 'bash.exe') : null
  ]
  const bash = bashCandidates.find((path) => path !== null && existsSync(path))
  if (bash) found.push({ kind: 'bash', path: bash, label: 'Git Bash' })
  const pwsh = onPath('pwsh.exe') ?? join(env.ProgramFiles ?? 'C:\\Program Files', 'PowerShell', '7', 'pwsh.exe')
  if (existsSync(pwsh)) found.push({ kind: 'pwsh', path: pwsh, label: 'PowerShell 7' })
  const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  if (existsSync(powershell)) {
    found.push({ kind: 'powershell', path: powershell, label: 'Windows PowerShell 5.1 (no && or ||; chain with ;)' })
  }
  found.push({ kind: 'cmd', path: env.ComSpec ?? join(root, 'System32', 'cmd.exe'), label: 'Command Prompt (cmd.exe)' })
  return found
}

function posixShells(): Shell[] {
  const bash = existsSync('/bin/bash') ? '/bin/bash' : '/bin/sh'
  return [{ kind: 'bash', path: bash, label: bash }]
}

export function resolveShell(choice: ShellChoice): Shell {
  const shells = process.platform === 'win32' ? windowsShells() : posixShells()
  const chosen = shells.find((shell) => shell.kind === choice) ?? shells[0]
  if (!chosen) throw new Error('No shell was found on this computer.')
  return chosen
}

export interface SpawnPlan {
  file: string
  args: string[]
  windowsVerbatimArguments: boolean
}

/** How to run one command non-interactively, with UTF-8 output and a truthful exit code. */
export function commandPlan(shell: Shell, command: string): SpawnPlan {
  switch (shell.kind) {
    case 'bash':
      return { file: shell.path, args: ['-c', command], windowsVerbatimArguments: false }
    case 'cmd':
      return {
        file: shell.path,
        args: ['/d', '/s', '/c', `"chcp 65001>nul & ${command}"`],
        windowsVerbatimArguments: true
      }
    case 'pwsh':
    case 'powershell': {
      const script = [
        '[Console]::OutputEncoding=[Text.Encoding]::UTF8',
        '$ProgressPreference="SilentlyContinue"',
        `& {\n${command}\n}`,
        'if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE } elseif (-not $?) { exit 1 }'
      ].join('\n')
      // Encoded so that no quoting layer can change the command.
      const encoded = Buffer.from(script, 'utf16le').toString('base64')
      return {
        file: shell.path,
        args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
        windowsVerbatimArguments: false
      }
    }
  }
}

/** The user's own environment, minus variables that only make sense for Electron. */
export function childEnv(extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !/^(ELECTRON_|FLATCODE_|NODE_OPTIONS$|CHROME_DESKTOP$)/i.test(key)) env[key] = value
  }
  return { ...env, ...extra }
}
