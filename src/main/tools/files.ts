import { promises as fs } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import type { ToolDisplay } from '@shared/types'
import { truncateMiddle } from '../util'
import { defineTool } from './define'
import { isProtected, resolvePath, type ResolvedPath } from './paths'
import { decodeText, encodeText, type TextFile } from './text-file'
import { ToolInputError, type Permission, type PreparedCall, type Tool, type ToolContext } from './types'

const MAX_READ_BYTES = 10 * 1024 * 1024
const MAX_DIFF_CHARS = 400_000
const DEFAULT_LINES = 2000

export function readPermission(path: ResolvedPath, folder: string): Permission {
  if (path.inside) return { kind: 'none' }
  return {
    kind: 'outside',
    reason: `${path.abs} is outside the open project folder.`,
    remember: { key: `outside-read:${folder}`, label: `Allow reading ${folder} in this chat` }
  }
}

function editPermission(path: ResolvedPath): Permission {
  if (!path.inside) return { kind: 'outside', reason: `${path.abs} is outside the open project folder.` }
  if (isProtected(path.shown)) {
    return { kind: 'outside', reason: 'This changes Git internals, which can run code on their own.' }
  }
  return { kind: 'edit', reason: 'The agent wants to change this file.' }
}

async function readExisting(path: ResolvedPath): Promise<Buffer | null> {
  try {
    const stat = await fs.stat(path.abs)
    if (stat.isDirectory()) throw new ToolInputError(`${path.shown} is a folder, not a file.`)
    if (stat.size > MAX_READ_BYTES) throw new ToolInputError(`${path.shown} is larger than 10 MB. Use grep instead.`)
    return await fs.readFile(path.abs)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  }
}

const readFile = defineTool({
  name: 'read_file',
  description:
    'Read a text file. Returns numbered lines. Always read a file before editing it. Use offset and limit for long files.',
  input: z.object({
    path: z.string().describe('Path relative to the project folder'),
    offset: z.number().int().min(1).nullish().describe('First line, from 1'),
    limit: z.number().int().min(1).nullish().describe(`Number of lines, default ${DEFAULT_LINES}`)
  }),
  prepare: async (input, ctx) => {
    const path = await resolvePath(ctx.projectPath, input.path)
    return {
      title: path.shown,
      display: { type: 'text' },
      permission: readPermission(path, dirname(path.abs)),
      execute: async () => {
        const raw = await readExisting(path)
        if (!raw) throw new ToolInputError(`${path.shown} does not exist.`)
        const file = decodeText(raw)
        if (!file) throw new ToolInputError(`${path.shown} is not a UTF-8 text file.`)
        ctx.files.record(path.abs, raw)
        if (file.text === '') return { text: '(empty file)' }
        return { text: numberLines(file.text, input.offset ?? 1, input.limit ?? DEFAULT_LINES, ctx.maxOutputChars) }
      }
    }
  }
})

function numberLines(text: string, offset: number, limit: number, maxChars: number): string {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  if (offset > lines.length) throw new ToolInputError(`The file has only ${lines.length} lines.`)
  let out = ''
  let index = offset - 1
  const end = Math.min(lines.length, index + limit)
  for (; index < end; index++) {
    const next = `${index + 1}\t${(lines[index] ?? '').slice(0, 2000)}\n`
    if (out.length + next.length > maxChars && out !== '') break
    out += next
  }
  if (index < lines.length) {
    out += `[Showing lines ${offset}-${index} of ${lines.length}. Continue with offset ${index + 1}.]`
  }
  return out
}

const writeFile = defineTool({
  name: 'write_file',
  description:
    'Create a file or replace all of its contents. For changes to an existing file prefer edit_file. Missing folders are created.',
  input: z.object({ path: z.string().describe('Path relative to the project folder'), content: z.string() }),
  prepare: async (input, ctx) => {
    const path = await resolvePath(ctx.projectPath, input.path)
    return prepareChange(path, ctx, (before) => ({
      text: input.content.replace(/\r\n/g, '\n'),
      crlf: before?.crlf ?? false,
      bom: before?.bom ?? false
    }))
  }
})

const editFile = defineTool({
  name: 'edit_file',
  description:
    'Replace exact text in a file you have read. old_string must match the file exactly, including indentation, without the line numbers, and must be unique unless replace_all is true.',
  input: z.object({
    path: z.string().describe('Path relative to the project folder'),
    old_string: z.string().min(1),
    new_string: z.string(),
    replace_all: z.boolean().nullish()
  }),
  prepare: async (input, ctx) => {
    const path = await resolvePath(ctx.projectPath, input.path)
    const find = input.old_string.replace(/\r\n/g, '\n')
    const replacement = input.new_string.replace(/\r\n/g, '\n')
    if (find === replacement) throw new ToolInputError('old_string and new_string are the same.')
    return prepareChange(path, ctx, (before) => {
      if (!before) {
        throw new ToolInputError(`${path.shown} does not exist or has not been read. Read it, or create it with write_file.`)
      }
      const count = before.text.split(find).length - 1
      if (count === 0) throw new ToolInputError(notFoundHint(before.text, find, path.shown))
      if (count > 1 && !input.replace_all) {
        throw new ToolInputError(
          `old_string appears ${count} times in ${path.shown}. Include more surrounding lines, or set replace_all.`
        )
      }
      return { ...before, text: before.text.split(find).join(replacement) }
    })
  }
})

function notFoundHint(text: string, find: string, shown: string): string {
  const firstLine = find.split('\n').find((line) => line.trim() !== '')?.trim()
  const lines = text.split('\n')
  const near = firstLine ? lines.findIndex((line) => line.trim() === firstLine) : -1
  if (near === -1) return `old_string was not found in ${shown}. Read the file again and copy the text exactly.`
  const excerpt = lines.slice(near, near + find.split('\n').length + 1).join('\n')
  return `old_string was not found in ${shown}. The closest text, at line ${near + 1}, is:\n${excerpt}`
}

/** Works out the new contents and the diff now; writes only in `execute`, after approval. */
async function prepareChange(
  path: ResolvedPath,
  ctx: ToolContext,
  change: (before: TextFile | null) => TextFile
): Promise<PreparedCall> {
  const permission = editPermission(path)
  // Files outside the project are not touched, even to look, until the user has agreed to a read.
  const mayLook = path.inside || ctx.files.has(path.abs)
  const raw = mayLook ? await readExisting(path) : null
  const before = raw ? decodeText(raw) : null
  if (raw && !before) throw new ToolInputError(`${path.shown} is not a UTF-8 text file, so it cannot be edited.`)
  if (raw) requireFresh(ctx, path, raw)
  const after = change(before)
  if (before && before.text === after.text) throw new ToolInputError(`${path.shown} already has exactly this content.`)

  const display: ToolDisplay =
    (before?.text.length ?? 0) + after.text.length > MAX_DIFF_CHARS
      ? { type: 'text' }
      : { type: 'diff', path: path.shown, before: before?.text ?? '', after: after.text, isNew: !before }

  return {
    title: path.shown,
    display,
    permission,
    execute: async () => {
      // The approval may have taken a while; make sure the diff the user saw is still the truth.
      const now = await readExisting(path)
      if (now && !raw) throw new ToolInputError(`${path.shown} already exists. Read it with read_file before replacing it.`)
      if (now) requireFresh(ctx, path, now)
      if (!now && raw) throw new ToolInputError(`${path.shown} was deleted in the meantime.`)
      const text = await commit(path, ctx, after)
      rememberBaseline(ctx, path.shown, before?.text ?? null, after.text)
      return { text }
    }
  }
}

function requireFresh(ctx: ToolContext, path: ResolvedPath, raw: Buffer): void {
  const state = ctx.files.check(path.abs, raw)
  if (state === 'unread') throw new ToolInputError(`Read ${path.shown} with read_file before changing it.`)
  if (state === 'stale') throw new ToolInputError(`${path.shown} changed since you read it. Read it again first.`)
}

async function commit(path: ResolvedPath, ctx: ToolContext, file: TextFile): Promise<string> {
  const raw = encodeText(file)
  await fs.mkdir(dirname(path.abs), { recursive: true })
  await fs.writeFile(path.abs, raw)
  ctx.files.record(path.abs, raw)
  return `Saved ${path.shown} (${file.text.split('\n').length} lines).`
}

/** The first version seen in a chat is what "reject" restores. */
function rememberBaseline(ctx: ToolContext, shown: string, before: string | null, written: string): void {
  const existing = ctx.chat.baselines[shown]
  ctx.chat.baselines[shown] = { before: existing ? existing.before : before, written }
}

const listFolder = defineTool({
  name: 'list_folder',
  description: 'List the files and folders directly inside a folder.',
  input: z.object({ path: z.string().nullish().describe('Folder, default the project folder') }),
  prepare: async (input, ctx) => {
    const path = await resolvePath(ctx.projectPath, input.path ?? '.')
    return {
      title: path.shown,
      display: { type: 'text' },
      permission: readPermission(path, path.abs),
      execute: async () => {
        const entries = await fs.readdir(path.abs, { withFileTypes: true }).catch((error: NodeJS.ErrnoException) => {
          if (error.code === 'ENOENT') throw new ToolInputError(`${path.shown} does not exist.`)
          if (error.code === 'ENOTDIR') throw new ToolInputError(`${path.shown} is a file. Use read_file.`)
          throw error
        })
        const names = entries
          .sort((a, b) => Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name))
          .map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
        return { text: truncateMiddle(names.join('\n') || '(empty folder)', ctx.maxOutputChars) }
      }
    }
  }
})

export const fileTools: Tool[] = [readFile, writeFile, editFile, listFolder]
