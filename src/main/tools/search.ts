import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { z } from 'zod'
import { AbortError, truncateMiddle } from '../util'
import { defineTool } from './define'
import { readPermission } from './files'
import { resolvePath } from './paths'
import { ToolInputError, type Tool, type ToolContext } from './types'

const require = createRequire(import.meta.url)

let cachedPath: string | null = null
function ripgrepPath(): string {
  if (!cachedPath) {
    const binary = process.platform === 'win32' ? 'rg.exe' : 'rg'
    const resolved = require.resolve(`@vscode/ripgrep-${process.platform}-${process.arch}/bin/${binary}`)
    // Executables cannot run from inside the asar archive, so the build unpacks them next to it.
    cachedPath = resolved.replace(/app\.asar(?=[\\/])/, 'app.asar.unpacked')
  }
  return cachedPath
}

const MAX_BYTES = 2_000_000

function ripgrep(args: string[], cwd: string, signal: AbortSignal): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new AbortError())
    const child = spawn(ripgrepPath(), args, { cwd, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] })
    const out: Buffer[] = []
    let size = 0
    let err = ''
    const kill = (): void => void child.kill()
    const timer = setTimeout(kill, 30_000)
    signal.addEventListener('abort', kill, { once: true })
    child.stdout.on('data', (data: Buffer) => {
      out.push(data)
      size += data.length
      if (size > MAX_BYTES) child.kill()
    })
    child.stderr.on('data', (data: Buffer) => (err += data.toString('utf8').slice(0, 2000)))
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', kill)
      if (signal.aborted) return reject(new AbortError())
      resolve({ code: code ?? 0, out: Buffer.concat(out).toString('utf8'), err })
    })
  })
}

// Hidden files matter (.github, .env.example), but .git never does.
const COMMON = ['--no-config', '--hidden', '--glob=!**/.git/**', '--color=never']

async function searchRoot(ctx: ToolContext, input: string | null | undefined) {
  const path = await resolvePath(ctx.projectPath, input ?? '.')
  return { path, permission: readPermission(path, path.abs) }
}

const glob = defineTool({
  name: 'glob',
  description: 'Find files by name pattern, such as **/*.ts or src/**/test_*.py. Respects .gitignore.',
  input: z.object({ pattern: z.string().min(1), path: z.string().nullish().describe('Folder to search') }),
  prepare: async (input, ctx) => {
    const { path, permission } = await searchRoot(ctx, input.path)
    return {
      title: input.pattern,
      display: { type: 'text' },
      permission,
      execute: async () => {
        const result = await ripgrep(
          [...COMMON, '--files', '--sortr=modified', `--glob=${input.pattern}`, '--', '.'],
          path.abs,
          ctx.signal
        )
        if (result.code === 2 && !result.out) throw new ToolInputError(result.err.trim())
        const files = result.out.split(/\r?\n/).filter(Boolean).map(tidy)
        if (files.length === 0) return { text: 'No files match.' }
        const shown = files.slice(0, 300)
        const more = files.length > shown.length ? `\n[${files.length - shown.length} more not shown]` : ''
        return { text: truncateMiddle(shown.join('\n') + more, ctx.maxOutputChars) }
      }
    }
  }
})

const grep = defineTool({
  name: 'grep',
  description: 'Search file contents with a regular expression (ripgrep syntax). Respects .gitignore.',
  input: z.object({
    pattern: z.string().min(1),
    path: z.string().nullish().describe('File or folder to search'),
    glob: z.string().nullish().describe('Only files matching this, such as *.ts'),
    ignore_case: z.boolean().nullish(),
    context: z.number().int().min(0).max(20).nullish().describe('Lines of context around each match'),
    files_only: z.boolean().nullish().describe('List matching files instead of lines')
  }),
  prepare: async (input, ctx) => {
    const { path, permission } = await searchRoot(ctx, input.path)
    return {
      title: input.pattern,
      display: { type: 'text' },
      permission,
      execute: async () => {
        const args = [...COMMON, '--max-columns=400', '--max-columns-preview', '--max-count=200']
        if (input.files_only) args.push('--files-with-matches')
        else args.push('--line-number', '--with-filename', '--no-heading')
        if (input.ignore_case) args.push('--ignore-case')
        if (input.context) args.push(`--context=${input.context}`)
        if (input.glob) args.push(`--glob=${input.glob}`)
        const target = path.inside ? path.shown : path.abs
        const result = await ripgrep([...args, `--regexp=${input.pattern}`, '--', target], ctx.projectPath, ctx.signal)
        if (result.code === 2 && !result.out) throw new ToolInputError(result.err.trim())
        const lines = result.out.split(/\r?\n/).filter(Boolean).map(tidy)
        if (lines.length === 0) return { text: 'No matches.' }
        return { text: truncateMiddle(lines.join('\n'), ctx.maxOutputChars) }
      }
    }
  }
})

function tidy(line: string): string {
  const stripped = line.replace(/^\.[\\/]/, '')
  if (process.platform !== 'win32') return stripped
  // Forward slashes in the path part only, never in the matched text.
  const end = /[:-]\d+[:-]/.exec(stripped)?.index ?? stripped.length
  return stripped.slice(0, end).replace(/\\/g, '/') + stripped.slice(end)
}

export const searchTools: Tool[] = [glob, grep]
