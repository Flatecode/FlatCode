import { Bot, FolderOpen, GitCompare, Files, MessageSquare, Moon, PanelLeft, PanelRight, Plug, Plus, Settings, Square, Sun, SquareTerminal, Zap, type LucideIcon } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { PermissionMode } from '@shared/types'
import { modelName, MOD } from '../lib/format'
import { MODES } from '../lib/modes'
import {
  attempt,
  focusComposer,
  newChat,
  openChat,
  openSettings,
  pickProject,
  runOf,
  selectProject,
  setMode,
  setModel,
  setPalette,
  showPanel,
  stopRun,
  togglePanel,
  toggleSidebar,
  updateSettings,
  useApp
} from '../lib/store'
import { useDark } from '../lib/theme'
import { SERVICES } from './ConnectService'
import { cx, Dialog, Kbd } from './ui'

interface Command {
  id: string
  group: string
  label: string
  icon: LucideIcon
  keys?: string
  run: () => void
}

function useCommands(): Command[] {
  const { projects, projectPath, chats, models, chat } = useApp()
  const running = useApp((state) => runOf(state).phase !== 'idle')
  const dark = useDark()
  return useMemo(() => {
    const list: Command[] = [
      { id: 'new', group: 'Actions', label: 'New chat', icon: Plus, keys: `${MOD}+N`, run: newChat },
      { id: 'open', group: 'Actions', label: 'Open folder', icon: FolderOpen, keys: `${MOD}+O`, run: () => void pickProject() },
      { id: 'files', group: 'Actions', label: 'Show files', icon: Files, run: () => showPanel('files') },
      { id: 'changes', group: 'Actions', label: 'Review changes', icon: GitCompare, run: () => showPanel('changes') },
      { id: 'terminal', group: 'Actions', label: 'Show terminal', icon: SquareTerminal, keys: `${MOD}+\``, run: () => showPanel('terminal') },
      { id: 'sidebar', group: 'Actions', label: 'Toggle sidebar', icon: PanelLeft, keys: `${MOD}+B`, run: toggleSidebar },
      { id: 'panel', group: 'Actions', label: 'Toggle side panel', icon: PanelRight, keys: `${MOD}+J`, run: () => togglePanel() },
      { id: 'settings', group: 'Actions', label: 'Settings', icon: Settings, keys: `${MOD}+,`, run: () => openSettings('groq') },
      { id: 'connectors', group: 'Actions', label: 'Manage connectors', icon: Plug, run: () => openSettings('connectors') },
      ...SERVICES.map(({ id, name }): Command => ({ id: `connect:${id}`, group: 'Actions', label: `Connect ${name}`, icon: Plug, run: () => openSettings('connectors', id) })),
      {
        id: 'theme',
        group: 'Actions',
        label: dark ? 'Use light theme' : 'Use dark theme',
        icon: dark ? Sun : Moon,
        run: () => void attempt(() => updateSettings({ theme: dark ? 'light' : 'dark' }))
      }
    ]
    if (running) list.unshift({ id: 'stop', group: 'Actions', label: 'Stop the agent', icon: Square, run: () => void stopRun() })
    for (const [mode, { label }] of Object.entries(MODES)) {
      list.push({ id: `mode:${mode}`, group: 'Permissions', label, icon: Zap, run: () => void setMode(mode as PermissionMode) })
    }
    for (const model of models.models) {
      list.push({ id: `model:${model.id}`, group: 'Models', label: `Use ${modelName(model.id)}`, icon: Bot, run: () => void setModel(model.id) })
    }
    for (const project of projects) {
      if (project.path !== projectPath && project.exists) {
        list.push({ id: project.path, group: 'Projects', label: project.name, icon: FolderOpen, run: () => void selectProject(project.path) })
      }
    }
    for (const entry of chats) {
      if (entry.id !== chat?.id) list.push({ id: entry.id, group: 'Chats', label: entry.title, icon: MessageSquare, run: () => void openChat(entry.id) })
    }
    return list
  }, [projects, projectPath, chats, models.models, chat?.id, running, dark])
}

/** Every typed word must appear; matches at the start of a word come first. */
function filter(commands: Command[], query: string): Command[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return commands.filter((command) => command.group !== 'Chats').concat(commands.filter((command) => command.group === 'Chats').slice(0, 6))
  return commands
    .flatMap((command) => {
      const text = `${command.group} ${command.label}`.toLowerCase()
      if (!words.every((word) => text.includes(word))) return []
      const starts = command.label.toLowerCase().split(/[\s/-]+/).filter((part) => words.some((word) => part.startsWith(word))).length
      return [{ command, starts }]
    })
    .sort((a, b) => b.starts - a.starts)
    .slice(0, 50)
    .map(({ command }) => command)
}

export function CommandPalette() {
  const commands = useCommands()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const list = useRef<HTMLUListElement>(null)
  const shown = useMemo(() => filter(commands, query), [commands, query])
  const index = Math.min(active, Math.max(0, shown.length - 1))
  const close = (): void => setPalette(false)
  const run = (command: Command | undefined): void => {
    if (!command) return
    close()
    command.run()
    if (/^(model|mode):/.test(command.id)) focusComposer()
  }
  useEffect(() => {
    list.current?.querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest' })
  }, [index, shown])

  return (
    <Dialog label="Commands" onClose={close} className="mb-[18vh] flex max-h-[460px] w-[580px] flex-col">
      <input
        autoFocus
        role="combobox"
        aria-expanded
        aria-controls="palette-list"
        aria-activedescendant={shown[index] ? `cmd-${index}` : undefined}
        aria-label="Search commands"
        placeholder="Search commands, models, projects and chats"
        className="selectable h-12 shrink-0 border-b border-line bg-transparent px-4 text-base placeholder:text-ink-3"
        value={query}
        onChange={(event) => {
          setQuery(event.target.value)
          setActive(0)
        }}
        onKeyDown={(event) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key]
          if (step && shown.length) {
            event.preventDefault()
            setActive((index + step + shown.length) % shown.length)
          } else if (event.key === 'Enter') {
            event.preventDefault()
            run(shown[index])
          }
        }}
      />
      <ul ref={list} id="palette-list" role="listbox" aria-label="Commands" className="min-h-0 flex-1 overflow-y-auto p-1.5">
        {shown.length === 0 && <li className="px-3 py-6 text-center text-ink-3">Nothing matches "{query}".</li>}
        {shown.map((command, i) => (
          <li key={command.id} role="presentation">
            {(i === 0 || shown[i - 1]?.group !== command.group) && query === '' && <p className="px-2.5 pt-2 pb-1 text-xs text-ink-3">{command.group}</p>}
            <div
              id={`cmd-${i}`}
              role="option"
              aria-selected={i === index}
              onPointerMove={() => setActive(i)}
              onClick={() => run(command)}
              className={cx('flex h-8 items-center gap-2.5 rounded-md px-2.5', i === index && 'bg-hover')}
            >
              <command.icon size={14} strokeWidth={1.75} className="shrink-0 text-ink-3" aria-hidden />
              <span className="min-w-0 flex-1 truncate">{command.label}</span>
              {query !== '' && <span className="text-xs text-ink-3">{command.group}</span>}
              {command.keys && <Kbd>{command.keys}</Kbd>}
            </div>
          </li>
        ))}
      </ul>
    </Dialog>
  )
}
