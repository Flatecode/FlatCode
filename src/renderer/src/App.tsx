import { CircleAlert, X } from 'lucide-react'
import { useEffect } from 'react'
import { Chat } from './components/Chat'
import { CommandPalette } from './components/CommandPalette'
import { SettingsDialog } from './components/SettingsDialog'
import { ErrorBoundary } from './components/ErrorBoundary'
import { Setup } from './components/Setup'
import { Sidebar } from './components/Sidebar'
import { SidePanel } from './components/SidePanel'
import { TitleBar } from './components/TitleBar'
import { Button, cx, Empty, IconButton, Loading, ResizeHandle } from './components/ui'
import {
  answerApproval,
  dismissToast,
  focusComposer,
  newChat,
  openSettings,
  pickProject,
  setPalette,
  togglePanel,
  toggleSidebar,
  useApp
} from './lib/store'
import { useApplyTheme } from './lib/theme'

function useShortcuts(): void {
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      const key = event.key.toLowerCase()
      const inTerminal = (event.target as HTMLElement).closest?.('.xterm') !== null
      const state = useApp.getState()
      const run = (action: () => void): void => {
        event.preventDefault()
        action()
      }
      if (key === '`') return run(() => togglePanel('terminal'))
      if (event.shiftKey && key === 'p') return run(() => setPalette(!state.paletteOpen))
      // The shell needs every other Ctrl key.
      if (inTerminal || event.shiftKey) return

      if (key === 'enter' || key === 'backspace') {
        // A half-written message keeps its normal editing keys.
        const typed = (event.target as HTMLTextAreaElement).value
        const waiting = state.chat?.items.find((item) => item.kind === 'tool' && item.approval)
        if (typed || state.settingsTab || state.paletteOpen || waiting?.kind !== 'tool' || !waiting.approval) return
        const { id } = waiting.approval
        return run(() => void answerApproval(id, key === 'enter' ? 'once' : 'deny'))
      }
      if (key === 'k') return run(() => setPalette(!state.paletteOpen))
      if (state.settingsTab || state.paletteOpen) return
      const actions: Record<string, () => void> = {
        n: newChat,
        o: () => void pickProject(),
        ',': () => openSettings('groq'),
        b: toggleSidebar,
        j: () => togglePanel(),
        l: focusComposer
      }
      const action = actions[key]
      if (action) run(action)
    }
    // Capture, so the editor and the terminal do not swallow them first.
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])
}

export function App() {
  const ready = useApp((state) => state.ready)
  const fatal = useApp((state) => state.fatal)
  const needsSetup = useApp((state) => !state.setupSkipped && state.projects.length === 0)
  const settingsTab = useApp((state) => state.settingsTab)
  const paletteOpen = useApp((state) => state.paletteOpen)
  useApplyTheme()
  useShortcuts()

  return (
    <div className="flex h-full flex-col bg-surface">
      <TitleBar bare={!ready || fatal !== null || needsSetup} />
      {!ready ? (
        <Loading label="Starting" />
      ) : fatal ? (
        <Empty icon={CircleAlert} title="FlatCode could not start" action={<Button onClick={() => location.reload()}>Reload</Button>}>
          {fatal}
        </Empty>
      ) : needsSetup ? (
        <Setup />
      ) : (
        <Workspace />
      )}
      {settingsTab && <SettingsDialog tab={settingsTab} />}
      {paletteOpen && <CommandPalette />}
      <Toasts />
    </div>
  )
}

function Workspace() {
  const { sidebarOpen, sidebarWidth, panelOpen, panelWidth } = useApp()
  const resize = (key: 'sidebarWidth' | 'panelWidth') => (width: number) => {
    localStorage.setItem(key, String(width))
    useApp.setState({ [key]: width })
  }
  return (
    <div className="flex min-h-0 flex-1">
      {sidebarOpen && (
        <>
          <div className="shrink-0 bg-canvas pt-1.5" style={{ width: sidebarWidth }}>
            <Sidebar />
          </div>
          <ResizeHandle label="Resize sidebar" width={sidebarWidth} min={200} max={400} sign={1} onChange={resize('sidebarWidth')} />
        </>
      )}
      <main className="min-w-[340px] flex-1">
        <ErrorBoundary>
          <Chat />
        </ErrorBoundary>
      </main>
      {panelOpen && (
        <>
          <ResizeHandle label="Resize side panel" width={panelWidth} min={300} max={1000} sign={-1} onChange={resize('panelWidth')} />
          <div className="min-w-0 shrink" style={{ width: panelWidth }}>
            <ErrorBoundary>
              <SidePanel />
            </ErrorBoundary>
          </div>
        </>
      )}
    </div>
  )
}

function Toasts() {
  const toasts = useApp((state) => state.toasts)
  return (
    <div aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-70 flex w-80 flex-col gap-2">
      {toasts.map((entry) => (
        <div
          key={entry.id}
          role={entry.tone === 'error' ? 'alert' : 'status'}
          className={cx('pop pointer-events-auto flex items-start gap-2 rounded-lg border bg-raised py-2 pr-1.5 pl-3 shadow-pop', entry.tone === 'error' ? 'border-bad/50' : 'border-line-strong')}
        >
          {entry.tone === 'error' && <CircleAlert size={14} className="mt-[7px] shrink-0 text-bad" aria-hidden />}
          <span className="selectable min-w-0 flex-1 py-1 break-words">{entry.text}</span>
          <IconButton icon={X} size={13} label="Dismiss" onClick={() => dismissToast(entry.id)} />
        </div>
      ))}
    </div>
  )
}
