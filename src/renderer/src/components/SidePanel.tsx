import { Files, GitCompare, SquareTerminal, type LucideIcon } from 'lucide-react'
import { useState } from 'react'
import { useApp, type PanelTab } from '../lib/store'
import { ChangesPanel } from './ChangesPanel'
import { FilesPanel } from './FilesPanel'
import { TerminalPanel } from './TerminalPanel'
import { cx } from './ui'

const TABS: { id: PanelTab; label: string; icon: LucideIcon }[] = [
  { id: 'files', label: 'Files', icon: Files },
  { id: 'changes', label: 'Changes', icon: GitCompare },
  { id: 'terminal', label: 'Terminal', icon: SquareTerminal }
]

export function SidePanel() {
  const tab = useApp((state) => state.panelTab)
  const changes = useApp((state) => state.changeCount)
  const running = useApp((state) => state.processes.filter((process) => process.running).length)
  // The terminal stays mounted once opened, so its screen is never lost.
  const [terminalUsed, setTerminalUsed] = useState(tab === 'terminal')
  if (tab === 'terminal' && !terminalUsed) setTerminalUsed(true)
  const badge = { files: 0, changes, terminal: running }

  return (
    <section aria-label="Side panel" className="flex h-full min-w-0 flex-col bg-surface">
      <div role="tablist" aria-label="Side panel" className="flex h-9 shrink-0 items-stretch gap-4 border-b border-line px-3">
        {TABS.map(({ id, label, icon: Icon }) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={tab === id}
            onClick={() => useApp.setState({ panelTab: id })}
            className={cx('-mb-px flex items-center gap-1.5 border-b-2 transition-colors', tab === id ? 'border-accent text-ink' : 'border-transparent text-ink-3 hover:text-ink')}
          >
            <Icon size={14} strokeWidth={1.75} aria-hidden /> {label}
            {badge[id] > 0 && <span className="tabular min-w-4 rounded-full bg-accent-soft px-1 text-center text-xs font-medium text-accent">{badge[id]}</span>}
          </button>
        ))}
      </div>
      <div className="min-h-0 flex-1">
        {tab === 'files' && <FilesPanel />}
        {tab === 'changes' && <ChangesPanel />}
        {terminalUsed && (
          <div className={cx('h-full', tab !== 'terminal' && 'hidden')}>
            <TerminalPanel />
          </div>
        )}
      </div>
    </section>
  )
}
