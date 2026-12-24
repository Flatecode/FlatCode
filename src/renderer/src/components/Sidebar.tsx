import { ChevronsUpDown, FolderOpen, FolderX, MessageSquare, MoreHorizontal, Pencil, Plus, Settings, Trash2 } from 'lucide-react'
import { useMemo, useState } from 'react'
import type { ChatSummary } from '@shared/types'
import { MOD, timeAgo } from '../lib/format'
import { deleteChat, newChat, openChat, openSettings, pickProject, removeProject, renameChat, selectProject, useApp } from '../lib/store'
import { Button, Confirm, cx, Menu, Spinner } from './ui'

export function Sidebar() {
  const projects = useApp((state) => state.projects)
  const projectPath = useApp((state) => state.projectPath)
  const allChats = useApp((state) => state.chats)
  const project = projects.find((entry) => entry.path === projectPath)
  const chats = useMemo(() => allChats.filter((chat) => chat.projectPath === projectPath), [allChats, projectPath])

  return (
    <nav aria-label="Projects and chats" className="flex h-full min-h-0 flex-col bg-canvas">
      <div className="px-2 pt-1 pb-2">
        <Menu
          label="Switch project"
          width={320}
          value={projectPath ?? undefined}
          options={[
            ...projects.map((entry) => ({
              value: entry.path,
              label: entry.name,
              description: entry.exists ? entry.path : 'Folder not found',
              icon: entry.exists ? FolderOpen : FolderX
            })),
            { value: ':open', label: 'Open folder', icon: Plus },
            ...(project ? [{ value: ':remove', label: `Remove ${project.name} from this list`, icon: Trash2 }] : [])
          ]}
          onSelect={(value) => {
            if (value === ':open') void pickProject()
            else if (value === ':remove' && projectPath) void removeProject(projectPath)
            else if (value !== projectPath) void selectProject(value)
          }}
          triggerClass="flex h-9 w-full items-center gap-2 rounded-md px-2 text-left hover:bg-hover"
          trigger={() => (
            <>
              <FolderOpen size={15} strokeWidth={1.75} className="shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate font-medium">{project?.name ?? 'No project open'}</span>
              <ChevronsUpDown size={13} className="shrink-0 text-ink-3" aria-hidden />
            </>
          )}
        />
        <Button icon={Plus} className="mt-1.5 h-8 w-full" onClick={newChat} disabled={!project} title={`New chat (${MOD}+N)`}>
          New chat
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
        {chats.length === 0 ? (
          <p className="px-2 py-1.5 text-ink-3">{project ? 'Your chats in this project will be listed here.' : 'Open a folder to start.'}</p>
        ) : (
          <ul className="flex flex-col gap-px">
            {chats.map((chat) => (
              <ChatRow key={chat.id} chat={chat} />
            ))}
          </ul>
        )}
      </div>
      <div className="border-t border-line p-2">
        <button type="button" onClick={() => openSettings('groq')} className="flex h-8 w-full items-center gap-2 rounded-md px-2 text-ink-2 hover:bg-hover hover:text-ink">
          <Settings size={15} strokeWidth={1.75} aria-hidden /> Settings
        </button>
      </div>
    </nav>
  )
}

function ChatRow({ chat }: { chat: ChatSummary }) {
  const active = useApp((state) => state.chat?.id === chat.id)
  const phase = useApp((state) => state.runs[chat.id]?.phase ?? 'idle')
  const [editing, setEditing] = useState(false)
  const [confirming, setConfirming] = useState(false)

  if (editing) {
    return (
      <li>
        <input
          autoFocus
          defaultValue={chat.title}
          aria-label="Chat name"
          className="selectable h-8 w-full rounded-md border border-accent bg-surface px-2"
          onFocus={(event) => event.target.select()}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
            if (event.key === 'Escape') {
              event.currentTarget.value = chat.title
              event.currentTarget.blur()
            }
          }}
          onBlur={(event) => {
            setEditing(false)
            if (event.target.value !== chat.title) void renameChat(chat.id, event.target.value)
          }}
        />
      </li>
    )
  }
  return (
    <li className={cx('group relative flex h-8 items-center rounded-md', active ? 'bg-hover' : 'hover:bg-hover')}>
      <button type="button" aria-current={active} onClick={() => void openChat(chat.id)} onDoubleClick={() => setEditing(true)} className="flex h-full min-w-0 flex-1 items-center gap-2 rounded-md pr-9 pl-2 text-left -outline-offset-2">
        {phase === 'idle' ? (
          <MessageSquare size={13} strokeWidth={1.75} className="shrink-0 text-ink-3" aria-hidden />
        ) : phase === 'waiting' ? (
          <span className="mx-[3px] size-[7px] shrink-0 rounded-full bg-warn" title="Needs approval" />
        ) : (
          <Spinner size={12} />
        )}
        <span className={cx('truncate', active ? 'text-ink' : 'text-ink-2')}>{chat.title}</span>
      </button>
      <span className="tabular pointer-events-none absolute right-2 text-xs text-ink-3 group-focus-within:opacity-0 group-hover:opacity-0">{timeAgo(chat.updatedAt)}</span>
      <span className="absolute right-0.5 opacity-0 group-focus-within:opacity-100 group-hover:opacity-100">
        <Menu
          label={`Options for ${chat.title}`}
          align="right"
          width={160}
          options={[
            { value: 'rename', label: 'Rename', icon: Pencil },
            { value: 'delete', label: 'Delete', icon: Trash2, tone: 'bad' }
          ]}
          onSelect={(value) => (value === 'rename' ? setEditing(true) : setConfirming(true))}
          triggerClass="flex size-7 items-center justify-center rounded-md text-ink-3 hover:text-ink"
          trigger={() => <MoreHorizontal size={15} aria-hidden />}
        />
      </span>
      {confirming && (
        <Confirm
          title="Delete this chat?"
          body={`"${chat.title}" will be removed for good. Files the agent changed stay as they are.`}
          action="Delete chat"
          onClose={() => setConfirming(false)}
          onConfirm={() => void deleteChat(chat.id)}
        />
      )}
    </li>
  )
}

