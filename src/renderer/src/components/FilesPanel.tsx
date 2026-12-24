import { ChevronRight, File, FileX2, Folder, FolderOpen, RefreshCw, X } from 'lucide-react'
import { lazy, Suspense, useCallback, useEffect, useState } from 'react'
import type { FileContents, FileEntry } from '@shared/types'
import { api, messageOf } from '../lib/api'
import { useApp } from '../lib/store'
import { useDark } from '../lib/theme'
import { cx, Empty, IconButton, Loading } from './ui'

const CodeView = lazy(() => import('./MonacoView').then((module) => ({ default: module.CodeView })))

export function FilesPanel() {
  const projectPath = useApp((state) => state.projectPath)
  const openFile = useApp((state) => state.openFile)
  if (!projectPath) return <Empty icon={Folder} title="No project open" />
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className={cx('min-h-0 overflow-y-auto py-1.5', openFile ? 'h-2/5 shrink-0 border-b border-line' : 'flex-1')} role="tree" aria-label="Project files">
        <Tree key={projectPath} projectPath={projectPath} path="" depth={0} />
      </div>
      {openFile && <Viewer key={openFile} projectPath={projectPath} path={openFile} />}
    </div>
  )
}

function Tree({ projectPath, path, depth }: { projectPath: string; path: string; depth: number }) {
  const version = useApp((state) => state.filesVersion)
  const [entries, setEntries] = useState<FileEntry[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let current = true
    api('files:list', { projectPath, path }).then(
      (list) => {
        if (!current) return
        setEntries(list)
        setError(null)
      },
      (reason: unknown) => current && setError(messageOf(reason))
    )
    return () => {
      current = false
    }
  }, [projectPath, path, version])

  const indent = { paddingLeft: 10 + depth * 14 }
  if (error) return <p className="px-3 py-1 text-bad" style={indent}>{error}</p>
  if (!entries) return <p className="py-1 text-ink-3" style={indent}>Loading</p>
  if (entries.length === 0) return <p className="py-1 text-ink-3" style={indent}>{depth === 0 ? 'This folder is empty.' : 'Empty'}</p>
  return entries.map((entry) => <Node key={entry.path} projectPath={projectPath} entry={entry} depth={depth} />)
}

function Node({ projectPath, entry, depth }: { projectPath: string; entry: FileEntry; depth: number }) {
  const [open, setOpen] = useState(false)
  const selected = useApp((state) => state.openFile === entry.path)
  const Icon = entry.dir ? (open ? FolderOpen : Folder) : File
  return (
    <>
      <button
        type="button"
        role="treeitem"
        aria-expanded={entry.dir ? open : undefined}
        aria-selected={selected}
        onClick={() => (entry.dir ? setOpen(!open) : useApp.setState({ openFile: selected ? null : entry.path }))}
        className={cx('flex h-[25px] w-full items-center gap-1.5 pr-3 text-left -outline-offset-2 hover:bg-hover', selected && 'bg-accent-soft hover:bg-accent-soft')}
        style={{ paddingLeft: 10 + depth * 14 }}
      >
        <ChevronRight size={12} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-90', !entry.dir && 'opacity-0')} aria-hidden />
        <Icon size={14} strokeWidth={1.6} className="shrink-0 text-ink-3" aria-hidden />
        <span className="truncate">{entry.name}</span>
      </button>
      {entry.dir && open && <Tree projectPath={projectPath} path={entry.path} depth={depth + 1} />}
    </>
  )
}

function Viewer({ projectPath, path }: { projectPath: string; path: string }) {
  const version = useApp((state) => state.filesVersion)
  const dark = useDark()
  const [contents, setContents] = useState<FileContents | null>(null)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(() => {
    api('files:read', { projectPath, path }).then(
      (result) => {
        setContents(result)
        setError(null)
      },
      (reason: unknown) => setError(messageOf(reason))
    )
  }, [projectPath, path])
  useEffect(load, [load, version])
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center gap-1 border-b border-line pr-1 pl-3">
        <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink-2">{path}</span>
        <IconButton icon={RefreshCw} size={13} label="Reload file" onClick={load} />
        <IconButton icon={X} size={14} label="Close file" onClick={() => useApp.setState({ openFile: null })} />
      </div>
      <div className="min-h-0 flex-1">
        {error ? (
          <Empty icon={FileX2} title="This file could not be opened">{error}</Empty>
        ) : !contents ? (
          <Loading label="Opening file" />
        ) : contents.kind === 'unsupported' ? (
          <Empty icon={FileX2} title="No preview">{contents.reason}</Empty>
        ) : (
          <Suspense fallback={<Loading label="Loading editor" />}>
            <CodeView path={path} text={contents.text} dark={dark} />
          </Suspense>
        )}
      </div>
    </div>
  )
}
