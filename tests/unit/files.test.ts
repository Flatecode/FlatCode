import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { acceptChange, listChanges, rejectChange } from '../../src/main/changes'
import { FileTracker } from '../../src/main/tools/file-tracker'
import { fileTools } from '../../src/main/tools/files'
import { isProtected, resolvePath } from '../../src/main/tools/paths'
import { searchTools } from '../../src/main/tools/search'
import type { PreparedCall, ToolContext } from '../../src/main/tools/types'
import { DEFAULT_SETTINGS, type Chat } from '../../src/shared/types'
import { tempDir, writeFiles } from '../fixtures/harness'

let project: string
let outside: string
let ctx: ToolContext

beforeEach(async () => {
  ;[project, outside] = await Promise.all([tempDir(), tempDir()])
  ctx = {
    chat: { projectPath: project, baselines: {} } as unknown as Chat,
    projectPath: project,
    settings: DEFAULT_SETTINGS,
    signal: new AbortController().signal,
    files: new FileTracker(),
    maxOutputChars: 30_000,
    onOutput: () => undefined
  }
})
afterEach(() => Promise.all([project, outside].map((dir) => rm(dir, { recursive: true, force: true }))))

const prepare = (name: string, args: unknown): Promise<PreparedCall> => {
  const tool = [...fileTools, ...searchTools].find((candidate) => candidate.name === name)
  if (!tool) throw new Error(name)
  return tool.prepare(args, ctx)
}
const run = async (name: string, args: unknown): Promise<string> => (await (await prepare(name, args)).execute()).text
const onDisk = (name: string): Promise<string> => readFile(join(project, name), 'utf8')

describe('project boundary', () => {
  it('allows paths inside, including new ones', async () => {
    expect(await resolvePath(project, 'src/new/file.ts')).toMatchObject({ inside: true, shown: 'src/new/file.ts' })
    expect(await resolvePath(project, join(project, 'a.txt'))).toMatchObject({ inside: true, shown: 'a.txt' })
    expect(await resolvePath(project, '..hidden')).toMatchObject({ inside: true })
  })

  it.each(['../x', 'src/../../x', '/etc/passwd'])('treats %s as outside', async (path) => {
    expect((await resolvePath(project, path)).inside).toBe(false)
  })

  it('does not confuse a sibling folder that shares the prefix', async () => {
    expect((await resolvePath(project, `${project}-other/file`)).inside).toBe(false)
  })

  it('sees through links to files, folders and missing targets', async () => {
    await writeFile(join(outside, 'secret'), 's')
    const kind = process.platform === 'win32' ? 'junction' : 'dir'
    await symlink(outside, join(project, 'folder'), kind)
    expect((await resolvePath(project, 'folder/secret')).inside).toBe(false)
    expect((await resolvePath(project, 'folder/not-there-yet')).inside).toBe(false)
    if (process.platform !== 'win32') {
      await symlink(join(outside, 'later'), join(project, 'dangling'))
      expect((await resolvePath(project, 'dangling')).inside).toBe(false)
    }
  })

  it('asks for outside paths and Git internals, and not for reads inside', async () => {
    await writeFiles(project, { 'a.txt': 'a' })
    expect((await prepare('read_file', { path: 'a.txt' })).permission.kind).toBe('none')
    expect((await prepare('read_file', { path: join(outside, 'x') })).permission.kind).toBe('outside')
    expect((await prepare('list_folder', { path: '..' })).permission.kind).toBe('outside')
    expect((await prepare('glob', { pattern: '*', path: '..' })).permission.kind).toBe('outside')
    expect((await prepare('grep', { pattern: 'x', path: outside })).permission.kind).toBe('outside')
    expect((await prepare('write_file', { path: join(outside, 'x'), content: '' })).permission.kind).toBe('outside')
    expect((await prepare('write_file', { path: 'b.txt', content: 'b' })).permission.kind).toBe('edit')
    expect((await prepare('write_file', { path: '.git/hooks/pre-commit', content: 'x' })).permission.kind).toBe('outside')
    expect([isProtected('.GIT/config'), isProtected('.git./config'), isProtected('.git::$INDEX_ALLOCATION/config'), isProtected('.gitignore')]).toEqual([
      true,
      true,
      true,
      false
    ])
  })

  it('never replaces an outside file it has not read', async () => {
    await writeFile(join(outside, 'x'), 'mine')
    const call = await prepare('write_file', { path: join(outside, 'x'), content: 'theirs' })
    await expect(call.execute()).rejects.toThrow('already exists')
    expect(await readFile(join(outside, 'x'), 'utf8')).toBe('mine')
  })
})

describe('file tools', () => {
  it('insists on reading before editing or replacing', async () => {
    await writeFiles(project, { 'a.txt': 'one' })
    await expect(prepare('edit_file', { path: 'a.txt', old_string: 'one', new_string: 'two' })).rejects.toThrow('Read a.txt')
    await expect(prepare('write_file', { path: 'a.txt', content: 'two' })).rejects.toThrow('Read a.txt')
    await run('read_file', { path: 'a.txt' })
    await run('edit_file', { path: 'a.txt', old_string: 'one', new_string: 'two' })
    expect(await onDisk('a.txt')).toBe('two')
  })

  it('keeps Windows line endings and the byte-order mark', async () => {
    await writeFiles(project, { 'win.txt': '\uFEFFone\r\ntwo\r\nthree\r\n' })
    await run('read_file', { path: 'win.txt' })
    await run('edit_file', { path: 'win.txt', old_string: 'one\ntwo', new_string: '1\n2\n2.5' })
    expect(await onDisk('win.txt')).toBe('\uFEFF1\r\n2\r\n2.5\r\nthree\r\n')
  })

  it('rejects ambiguous and missing matches with a useful hint', async () => {
    await writeFiles(project, { 'a.js': 'x = 1\nif (a) {\n    go()\n}\nx = 1\n' })
    await run('read_file', { path: 'a.js' })
    await expect(prepare('edit_file', { path: 'a.js', old_string: 'x = 1', new_string: 'x = 2' })).rejects.toThrow('2 times')
    await expect(prepare('edit_file', { path: 'a.js', old_string: 'if (a) {\n  go()', new_string: '' })).rejects.toThrow('line 2')
    await run('edit_file', { path: 'a.js', old_string: 'x = 1', new_string: 'x = $&', replace_all: true })
    expect(await onDisk('a.js')).toBe('x = $&\nif (a) {\n    go()\n}\nx = $&\n')
  })

  it('pages long files and refuses binary ones', async () => {
    await writeFiles(project, { 'long.txt': Array.from({ length: 50 }, (_, i) => `row ${i + 1}`).join('\n') })
    expect(await run('read_file', { path: 'long.txt', offset: 10, limit: 2 })).toBe(
      '10\trow 10\n11\trow 11\n[Showing lines 10-11 of 50. Continue with offset 12.]'
    )
    await writeFile(join(project, 'bin'), Buffer.from([1, 0, 2]))
    await expect(run('read_file', { path: 'bin' })).rejects.toThrow('not a UTF-8 text file')
  })

  it('lists folders first', async () => {
    await writeFiles(project, { 'b/x': '', 'a.txt': '' })
    expect(await run('list_folder', {})).toBe('b/\na.txt')
  })

  it('finds files and text, honouring .gitignore', async () => {
    await mkdir(join(project, '.git'))
    await writeFiles(project, { '.gitignore': 'skip/\n', 'src/a.ts': 'const needle = 1\n', 'skip/b.ts': 'needle\n', 'c.md': 'Needle\n' })
    expect(await run('glob', { pattern: '**/*.ts' })).toBe('src/a.ts')
    expect(await run('grep', { pattern: 'needle' })).toBe('src/a.ts:1:const needle = 1')
    expect((await run('grep', { pattern: 'needle', ignore_case: true, files_only: true })).split('\n').sort()).toEqual(['c.md', 'src/a.ts'])
    expect(await run('grep', { pattern: 'absent' })).toBe('No matches.')
    await expect(run('grep', { pattern: '(' })).rejects.toThrow(/regex/)
    expect(await run('grep', { pattern: '--files' })).toBe('No matches.')
  })
})

describe('reviewing changes', () => {
  it('restores the original on reject, across several edits', async () => {
    await writeFiles(project, { 'a.txt': 'v1\n' })
    await run('read_file', { path: 'a.txt' })
    await run('write_file', { path: 'a.txt', content: 'v2\n' })
    await run('edit_file', { path: 'a.txt', old_string: 'v2', new_string: 'v3' })
    await run('write_file', { path: 'new.txt', content: 'n' })
    expect(await listChanges(ctx.chat)).toEqual([
      { path: 'a.txt', before: 'v1\n', after: 'v3\n' },
      { path: 'new.txt', before: null, after: 'n' }
    ])
    await rejectChange(ctx.chat, 'a.txt', false)
    await rejectChange(ctx.chat, 'new.txt', false)
    expect(await onDisk('a.txt')).toBe('v1\n')
    await expect(onDisk('new.txt')).rejects.toThrow()
    expect(await listChanges(ctx.chat)).toEqual([])
  })

  it('does not overwrite later edits by the user unless told to', async () => {
    await run('write_file', { path: 'a.txt', content: 'agent' })
    await writeFile(join(project, 'a.txt'), 'agent and me')
    expect(await rejectChange(ctx.chat, 'a.txt', false)).toEqual({ conflict: true })
    expect(await onDisk('a.txt')).toBe('agent and me')
    expect(await rejectChange(ctx.chat, 'a.txt', true)).toEqual({ conflict: false })
    await expect(onDisk('a.txt')).rejects.toThrow()
  })

  it('accepting clears the change and later ones start from there', async () => {
    await run('write_file', { path: 'a.txt', content: 'one' })
    acceptChange(ctx.chat, 'a.txt')
    await run('write_file', { path: 'a.txt', content: 'two' })
    expect(await listChanges(ctx.chat)).toEqual([{ path: 'a.txt', before: 'one', after: 'two' }])
  })
})
