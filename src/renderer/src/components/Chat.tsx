import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronRight,
  Circle,
  CircleAlert,
  CircleDot,
  FolderOpen,
  Info,
  KeyRound,
  RefreshCw,
  ShieldCheck,
  ShieldQuestion,
  Square,
  TriangleAlert,
  Zap,
  type LucideIcon
} from 'lucide-react'
import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { MODES } from '../lib/modes'
import type { AssistantItem, ChatItem, NoticeItem, PermissionMode, RunState, Todo } from '@shared/types'
import { compact, modelName, MOD } from '../lib/format'
import {
  continueRun,
  cycleMode,
  loadModels,
  openSettings,
  pickProject,
  runOf,
  sendMessage,
  setMode,
  setModel,
  stopRun,
  useApp
} from '../lib/store'
import { useMissingServices } from './ConnectService'
import { Logo } from './Logo'
import { ServiceLogo } from './ServiceLogo'
import { CopyButton, Markdown } from './Markdown'
import { ToolCard } from './ToolCard'
import { Button, cx, Empty, IconButton, Loading, Menu, Spinner } from './ui'

export const MODE_ICONS: Record<PermissionMode, LucideIcon> = { ask: ShieldQuestion, edits: ShieldCheck, full: Zap }

export function Chat() {
  const chat = useApp((state) => state.chat)
  const loading = useApp((state) => state.chatLoading)
  const project = useApp((state) => state.projects.find((entry) => entry.path === state.projectPath) ?? null)

  if (!project && !chat) {
    return (
      <Empty
        icon={FolderOpen}
        title="Open a project to begin"
        action={
          <Button variant="primary" icon={FolderOpen} onClick={() => void pickProject()}>
            Open folder
          </Button>
        }
      >
        FlatCode works inside one folder at a time.
      </Empty>
    )
  }
  return (
    <div className="flex h-full min-w-0 flex-col">
      {loading ? (
        <div className="min-h-0 flex-1">
          <Loading label="Opening chat" />
        </div>
      ) : chat && chat.items.length > 0 ? (
        <Messages key={chat.id} items={chat.items} />
      ) : (
        <Start name={project?.name ?? ''} />
      )}
      <Footer missing={project !== null && !project.exists} />
    </div>
  )
}

function Start({ name }: { name: string }) {
  const missing = useMissingServices()
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-6 text-center">
      <Logo size={34} />
      <h1 className="mt-5 text-xl font-semibold tracking-tight text-balance">What should we build in {name}?</h1>
      <p className="mt-2 max-w-md text-base text-ink-3">
        Describe a feature, a bug or a question. The agent reads the code, makes the change and checks its work. Put standing
        instructions in a FLATCODE.md file.
      </p>
      {missing.length > 0 && (
        <div className="mt-6 flex gap-2">
          {missing.map(({ id, name: service }) => (
            <Button key={id} onClick={() => openSettings('connectors', id)}>
              <ServiceLogo service={id} size={14} /> Connect {service}
            </Button>
          ))}
        </div>
      )}
    </div>
  )
}

// ---- Messages -----------------------------------------------------------------------------------

function Messages({ items }: { items: ChatItem[] }) {
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const [away, setAway] = useState(false)
  const run = useApp(runOf)

  useLayoutEffect(() => {
    const node = scroller.current
    if (node && pinned.current) node.scrollTop = node.scrollHeight
  }, [items, run])
  // Diffs and code blocks change height after they render.
  useEffect(() => {
    const node = scroller.current
    const content = node?.firstElementChild
    if (!node || !content) return
    const observer = new ResizeObserver(() => {
      if (pinned.current) node.scrollTop = node.scrollHeight
    })
    observer.observe(content)
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  // Sending a message always brings you back to the end.
  const lastUserId = items.findLast((item) => item.kind === 'user')?.id
  useEffect(() => {
    pinned.current = true
    const node = scroller.current
    if (node) node.scrollTop = node.scrollHeight
  }, [lastUserId])

  return (
    <div className="relative min-h-0 flex-1">
      <div
        ref={scroller}
        className="h-full overflow-y-scroll"
        role="log"
        aria-label="Conversation"
        onScroll={(event) => {
          const node = event.currentTarget
          pinned.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48
          setAway(!pinned.current)
        }}
      >
        <div className="mx-auto flex max-w-[780px] flex-col gap-3 px-6 pt-6 pb-4">
          {items.map((item, index) => (
            <Item key={item.id} item={item} grouped={item.kind === 'tool' && items[index - 1]?.kind === 'tool'} last={index === items.length - 1} idle={run.phase === 'idle'} />
          ))}
          <Activity run={run} />
        </div>
      </div>
      {away && (
        <IconButton
          icon={ArrowDown}
          label="Jump to the latest message"
          className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full border border-line-strong bg-raised shadow-pop"
          onClick={() => {
            pinned.current = true
            scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: 'smooth' })
          }}
        />
      )}
    </div>
  )
}

const Item = memo(function Item({ item, grouped, last, idle }: { item: ChatItem; grouped: boolean; last: boolean; idle: boolean }) {
  switch (item.kind) {
    case 'user':
      return (
        <div className="selectable mt-4 ml-auto max-w-[85%] rounded-lg bg-accent-soft px-3.5 py-2.5 text-base break-words whitespace-pre-wrap first:mt-0">
          {item.text}
        </div>
      )
    case 'assistant':
      return <Assistant item={item} />
    case 'tool':
      return (
        <div className={cx(grouped && '-mt-1.5')}>
          <ToolCard item={item} />
        </div>
      )
    case 'notice':
      return <Notice item={item} actionable={last && idle} />
  }
})

function Assistant({ item }: { item: AssistantItem }) {
  const thinking = Boolean(item.streaming && !item.text)
  const [choice, setChoice] = useState<boolean | null>(null)
  if (!item.text && !item.reasoning) return null
  const open = choice ?? false
  return (
    <div className="group flex flex-col gap-2">
      {item.reasoning && (
        <div>
          <button type="button" aria-expanded={open} onClick={() => setChoice(!open)} className="flex items-center gap-1.5 text-ink-3 hover:text-ink-2">
            <ChevronRight size={13} className={cx('transition-transform', open && 'rotate-90')} aria-hidden />
            {thinking ? 'Thinking' : 'Thought process'}
          </button>
          {open && (
            <p className="selectable mt-1.5 ml-[6px] border-l border-line-strong pl-3 break-words whitespace-pre-wrap text-ink-3">{item.reasoning}</p>
          )}
        </div>
      )}
      {item.text && <Markdown text={item.text} />}
      {item.text && !item.streaming && item.toolCalls.length === 0 && (
        <div className="-ml-1.5 flex items-center gap-2 text-xs text-ink-3 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          <CopyButton getText={() => item.text} label="Copy answer" />
          {modelName(item.model)}
        </div>
      )}
    </div>
  )
}

const NOTICE_ICONS = { info: Info, warning: TriangleAlert, error: CircleAlert }
function Notice({ item, actionable }: { item: NoticeItem; actionable: boolean }) {
  const Icon = NOTICE_ICONS[item.level]
  const quiet = item.level === 'info'
  return (
    <div
      role={item.level === 'error' ? 'alert' : undefined}
      className={cx(
        'flex items-start gap-2',
        quiet ? 'text-ink-3' : 'rounded-lg px-3 py-2.5',
        item.level === 'warning' && 'bg-warn-soft',
        item.level === 'error' && 'bg-bad-soft'
      )}
    >
      <Icon size={14} className={cx('mt-[2.5px] shrink-0', item.level === 'warning' && 'text-warn', item.level === 'error' && 'text-bad')} aria-hidden />
      <span className="selectable min-w-0 flex-1 break-words">{item.text}</span>
      {actionable && item.action === 'continue' && <Button onClick={() => void continueRun()}>Continue</Button>}
      {actionable && item.action === 'retry' && (
        <Button icon={RefreshCw} onClick={() => void continueRun()}>
          Try again
        </Button>
      )}
      {item.action === 'settings' && <Button onClick={() => openSettings('groq')}>Open settings</Button>}
    </div>
  )
}

function Activity({ run }: { run: RunState }) {
  const [now, setNow] = useState(() => Date.now())
  const { retryAt } = run
  useEffect(() => {
    if (!retryAt) return
    const tick = (): void => setNow(Date.now())
    tick()
    const timer = setInterval(tick, 500)
    return () => clearInterval(timer)
  }, [retryAt])
  if (run.phase === 'idle' || run.phase === 'waiting' || run.phase === 'tools') return null
  if (run.phase === 'retrying') {
    const left = Math.max(0, Math.ceil(((retryAt ?? now) - now) / 1000))
    return (
      <div role="status" className="flex items-center gap-2 rounded-lg bg-warn-soft px-3 py-2.5">
        <Spinner size={12} />
        <span className="tabular">{run.message?.replace(/Retrying in .*$/, `Retrying in ${left}s.`)}</span>
      </div>
    )
  }
  return (
    <div role="status" className="flex items-center gap-2 py-1 text-ink-3">
      <Spinner size={12} /> {run.message ?? 'Working'}
    </div>
  )
}

// ---- Below the messages ---------------------------------------------------------------------------

function Footer({ missing }: { missing: boolean }) {
  const todos = useApp((state) => state.chat?.todos)
  const hasKey = useApp((state) => state.key.hasKey)
  return (
    <div className="w-full shrink-0 pr-[10px]">
      <div className="mx-auto max-w-[780px] px-6 pb-4">
      {todos && todos.some((todo) => todo.status !== 'completed') && <Todos todos={todos} />}
      {!hasKey && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-warn-soft px-3 py-2">
          <KeyRound size={14} className="text-warn" aria-hidden />
          <span className="flex-1">Add your Groq API key to start chatting.</span>
          <Button onClick={() => openSettings('groq')}>Add key</Button>
        </div>
      )}
      {missing && (
        <div className="mb-2 flex items-center gap-2 rounded-lg bg-bad-soft px-3 py-2">
          <CircleAlert size={14} className="text-bad" aria-hidden /> This project folder was moved or deleted.
        </div>
      )}
      <Composer disabled={!hasKey || missing} />
      </div>
    </div>
  )
}

function Todos({ todos }: { todos: Todo[] }) {
  const [open, setOpen] = useState(true)
  const done = todos.filter((todo) => todo.status === 'completed').length
  const current = todos.find((todo) => todo.status === 'in_progress')
  return (
    <div className="mb-2 rounded-lg border border-line bg-raised" data-testid="todos">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className="flex h-8 w-full items-center gap-2 px-3 text-left">
        <ChevronRight size={13} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-90')} aria-hidden />
        <span className="font-medium">Plan</span>
        <span className="tabular text-ink-3">
          {done} of {todos.length}
        </span>
        {!open && current && <span className="truncate text-ink-2">{current.content}</span>}
      </button>
      {open && (
        <ul className="max-h-40 overflow-y-auto px-3 pb-2.5">
          {todos.map((todo, index) => {
            const Icon = { completed: Check, in_progress: CircleDot, pending: Circle }[todo.status]
            return (
              <li key={index} className={cx('flex items-start gap-2 py-0.5', todo.status === 'completed' && 'text-ink-3 line-through')}>
                <Icon size={13} className={cx('mt-[3px] shrink-0', todo.status === 'in_progress' ? 'text-accent' : 'text-ink-3')} aria-hidden />
                {todo.content}
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}

function Composer({ disabled }: { disabled: boolean }) {
  const chatId = useApp((state) => state.chat?.id ?? 'new')
  const run = useApp(runOf)
  const usage = useApp((state) => (state.chat ? state.usage[state.chat.id] : undefined))
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const area = useRef<HTMLTextAreaElement>(null)
  const text = drafts[chatId] ?? ''
  const setText = (value: string, id = chatId): void => setDrafts((all) => ({ ...all, [id]: value }))
  const running = run.phase !== 'idle'

  useLayoutEffect(() => {
    const node = area.current
    if (!node) return
    node.style.height = 'auto'
    node.style.height = `${Math.min(node.scrollHeight, 260)}px`
  }, [text])

  const submit = async (): Promise<void> => {
    const message = text.trim()
    if (!message || disabled) return
    setText('')
    if (!(await sendMessage(message))) setText(message)
  }
  const percent = usage ? Math.min(100, Math.round((usage.used / usage.budget) * 100)) : 0

  return (
    <div>
      {run.queued?.map((queued, index) => (
        <p key={index} className="mb-1.5 truncate px-1 text-ink-3">
          Queued: <span className="text-ink-2">{queued}</span>
        </p>
      ))}
      <div className={cx('rounded-lg border border-line-strong bg-raised transition-colors focus-within:border-accent', disabled && 'opacity-60')}>
        <textarea
          id="composer"
          ref={area}
          rows={1}
          autoFocus
          value={text}
          disabled={disabled}
          aria-label="Message"
          placeholder={running ? 'Add a message for the next step' : 'Describe a task or ask about the code'}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Enter' && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
              event.preventDefault()
              void submit()
            } else if (event.key === 'Tab' && event.shiftKey) {
              event.preventDefault()
              cycleMode()
            } else if (event.key === 'Escape' && running) {
              event.preventDefault()
              void stopRun()
            }
          }}
          className="selectable block min-h-[46px] w-full resize-none bg-transparent px-3.5 pt-3 pb-1 text-base placeholder:text-ink-3"
        />
        <div className="flex items-center gap-1 p-1.5">
          <ModePicker />
          <ModelPicker />
          <span className="flex-1" />
          {usage && (
            <span
              className="tabular px-1.5 text-xs text-ink-3"
              title={`About ${usage.used.toLocaleString()} of ${usage.budget.toLocaleString()} tokens. Older messages are summarized when this fills up.`}
            >
              {compact(usage.used)} / {compact(usage.budget)} ({percent}%)
            </span>
          )}
          {running && (!text.trim() || disabled) ? (
            <Button icon={Square} onClick={() => void stopRun()} title="Stop (Esc)" data-testid="stop">
              Stop
            </Button>
          ) : (
            <button
              type="button"
              aria-label="Send"
              title="Send (Enter)"
              disabled={disabled || !text.trim()}
              onClick={() => void submit()}
              className="inline-flex size-7 items-center justify-center rounded-md bg-accent text-accent-ink transition-colors hover:brightness-110 disabled:bg-hover disabled:text-ink-3"
            >
              <ArrowUp size={16} strokeWidth={2.2} aria-hidden />
            </button>
          )}
        </div>
      </div>
      <p className="mt-1.5 px-1 text-xs text-ink-3">
        Enter to send, Shift+Enter for a new line, Shift+Tab to change permissions, {MOD}+K for commands
      </p>
    </div>
  )
}

const pickerClass =
  'inline-flex h-7 max-w-56 items-center gap-1.5 rounded-md px-2 text-ink-2 transition-colors hover:bg-hover hover:text-ink'

function ModePicker() {
  const mode = useApp((state) => state.chat?.mode ?? state.draft.mode)
  const current = MODES[mode]
  const Icon = MODE_ICONS[mode]
  return (
    <Menu
      label="Permissions"
      value={mode}
      width={310}
      options={Object.entries(MODES).map(([value, { label, description }]) => ({ value, label, description, icon: MODE_ICONS[value as PermissionMode] }))}
      onSelect={(value) => void setMode(value as PermissionMode)}
      triggerClass={cx(pickerClass, mode === 'full' && 'text-warn hover:text-warn')}
      trigger={() => (
        <>
          <Icon size={14} strokeWidth={1.75} aria-hidden /> {current.label}
        </>
      )}
    />
  )
}

function ModelPicker() {
  const { status, models, recommended, error } = useApp((state) => state.models)
  const chosen = useApp((state) => state.chat?.model ?? state.draft.model ?? state.settings.defaultModel)
  const value = chosen ?? recommended ?? ''
  if (status === 'error' && models.length === 0) {
    return (
      <button type="button" className={cx(pickerClass, 'text-bad')} title={error ?? ''} onClick={() => void loadModels(true)}>
        <RefreshCw size={13} aria-hidden /> Models did not load
      </button>
    )
  }
  return (
    <Menu
      label="Model"
      value={value}
      width={320}
      disabled={models.length === 0}
      options={models.map((model) => ({
        value: model.id,
        label: modelName(model.id),
        description: `${model.ownedBy ? `${model.ownedBy}, ` : ''}${compact(model.contextWindow)} context${model.id === recommended ? ', recommended for coding' : ''}`
      }))}
      onSelect={(model) => void setModel(model)}
      triggerClass={pickerClass}
      trigger={() => (
        <span className="truncate">{value ? modelName(value) : status === 'loading' ? 'Loading models' : 'No model'}</span>
      )}
      footer={
        <button
          type="button"
          className="mt-1 flex items-center gap-2 border-t border-line px-2 pt-2 pb-1 text-ink-3 hover:text-ink"
          onClick={() => void loadModels(true)}
        >
          {status === 'loading' ? <Spinner size={12} /> : <RefreshCw size={12} aria-hidden />} Refresh list from Groq
        </button>
      }
    />
  )
}
