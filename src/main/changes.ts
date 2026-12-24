import { promises as fs } from 'node:fs'
import { resolve } from 'node:path'
import type { Chat, FileChange } from '@shared/types'
import { decodeText, encodeText } from './tools/text-file'

async function currentText(path: string): Promise<string | null> {
  const raw = await fs.readFile(path).catch(() => null)
  return raw ? (decodeText(raw)?.text ?? null) : null
}

/** Files the agent changed in this chat that the user has neither accepted nor rejected. */
export async function listChanges(chat: Chat): Promise<FileChange[]> {
  const changes = await Promise.all(
    Object.entries(chat.baselines).map(async ([path, { before }]) => ({
      path,
      before,
      after: await currentText(resolve(chat.projectPath, path))
    }))
  )
  return changes.filter((change) => change.before !== change.after).sort((a, b) => a.path.localeCompare(b.path))
}

export function acceptChange(chat: Chat, path: string): void {
  delete chat.baselines[path]
}

/**
 * Puts the file back to how it was before the agent touched it. Reports a conflict instead of
 * throwing away edits the user made afterwards, unless `force` is set.
 */
export async function rejectChange(chat: Chat, path: string, force: boolean): Promise<{ conflict: boolean }> {
  const baseline = Object.hasOwn(chat.baselines, path) ? chat.baselines[path] : undefined
  if (!baseline) return { conflict: false }
  const target = resolve(chat.projectPath, path)
  const raw = await fs.readFile(target).catch(() => null)
  const now = raw ? decodeText(raw) : null
  if (!force && (now?.text ?? null) !== baseline.written) return { conflict: true }
  if (baseline.before === null) await fs.rm(target, { force: true })
  else {
    const crlf = now?.crlf ?? false
    await fs.writeFile(target, encodeText({ text: baseline.before, crlf, bom: now?.bom ?? false }))
  }
  delete chat.baselines[path]
  return { conflict: false }
}
