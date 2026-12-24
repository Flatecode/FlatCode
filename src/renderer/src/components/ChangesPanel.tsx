import { Check, Columns2, GitCompare, Undo2, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { FileChange } from '@shared/types'
import { api, messageOf } from '../lib/api'
import { attempt, toast, useApp } from '../lib/store'
import { useDark } from '../lib/theme'
import { ChangeCount } from './InlineDiff'
import { Button, Confirm, cx, Empty, IconButton, Loading } from './ui'

const DiffEditorView = lazy(() => import('./MonacoView').then((module) => ({ default: module.DiffEditorView })))

export function ChangesPanel() {
  const chatId = useApp((state) => state.chat?.id ?? null)
  const count = useApp((state) => state.changeCount)
  const version = useApp((state) => state.filesVersion)
  const openDiff = useApp((state) => state.openDiff)
  const dark = useDark()
  const [changes, setChanges] = useState<FileChange[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [sideBySide, setSideBySide] = useState(false)

  const load = useCallback(() => {
    if (!chatId) return
    api('changes:list', { chatId }).then(
      (list) => {
        setChanges(list)
        setError(null)
      },
      (reason: unknown) => setError(messageOf(reason))
    )
  }, [chatId])
  useEffect(load, [load, count, version])

  if (!chatId) return <Empty icon={GitCompare} title="No changes yet">Files the agent changes in this chat show up here for review.</Empty>
  if (error) return <Empty icon={GitCompare} title="Changes could not be loaded" action={<Button onClick={load}>Try again</Button>}>{error}</Empty>
  if (!changes) return <Loading label="Loading changes" />
  if (changes.length === 0 && !openDiff) {
    return <Empty icon={GitCompare} title="No changes to review">Files the agent changes in this chat show up here.</Empty>
  }

  const accept = (path: string): Promise<void> => api('changes:accept', { chatId, path })
  const reject = async (path: string, force = false): Promise<void> => {
    const result = await attempt(() => api('changes:reject', { chatId, path, force }))
    if (result?.conflict) setConflict(path)
    else if (result) toast(`Restored ${path}`)
  }
  const current = changes.find((change) => change.path === selected) ?? changes[0]
  const shown = openDiff ?? (current ? { path: current.path, before: current.before ?? '', after: current.after ?? '' } : null)

  return (
    <div className="flex h-full min-h-0 flex-col">
      {changes.length > 0 && (
        <div className="shrink-0 border-b border-line">
          <div className="flex h-9 items-center gap-1.5 pr-2 pl-3">
            <span className="flex-1 text-ink-2">
              {changes.length} {changes.length === 1 ? 'file' : 'files'} to review
            </span>
            <Button
              className="h-6"
              onClick={() =>
                void attempt(async () => {
                  for (const change of changes) await accept(change.path)
                })
              }
            >
              Accept all
            </Button>
          </div>
          <ul className="max-h-44 overflow-y-auto pb-1">
            {changes.map((change) => {
              const active = !openDiff && change.path === current?.path
              return (
                <li key={change.path} className={cx('flex h-8 items-center gap-1 pr-2', active ? 'bg-accent-soft' : 'hover:bg-hover')}>
                  <button
                    type="button"
                    className="flex h-full min-w-0 flex-1 items-center gap-2 pl-3 text-left -outline-offset-2"
                    onClick={() => {
                      setSelected(change.path)
                      useApp.setState({ openDiff: null })
                    }}
                  >
                    <span className="truncate font-mono text-xs" title={change.path}>{change.path}</span>
                    {change.before === null && <span className="shrink-0 text-xs text-good">new</span>}
                    {change.after === null && <span className="shrink-0 text-xs text-bad">deleted</span>}
                    <ChangeCount before={change.before ?? ''} after={change.after ?? ''} />
                  </button>
                  <IconButton icon={Undo2} size={14} label={`Reject changes to ${change.path}`} onClick={() => void reject(change.path)} />
                  <IconButton icon={Check} size={14} label={`Accept changes to ${change.path}`} onClick={() => void attempt(() => accept(change.path))} />
                </li>
              )
            })}
          </ul>
        </div>
      )}
      {shown && (
        <>
          <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line pr-1 pl-3">
            <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2">
              {shown.path}
              {openDiff && <span className="font-sans text-ink-3"> from one edit</span>}
            </span>
            <IconButton icon={Columns2} size={14} label="Side by side" active={sideBySide} onClick={() => setSideBySide(!sideBySide)} />
            {openDiff && <IconButton icon={X} size={14} label="Close this diff" onClick={() => useApp.setState({ openDiff: null })} />}
          </div>
          <div className="min-h-0 flex-1">
            <Suspense fallback={<Loading label="Loading editor" />}>
              <DiffEditorView {...shown} sideBySide={sideBySide} dark={dark} />
            </Suspense>
          </div>
        </>
      )}
      {conflict && (
        <Confirm
          title="This file changed after the agent edited it"
          body={`Rejecting puts ${conflict} back to how it was before this chat. Changes made since then, including your own, will be lost.`}
          action="Restore original"
          onClose={() => setConflict(null)}
          onConfirm={() => void reject(conflict, true)}
        />
      )}
    </div>
  )
}
