import { Bot, Keyboard, KeyRound, Palette, Plug, type LucideIcon } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import type { PermissionMode, ReasoningEffort, SearchProvider, Settings, ShellChoice, Theme } from '@shared/types'
import { modelName } from '../lib/format'
import { MODES } from '../lib/modes'
import { SHORTCUTS } from '../lib/shortcuts'
import { attempt, clearKey, closeSettings, openSettings, updateSettings, useApp, type SettingsTab } from '../lib/store'
import { Connectors } from './Connectors'
import { KeyForm } from './KeyForm'
import { Button, Confirm, cx, Dialog, DialogClose, inputClass, Kbd, Select } from './ui'

const TABS: { id: SettingsTab; label: string; icon: LucideIcon }[] = [
  { id: 'groq', label: 'Groq', icon: KeyRound },
  { id: 'agent', label: 'Agent', icon: Bot },
  { id: 'connectors', label: 'Connectors', icon: Plug },
  { id: 'appearance', label: 'Appearance', icon: Palette },
  { id: 'shortcuts', label: 'Shortcuts', icon: Keyboard }
]

const save = (patch: Partial<Settings>): void => void attempt(() => updateSettings(patch))

export function SettingsDialog({ tab }: { tab: SettingsTab }) {
  const version = useApp((state) => state.info?.version)
  return (
    <Dialog label="Settings" onClose={closeSettings} className="flex h-[640px] w-[820px]">
      <div className="flex w-48 shrink-0 flex-col border-r border-line bg-canvas p-2.5">
        <h2 className="px-2 pt-1.5 pb-3 text-base font-semibold">Settings</h2>
        <div role="tablist" aria-orientation="vertical" className="flex flex-col gap-0.5">
          {TABS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              onClick={() => openSettings(id)}
              className={cx('flex h-8 items-center gap-2 rounded-md px-2 text-left', tab === id ? 'bg-hover text-ink' : 'text-ink-2 hover:bg-hover')}
            >
              <Icon size={15} strokeWidth={1.75} aria-hidden /> {label}
            </button>
          ))}
        </div>
        <p className="mt-auto px-2 text-xs text-ink-3">FlatCode {version}</p>
      </div>
      <div role="tabpanel" className="min-w-0 flex-1 overflow-y-auto px-7 py-5">
        <h3 className="mb-5 text-lg font-semibold">{TABS.find((entry) => entry.id === tab)?.label}</h3>
        {tab === 'groq' && <GroqTab />}
        {tab === 'agent' && <AgentTab />}
        {tab === 'connectors' && <Connectors />}
        {tab === 'appearance' && <AppearanceTab />}
        {tab === 'shortcuts' && <ShortcutsTab />}
      </div>
      <DialogClose onClose={closeSettings} />
    </Dialog>
  )
}

function Row({ title, description, children }: { title: string; description?: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-6 border-b border-line py-3.5 first:pt-0 last:border-0">
      <div className="min-w-0 flex-1">
        <p className="font-medium">{title}</p>
        {description && <p className="text-ink-3">{description}</p>}
      </div>
      <div className="w-56 shrink-0">{children}</div>
    </div>
  )
}

function GroqTab() {
  const key = useApp((state) => state.key)
  const models = useApp((state) => state.models)
  const settings = useApp((state) => state.settings)
  const [replacing, setReplacing] = useState(false)
  const [confirming, setConfirming] = useState(false)
  return (
    <div>
      <div className="border-b border-line pb-5">
        {key.hasKey && !replacing ? (
          <div className="flex items-center gap-2">
            <div className="min-w-0 flex-1">
              <p className="font-medium">Groq API key</p>
              <p className="text-ink-3">
                {key.builtIn ? (
                  'FlatCode came with a key that everyone using it shares. Add your own to have your own limits.'
                ) : (
                  <>
                    Ends in <span className="font-mono">{key.hint}</span>. {key.persisted ? 'Encrypted on this computer.' : 'Kept in memory until you close FlatCode.'}
                  </>
                )}
              </p>
            </div>
            <Button onClick={() => setReplacing(true)}>{key.builtIn ? 'Use my own' : 'Replace'}</Button>
            {!key.builtIn && (
              <Button variant="danger" onClick={() => setConfirming(true)}>
                Remove
              </Button>
            )}
          </div>
        ) : (
          <KeyForm onSaved={() => setReplacing(false)} />
        )}
      </div>
      <div className="pt-3.5">
        <Row title="Default model" description="Used for new chats. You can switch in any chat.">
          <Select
            label="Default model"
            value={settings.defaultModel ?? ''}
            options={[
              { value: '', label: models.recommended ? `Strongest (${modelName(models.recommended)})` : 'Strongest available' },
              ...models.models.map((model) => ({ value: model.id, label: modelName(model.id) }))
            ]}
            onChange={(value) => save({ defaultModel: value || null })}
          />
        </Row>
        <Row title="Reasoning effort" description="More thinking gives better results and uses more tokens. Not every model supports it.">
          <Select
            label="Reasoning effort"
            value={settings.reasoningEffort}
            options={[
              { value: 'low', label: 'Low' },
              { value: 'medium', label: 'Medium' },
              { value: 'high', label: 'High' }
            ]}
            onChange={(value) => save({ reasoningEffort: value as ReasoningEffort })}
          />
        </Row>
        {models.status === 'error' && <p className="mt-2 rounded-md bg-bad-soft px-2.5 py-2">{models.error}</p>}
      </div>
      {confirming && (
        <Confirm title="Remove your Groq key?" body="If FlatCode came with a key, it goes back to that one. Otherwise the agent cannot run until you add a key again." action="Remove key" onClose={() => setConfirming(false)} onConfirm={() => void attempt(clearKey)} />
      )}
    </div>
  )
}

function NumberInput({ label, value, min, max, onSave }: { label: string; value: number; min: number; max: number; onSave: (value: number) => void }) {
  return (
    <input
      key={value}
      aria-label={label}
      type="number"
      min={min}
      max={max}
      defaultValue={value}
      className={`${inputClass} tabular`}
      onKeyDown={(event) => event.key === 'Enter' && event.currentTarget.blur()}
      onBlur={(event) => {
        const next = Math.round(Number(event.target.value))
        const valid = Number.isFinite(next) && event.target.value !== '' ? Math.min(max, Math.max(min, next)) : value
        event.target.value = String(valid)
        if (valid !== value) onSave(valid)
      }}
    />
  )
}

function AgentTab() {
  const settings = useApp((state) => state.settings)
  const windows = useApp((state) => state.info?.platform === 'win32')
  return (
    <div>
      <Row title="Permissions for new chats" description={MODES[settings.defaultMode].description}>
        <Select label="Permissions for new chats" value={settings.defaultMode} options={Object.entries(MODES).map(([value, { label, description }]) => ({ value, label, description }))} onChange={(value) => save({ defaultMode: value as PermissionMode })} />
      </Row>
      <Row title="Step limit" description="The agent pauses after this many steps and asks to continue.">
        <NumberInput label="Step limit" value={settings.stepLimit} min={1} max={500} onSave={(stepLimit) => save({ stepLimit })} />
      </Row>
      <Row title="Command timeout, in seconds" description="Commands that run longer are stopped, except background ones.">
        <NumberInput label="Command timeout in seconds" value={settings.commandTimeoutSec} min={5} max={3600} onSave={(commandTimeoutSec) => save({ commandTimeoutSec })} />
      </Row>
      <Row title="Web search" description="Groq browser search uses your Groq tokens.">
        <Select
          label="Web search"
          value={settings.searchProvider}
          options={[
            { value: 'auto', label: 'Automatic', description: 'DuckDuckGo first, then Groq if that fails' },
            { value: 'duckduckgo', label: 'DuckDuckGo' },
            { value: 'groq', label: 'Groq browser search' }
          ]}
          onChange={(value) => save({ searchProvider: value as SearchProvider })}
        />
      </Row>
      {windows && (
        <Row title="Shell" description="Used for the agent's commands and new terminals. If it is not installed, the automatic choice is used.">
          <Select
            label="Shell"
            value={settings.shell}
            options={[
              { value: 'auto', label: 'Automatic', description: 'Git Bash if installed, then PowerShell' },
              { value: 'bash', label: 'Git Bash' },
              { value: 'pwsh', label: 'PowerShell 7' },
              { value: 'powershell', label: 'Windows PowerShell' },
              { value: 'cmd', label: 'Command Prompt' }
            ]}
            onChange={(value) => save({ shell: value as ShellChoice })}
          />
        </Row>
      )}
    </div>
  )
}

function AppearanceTab() {
  const theme = useApp((state) => state.settings.theme)
  return (
    <Row title="Theme">
      <Select
        label="Theme"
        value={theme}
        options={[
          { value: 'system', label: 'Match system' },
          { value: 'dark', label: 'Dark' },
          { value: 'light', label: 'Light' }
        ]}
        onChange={(value) => save({ theme: value as Theme })}
      />
    </Row>
  )
}

function ShortcutsTab() {
  return (
    <dl>
      {SHORTCUTS.map(([keys, label]) => (
        <div key={keys} className="flex items-center justify-between border-b border-line py-2.5 first:pt-0 last:border-0">
          <dt>{label}</dt>
          <dd>
            <Kbd>{keys}</Kbd>
          </dd>
        </div>
      ))}
    </dl>
  )
}
