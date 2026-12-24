import { structuredPatch } from 'diff'
import { useMemo } from 'react'
import { cx } from './ui'

interface Row {
  type: 'add' | 'del' | 'same' | 'gap'
  oldLine?: number
  newLine?: number
  text: string
}

function toRows(before: string, after: string): Row[] {
  const { hunks } = structuredPatch('', '', before, after, '', '', { context: 3 })
  return hunks.flatMap((hunk, index) => {
    let oldLine = hunk.oldStart
    let newLine = hunk.newStart
    const rows: Row[] = index > 0 ? [{ type: 'gap', text: '' }] : []
    for (const line of hunk.lines) {
      const text = line.slice(1)
      if (line.startsWith('+')) rows.push({ type: 'add', newLine: newLine++, text })
      else if (line.startsWith('-')) rows.push({ type: 'del', oldLine: oldLine++, text })
      else if (line.startsWith(' ')) rows.push({ type: 'same', oldLine: oldLine++, newLine: newLine++, text })
    }
    return rows
  })
}

export function countChanges(before: string, after: string): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of structuredPatch('', '', before, after, '', '', { context: 0 }).hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith('+')) added++
      if (line.startsWith('-')) removed++
    }
  }
  return { added, removed }
}

export function ChangeCount({ before, after }: { before: string; after: string }) {
  const { added, removed } = useMemo(() => countChanges(before, after), [before, after])
  return (
    <span className="tabular flex shrink-0 gap-1.5 font-mono text-xs">
      {added > 0 && <span className="text-good">+{added}</span>}
      {removed > 0 && <span className="text-bad">-{removed}</span>}
    </span>
  )
}

/** Compact unified diff for tool cards. The side panel has the full Monaco view. */
export function InlineDiff({ before, after }: { before: string; after: string }) {
  const rows = useMemo(() => toRows(before, after), [before, after])
  if (rows.length === 0) return <p className="px-3 py-2 text-ink-3">The new file is empty.</p>
  return (
    <div className="code selectable max-h-80 overflow-auto py-1">
      <div className="w-max min-w-full">
        {rows.map((row, index) =>
          row.type === 'gap' ? (
            <div key={index} className="my-1 border-t border-dashed border-line-strong" />
          ) : (
            <div key={index} className={cx('flex whitespace-pre', row.type === 'add' && 'bg-good-soft', row.type === 'del' && 'bg-bad-soft')}>
              <span className="tabular w-11 shrink-0 pr-2 text-right text-ink-3 select-none">{row.newLine ?? row.oldLine}</span>
              <span className={cx('w-4 shrink-0 select-none', row.type === 'add' && 'text-good', row.type === 'del' && 'text-bad')}>
                {row.type === 'add' ? '+' : row.type === 'del' ? '-' : ' '}
              </span>
              <span className="pr-4">{row.text || ' '}</span>
            </div>
          )
        )}
      </div>
    </div>
  )
}
