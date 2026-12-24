import '@xterm/xterm/css/xterm.css'
import { FitAddon } from '@xterm/addon-fit'
import { Terminal, type ITheme } from '@xterm/xterm'
import { Plus, Square, SquareTerminal, X } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { api, messageOf } from '../lib/api'
import { attempt, useApp } from '../lib/store'
import { useDark } from '../lib/theme'
import { Button, cx, Empty, IconButton } from './ui'

interface Session {
  id: string
  title: string
  projectPath: string
  terminal: Terminal
  fit: FitAddon
  exited: boolean
}

function xtermTheme(): ITheme {
  const css = getComputedStyle(document.documentElement)
  const v = (name: string): string => css.getPropertyValue(name).trim()
  const dark = document.documentElement.dataset.theme === 'dark'
  return {
    background: v('--surface'),
    foreground: v('--ink'),
    cursor: v('--accent'),
    cursorAccent: v('--surface'),
    selectionBackground: dark ? '#62a2ff52' : '#1a5fd038',
    black: dark ? '#3a424b' : '#16191d',
    red: v('--bad'),
    green: v('--good'),
    yellow: v('--warn'),
    blue: v('--syn-fn'),
    magenta: v('--syn-key'),
    cyan: v('--syn-type'),
    white: dark ? '#c9ced4' : '#69717b',
    brightBlack: v('--ink-3'),
    brightRed: v('--bad'),
    brightGreen: v('--good'),
    brightYellow: v('--warn'),
    brightBlue: v('--accent'),
    brightMagenta: v('--syn-key'),
    brightCyan: v('--syn-type'),
    brightWhite: v('--ink')
  }
}

function createTerminal(readOnly: boolean): { terminal: Terminal; fit: FitAddon } {
  const terminal = new Terminal({
    fontFamily: "'Geist Mono Variable', 'Cascadia Mono', Consolas, monospace",
    fontSize: 12.5,
    lineHeight: 1.25,
    cursorBlink: !readOnly,
    disableStdin: readOnly,
    convertEol: readOnly,
    scrollback: 5000,
    theme: xtermTheme(),
    allowProposedApi: false
  })
  const fit = new FitAddon()
  terminal.loadAddon(fit)
  terminal.attachCustomKeyEventHandler((event) => {
    if (event.type !== 'keydown' || !event.ctrlKey || event.altKey) return true
    const key = event.key.toLowerCase()
    if (key === 'c' && terminal.hasSelection()) {
      void navigator.clipboard.writeText(terminal.getSelection())
      terminal.clearSelection()
      return false
    }
    // Let the browser paste, which xterm then picks up.
    if (key === 'v') return false
    // App shortcuts that must work from inside a terminal.
    return !(key === '`' || (event.shiftKey && key === 'p'))
  })
  return { terminal, fit }
}

// Terminals live outside React so that switching tabs or chats never ends a session.
let sessions: Session[] = []
const listeners = new Set<() => void>()
const changed = (next: Session[]): void => {
  sessions = next
  listeners.forEach((listener) => listener())
}
window.flatcode.on('terminal:event', (event) => {
  const session = sessions.find((entry) => entry.id === event.id)
  if (!session) return
  if (event.type === 'data') session.terminal.write(event.data)
  else {
    session.terminal.write(`\r\n[Exited with code ${event.exitCode}]\r\n`)
    session.terminal.options.disableStdin = true
    changed(sessions.map((entry) => (entry.id === event.id ? { ...entry, exited: true } : entry)))
  }
})

function useSessions(): Session[] {
  const [, refresh] = useState(0)
  useEffect(() => {
    const listener = (): void => refresh((n) => n + 1)
    listeners.add(listener)
    return () => void listeners.delete(listener)
  }, [])
  return sessions
}

export function TerminalPanel() {
  const projectPath = useApp((state) => state.projectPath)
  const processes = useApp((state) => state.processes)
  const all = useSessions()
  const mine = all.filter((session) => session.projectPath === projectPath)
  const [active, setActive] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const starting = useRef(false)

  const open = useCallback(async (): Promise<void> => {
    if (!projectPath || starting.current) return
    starting.current = true
    try {
      const { terminal, fit } = createTerminal(false)
      const { id, shell } = await api('terminal:create', { projectPath, cols: 80, rows: 24 })
      terminal.onData((data) => void api('terminal:write', { id, data }))
      terminal.onResize(({ cols, rows }) => void api('terminal:resize', { id, cols, rows }))
      changed([...sessions, { id, title: shell, projectPath, terminal, fit, exited: false }])
      setActive(id)
      setError(null)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      starting.current = false
    }
  }, [projectPath])

  // Opening the tab for the first time gives you a prompt right away.
  const isEmpty = mine.length === 0 && processes.length === 0
  const autoOpened = useRef<string | null>(null)
  useEffect(() => {
    if (!isEmpty || !projectPath || autoOpened.current === projectPath) return
    autoOpened.current = projectPath
    void open()
  }, [isEmpty, projectPath, open])

  const close = (session: Session): void => {
    void api('terminal:kill', { id: session.id })
    session.terminal.dispose()
    changed(sessions.filter((entry) => entry.id !== session.id))
  }

  const session = mine.find((entry) => entry.id === active)
  const process = processes.find((entry) => entry.id === active)
  const shownSession = session ?? (process ? undefined : mine.at(-1))
  const shownProcess = process ?? (shownSession ? undefined : processes.at(-1))
  const shownId = shownSession?.id ?? shownProcess?.id

  if (!projectPath) return <Empty icon={SquareTerminal} title="No project open" />
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 overflow-x-auto border-b border-line px-1.5" role="tablist" aria-label="Terminals">
        {mine.map((entry) => (
          <Tab key={entry.id} active={entry.id === shownId} label={entry.exited ? `${entry.title} (ended)` : entry.title} onSelect={() => setActive(entry.id)}>
            <IconButton icon={X} size={12} className="size-5" label={`Close ${entry.title}`} onClick={() => close(entry)} />
          </Tab>
        ))}
        {processes.map((entry) => (
          <Tab key={entry.id} active={entry.id === shownId} label={entry.command} running={entry.running} onSelect={() => setActive(entry.id)}>
            {entry.running && (
              <IconButton
                icon={Square}
                size={11}
                className="size-5"
                label="Stop this process"
                onClick={() => void attempt(() => api('processes:stop', { id: entry.id }))}
              />
            )}
          </Tab>
        ))}
        <IconButton icon={Plus} label="New terminal" onClick={() => void open()} />
      </div>
      <div className="min-h-0 flex-1 bg-surface py-1 pl-2.5">
        {error ? (
          <Empty icon={SquareTerminal} title="The terminal could not start" action={<Button onClick={() => void open()}>Try again</Button>}>
            {error}
          </Empty>
        ) : shownSession ? (
          <SessionView key={shownSession.id} session={shownSession} />
        ) : shownProcess ? (
          <ProcessView key={shownProcess.id} id={shownProcess.id} />
        ) : (
          <Empty icon={SquareTerminal} title="No terminal open" action={<Button onClick={() => void open()}>New terminal</Button>} />
        )}
      </div>
    </div>
  )
}

function Tab({ active, label, running, onSelect, children }: { active: boolean; label: string; running?: boolean; onSelect: () => void; children: React.ReactNode }) {
  return (
    <div className={cx('flex h-[26px] max-w-52 shrink-0 items-center gap-0.5 rounded-md pr-0.5', active ? 'bg-hover text-ink' : 'text-ink-3 hover:text-ink')}>
      <button type="button" role="tab" aria-selected={active} title={label} onClick={onSelect} className="flex h-full min-w-0 items-center gap-1.5 rounded-md pl-2">
        {running !== undefined && <span className={cx('size-1.5 shrink-0 rounded-full', running ? 'bg-good' : 'bg-ink-3')} />}
        <span className="truncate font-mono text-xs">{label}</span>
      </button>
      {children}
    </div>
  )
}

/** Attaches an xterm instance to the page and keeps it sized to its container. */
function useMounted(terminal: Terminal | null, fit: FitAddon | null) {
  const host = useRef<HTMLDivElement>(null)
  const dark = useDark()
  useEffect(() => {
    const node = host.current
    if (!node || !terminal || !fit) return
    if (terminal.element) node.appendChild(terminal.element)
    else terminal.open(node)
    const resize = (): void => {
      if (node.clientWidth > 20 && node.clientHeight > 20) fit.fit()
    }
    const observer = new ResizeObserver(resize)
    observer.observe(node)
    resize()
    return () => observer.disconnect()
  }, [terminal, fit])
  useEffect(() => {
    // The page applies the new theme in its own effect first.
    const frame = requestAnimationFrame(() => {
      if (terminal) terminal.options.theme = xtermTheme()
    })
    return () => cancelAnimationFrame(frame)
  }, [dark, terminal])
  return host
}

function SessionView({ session }: { session: Session }) {
  const host = useMounted(session.terminal, session.fit)
  useEffect(() => session.terminal.focus(), [session.terminal])
  return <div ref={host} className="h-full" data-testid="terminal" />
}

function ProcessView({ id }: { id: string }) {
  const [view, setView] = useState<{ terminal: Terminal; fit: FitAddon } | null>(null)
  useEffect(() => {
    const created = createTerminal(true)
    let ready = false
    const off = window.flatcode.on('processes:event', (event) => {
      if (event.type !== 'data' || event.id !== id) return
      // Chunks that arrive before the first answer are already part of it.
      if (ready) created.terminal.write(event.data)
    })
    api('processes:output', { id }).then(
      ({ text }) => {
        created.terminal.write(text)
        ready = true
      },
      () => (ready = true)
    )
    setView(created)
    return () => {
      off()
      created.terminal.dispose()
    }
  }, [id])
  const host = useMounted(view?.terminal ?? null, view?.fit ?? null)
  return <div ref={host} className="h-full" />
}
