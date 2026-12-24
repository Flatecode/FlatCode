import { PanelLeft, PanelRight, Search } from 'lucide-react'
import { MOD } from '../lib/format'
import { setPalette, togglePanel, toggleSidebar, useApp } from '../lib/store'
import { Logo } from './Logo'
import { IconButton } from './ui'

/** The window's own title bar. Windows draws its buttons over the space reserved on the right. */
export function TitleBar({ bare }: { bare: boolean }) {
  const title = useApp((state) => state.chat?.title ?? '')
  const project = useApp((state) => state.projects.find((entry) => entry.path === state.projectPath)?.name ?? '')
  const sidebarOpen = useApp((state) => state.sidebarOpen)
  const panelOpen = useApp((state) => state.panelOpen)
  return (
    <header className="drag flex h-10 shrink-0 items-center gap-1 border-b border-line bg-canvas pl-3" style={{ paddingRight: 'calc(100vw - env(titlebar-area-width, 100vw) + 8px)' }}>
      <Logo size={16} />
      <span className="mr-1 ml-1.5 font-semibold tracking-tight">FlatCode</span>
      {!bare && <IconButton icon={PanelLeft} label="Toggle sidebar" shortcut={`${MOD}+B`} active={sidebarOpen} onClick={toggleSidebar} />}
      <div className="flex min-w-0 flex-1 items-center justify-center gap-1.5 px-4 text-ink-3">
        <span className="truncate">{project}</span>
        {title && project && <span aria-hidden>/</span>}
        {title && <span className="truncate text-ink-2">{title}</span>}
      </div>
      {!bare && <IconButton icon={Search} label="Commands" shortcut={`${MOD}+K`} onClick={() => setPalette(true)} />}
      {!bare && <IconButton icon={PanelRight} label="Toggle side panel" shortcut={`${MOD}+J`} active={panelOpen} onClick={() => togglePanel()} />}
    </header>
  )
}
