import { ArrowLeft, Pencil, Plug, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { useState } from 'react'
import { MCP_MAX_ENABLED, type McpSecretEntry, type McpServerInput, type McpServerView, type McpTestResult, type McpToolInfo } from '@shared/types'
import { api, messageOf } from '../lib/api'
import { attempt, useApp } from '../lib/store'
import { ConnectService, ServiceCards } from './ConnectService'
import { Button, Confirm, cx, Field, IconButton, inputClass, Spinner, Toggle } from './ui'

const STATUS = {
  off: { label: 'Off', dot: 'bg-ink-3' },
  connecting: { label: 'Connecting', dot: '' },
  connected: { label: 'Connected', dot: 'bg-good' },
  error: { label: 'Error', dot: 'bg-bad' }
}

export function Connectors() {
  const servers = useApp((state) => state.connectors)
  const connecting = useApp((state) => state.connecting)
  const [editing, setEditing] = useState<McpServerView | 'new' | null>(null)
  const enabled = servers.filter((server) => server.enabled).length
  const full = enabled >= MCP_MAX_ENABLED

  if (connecting) return <ConnectService key={connecting} service={connecting} />
  if (editing) return <ConnectorForm server={editing === 'new' ? null : editing} full={full} onDone={() => setEditing(null)} />
  return (
    <div>
      <div className="flex items-start gap-3">
        <p className="flex-1 text-ink-2">Connectors are MCP servers that give the agent extra tools, such as your issue tracker or a database.</p>
        <Button icon={Plus} onClick={() => setEditing('new')}>
          Add connector
        </Button>
      </div>
      <ServiceCards />
      <div className="mt-4 mb-2 flex items-center gap-2 text-ink-3">
        <span className="tabular" data-testid="connector-count">
          {enabled} of {MCP_MAX_ENABLED} on
        </span>
        {full && <span className="text-warn">Turn one off to use another.</span>}
      </div>
      {servers.length === 0 ? (
        <div className="flex flex-col items-center rounded-lg border border-dashed border-line-strong px-6 py-7 text-center">
          <Plug size={20} strokeWidth={1.5} className="mb-2 text-ink-3" aria-hidden />
          <p className="font-medium">No connectors yet</p>
          <p className="text-ink-3">Connect a service above, or add any other MCP server.</p>
        </div>
      ) : (
        <ul className="flex flex-col divide-y divide-line rounded-lg border border-line">
          {servers.map((server) => (
            <Row key={server.id} server={server} full={full} onEdit={() => setEditing(server)} />
          ))}
        </ul>
      )}
    </div>
  )
}

function Row({ server, full, onEdit }: { server: McpServerView; full: boolean; onEdit: () => void }) {
  const [open, setOpen] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const status = STATUS[server.status]
  const blocked = full && !server.enabled
  const target = server.transport.type === 'stdio' ? [server.transport.command, ...server.transport.args].join(' ') : server.transport.url
  return (
    <li className="px-3.5 py-3">
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate font-medium">{server.name}</span>
            <span className="flex shrink-0 items-center gap-1.5 text-xs text-ink-3">
              {server.status === 'connecting' ? <Spinner size={9} /> : <span className={cx('size-1.5 rounded-full', status.dot)} />}
              {status.label}
            </span>
            {server.tools.length > 0 && (
              <button type="button" aria-expanded={open} className="shrink-0 text-xs text-accent hover:underline" onClick={() => setOpen(!open)}>
                {server.tools.length} {server.tools.length === 1 ? 'tool' : 'tools'}
              </button>
            )}
          </div>
          <p className="truncate font-mono text-xs text-ink-3" title={target}>{target}</p>
        </div>
        {server.enabled && server.status !== 'connecting' && (
          <IconButton icon={RefreshCw} size={14} label={`Reconnect ${server.name}`} onClick={() => void attempt(() => api('mcp:reconnect', { id: server.id }))} />
        )}
        <IconButton icon={Pencil} size={14} label={`Edit ${server.name}`} onClick={onEdit} />
        <IconButton icon={Trash2} size={14} label={`Remove ${server.name}`} onClick={() => setConfirming(true)} />
        <Toggle
          checked={server.enabled}
          disabled={blocked}
          title={blocked ? `Up to ${MCP_MAX_ENABLED} connectors can be on` : undefined}
          label={`${server.name} on or off`}
          onChange={(enabled) => void attempt(() => api('mcp:set-enabled', { id: server.id, enabled }))}
        />
      </div>
      {server.error && <p className="selectable mt-2 rounded-md bg-bad-soft px-2.5 py-1.5 break-words whitespace-pre-wrap">{server.error}</p>}
      {open && <ToolList tools={server.tools} />}
      {confirming && (
        <Confirm
          title={`Remove ${server.name}?`}
          body="Its settings and saved secrets are deleted from this computer."
          action="Remove"
          onClose={() => setConfirming(false)}
          onConfirm={() => void attempt(() => api('mcp:remove', { id: server.id }))}
        />
      )}
    </li>
  )
}

function ToolList({ tools }: { tools: McpToolInfo[] }) {
  if (tools.length === 0) return <p className="mt-2 text-ink-3">This server offers no tools.</p>
  return (
    <ul className="mt-2 flex max-h-52 flex-col gap-1.5 overflow-y-auto rounded-md bg-raised px-2.5 py-2">
      {tools.map((tool) => (
        <li key={tool.name}>
          <span className="font-mono text-xs">{tool.name}</span>
          {tool.description && <span className="line-clamp-2 text-xs text-ink-3">{tool.description}</span>}
        </li>
      ))}
    </ul>
  )
}

interface Pair extends McpSecretEntry {
  key: number
  /** Has a stored value that the user has not replaced. */
  stored: boolean
}
let pairKey = 0
const toPairs = (entries: McpSecretEntry[]): Pair[] => entries.map((entry) => ({ ...entry, key: ++pairKey, stored: true }))

/** Splits on spaces but keeps quoted parts together. */
export function splitArgs(text: string): string[] {
  return [...text.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3] ?? '')
}
const joinArgs = (args: string[]): string => args.map((arg) => (/\s|^$/.test(arg) ? `"${arg}"` : arg)).join(' ')

function ConnectorForm({ server, full, onDone }: { server: McpServerView | null; full: boolean; onDone: () => void }) {
  const transport = server?.transport
  const [name, setName] = useState(server?.name ?? '')
  const [type, setType] = useState<'stdio' | 'http'>(transport?.type ?? 'stdio')
  const [command, setCommand] = useState(transport?.type === 'stdio' ? transport.command : '')
  const [args, setArgs] = useState(transport?.type === 'stdio' ? joinArgs(transport.args) : '')
  const [url, setUrl] = useState(transport?.type === 'http' ? transport.url : '')
  const [env, setEnv] = useState<Pair[]>(() => (transport?.type === 'stdio' ? toPairs(transport.env) : []))
  const [headers, setHeaders] = useState<Pair[]>(() => (transport?.type === 'http' ? toPairs(transport.headers) : []))
  const [busy, setBusy] = useState<'test' | 'save' | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [result, setResult] = useState<McpTestResult | null>(null)
  const canEnable = server?.enabled || !full

  const build = (): McpServerInput => {
    const entries = (pairs: Pair[]): McpSecretEntry[] => pairs.filter((pair) => pair.name.trim()).map((pair) => ({ name: pair.name.trim(), value: pair.value }))
    return {
      name: name.trim(),
      enabled: server ? server.enabled : canEnable,
      transport:
        type === 'stdio'
          ? { type, command: command.trim(), args: splitArgs(args), env: entries(env) }
          : { type, url: url.trim(), headers: entries(headers) }
    }
  }
  const act = async (kind: 'test' | 'save'): Promise<void> => {
    setBusy(kind)
    setError(null)
    setResult(null)
    try {
      const input = { id: server?.id ?? null, server: build() }
      if (kind === 'test') setResult(await api('mcp:test', input))
      else {
        await api('mcp:save', input)
        onDone()
      }
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(null)
    }
  }
  const ready = name.trim() !== '' && (type === 'stdio' ? command.trim() !== '' : url.trim() !== '')

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (ready) void act('save')
      }}
    >
      <button type="button" onClick={onDone} className="flex items-center gap-1.5 self-start text-ink-3 hover:text-ink">
        <ArrowLeft size={14} aria-hidden /> All connectors
      </button>
      <h3 className="text-base font-semibold">{server ? `Edit ${server.name}` : 'Add connector'}</h3>
      <Field label="Name">{(id) => <input id={id} autoFocus className={inputClass} value={name} maxLength={60} placeholder="GitHub" onChange={(event) => setName(event.target.value)} />}</Field>
      <div role="radiogroup" aria-label="Connection type" className="grid grid-cols-2 gap-2">
        {(
          [
            ['stdio', 'Local command', 'Starts a program on this computer (stdio)'],
            ['http', 'Web address', 'Connects to a server (Streamable HTTP)']
          ] as const
        ).map(([value, label, description]) => (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={type === value}
            onClick={() => setType(value)}
            className={cx('rounded-lg border px-3 py-2 text-left', type === value ? 'border-accent bg-accent-soft' : 'border-line-strong hover:bg-hover')}
          >
            <span className="block font-medium">{label}</span>
            <span className="block text-xs text-ink-3">{description}</span>
          </button>
        ))}
      </div>
      {type === 'stdio' ? (
        <>
          <Field label="Command">{(id) => <input id={id} className={`${inputClass} font-mono`} value={command} spellCheck={false} placeholder="npx" onChange={(event) => setCommand(event.target.value)} />}</Field>
          <Field label="Arguments" hint="Separated by spaces. Put quotes around values that contain spaces.">
            {(id) => <input id={id} className={`${inputClass} font-mono`} value={args} spellCheck={false} placeholder="-y @modelcontextprotocol/server-everything" onChange={(event) => setArgs(event.target.value)} />}
          </Field>
          <Pairs label="Environment variables" addLabel="Add variable" pairs={env} onChange={setEnv} placeholder="API_TOKEN" />
        </>
      ) : (
        <>
          <Field label="URL">{(id) => <input id={id} className={`${inputClass} font-mono`} value={url} spellCheck={false} placeholder="https://example.com/mcp" onChange={(event) => setUrl(event.target.value)} />}</Field>
          <Pairs label="Headers" addLabel="Add header" pairs={headers} onChange={setHeaders} placeholder="Authorization" />
        </>
      )}
      {!canEnable && <p className="text-warn">{MCP_MAX_ENABLED} connectors are already on, so this one will be saved turned off.</p>}
      {error && <p role="alert" className="rounded-md bg-bad-soft px-2.5 py-2 whitespace-pre-wrap">{error}</p>}
      {result && !result.ok && <p role="alert" className="selectable rounded-md bg-bad-soft px-2.5 py-2 break-words whitespace-pre-wrap">Connection failed. {result.error}</p>}
      {result?.ok && (
        <div className="rounded-md bg-good-soft px-2.5 py-2">
          <p className="font-medium text-good">
            Connected. {result.tools.length} {result.tools.length === 1 ? 'tool' : 'tools'} available.
          </p>
          {result.tools.length > 0 && <ToolList tools={result.tools} />}
        </div>
      )}
      <div className="flex justify-end gap-2">
        <Button busy={busy === 'test'} disabled={!ready || busy !== null} onClick={() => void act('test')}>
          Test connection
        </Button>
        <Button type="submit" variant="primary" busy={busy === 'save'} disabled={!ready || busy !== null}>
          Save
        </Button>
      </div>
    </form>
  )
}

function Pairs({ label, addLabel, pairs, onChange, placeholder }: { label: string; addLabel: string; pairs: Pair[]; onChange: (pairs: Pair[]) => void; placeholder: string }) {
  const update = (key: number, patch: Partial<Pair>): void => onChange(pairs.map((pair) => (pair.key === key ? { ...pair, ...patch } : pair)))
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className="mb-1.5 font-medium">{label}</legend>
      {pairs.map((pair) => (
        <div key={pair.key} className="flex gap-2">
          <input aria-label={`${label} name`} className={`${inputClass} font-mono`} value={pair.name} spellCheck={false} readOnly={pair.stored} placeholder={placeholder} onChange={(event) => update(pair.key, { name: event.target.value })} />
          <input
            aria-label={`Value for ${pair.name || 'new entry'}`}
            type="password"
            autoComplete="off"
            className={`${inputClass} font-mono`}
            value={pair.value ?? ''}
            placeholder={pair.stored ? 'Saved. Type to replace.' : 'Value'}
            onChange={(event) => update(pair.key, { value: event.target.value || (pair.stored ? null : '') })}
          />
          <IconButton icon={X} label="Remove" className="mt-0.5" onClick={() => onChange(pairs.filter((other) => other.key !== pair.key))} />
        </div>
      ))}
      <Button variant="ghost" icon={Plus} className="self-start" onClick={() => onChange([...pairs, { key: ++pairKey, name: '', value: '', stored: false }])}>
        {addLabel}
      </Button>
      <p className="text-ink-3">Values are encrypted on this computer.</p>
    </fieldset>
  )
}
