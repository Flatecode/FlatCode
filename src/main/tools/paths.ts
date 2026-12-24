import { promises as fs } from 'node:fs'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { ToolInputError } from './types'

export interface ResolvedPath {
  /** Absolute path with symlinks resolved, except for parts that do not exist yet. */
  abs: string
  /** Path to show: project-relative with forward slashes when inside, absolute otherwise. */
  shown: string
  inside: boolean
}

export function isInside(root: string, target: string): boolean {
  const rel = relative(root, target)
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel))
}

/**
 * Resolves a model-supplied path and decides whether it is really inside the project,
 * following symlinks so a link cannot be used to escape.
 */
export async function resolvePath(projectPath: string, input: string): Promise<ResolvedPath> {
  if (input.includes('\0')) throw new ToolInputError('Paths cannot contain null characters.')
  let cleaned = input.trim() || '.'
  if (process.platform === 'win32') {
    // Git Bash style: /c/Users/me -> C:/Users/me
    cleaned = cleaned.replace(/^\/([a-zA-Z])(?=\/|$)/, (_, drive: string) => `${drive.toUpperCase()}:/`)
  }
  const lexical = resolve(projectPath, cleaned)
  // Decided before touching the disk: merely probing a UNC path on Windows can leak credentials.
  if (!isInside(projectPath, lexical)) return { abs: lexical, shown: lexical, inside: false }

  const realRoot = await fs.realpath(projectPath)
  const real = await realpathAllowingMissing(lexical)
  if (!isInside(realRoot, real)) return { abs: real, shown: real, inside: false }
  return { abs: real, shown: relative(realRoot, real).split(sep).join('/') || '.', inside: true }
}

async function realpathAllowingMissing(target: string, depth = 0): Promise<string> {
  if (depth > 100) throw new ToolInputError('The path has too many symbolic links.')
  try {
    return await fs.realpath(target)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  // A dangling symlink still decides where a write would land.
  const link = await fs.readlink(target).catch(() => null)
  if (link !== null) return realpathAllowingMissing(resolve(dirname(target), link), depth + 1)
  const parent = dirname(target)
  if (parent === target) return target
  return join(await realpathAllowingMissing(parent, depth + 1), relative(parent, target))
}

/** Git's own files can run code through hooks and config, so edits there always need a yes. */
export function isProtected(shown: string): boolean {
  return shown.split(/[\\/]/).some((part) => part.replace(/:.*$/, '').replace(/[. ]+$/, '').toLowerCase() === '.git')
}
