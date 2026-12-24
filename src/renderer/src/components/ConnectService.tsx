import { ArrowLeft } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { serviceOf, type ConnectRequest, type ServiceId } from '@shared/types'
import { api, messageOf } from '../lib/api'
import { openSettings, toast, useApp } from '../lib/store'
import { ExternalLink } from './Markdown'
import { ServiceLogo } from './ServiceLogo'
import { Button, Field, inputClass } from './ui'

export const SERVICES: { id: ServiceId; name: string; description: string }[] = [
  { id: 'github', name: 'GitHub', description: 'Repositories, issues, pull requests and Actions' },
  { id: 'roblox', name: 'Roblox Studio', description: 'Scripts, objects and playtests in your open game' }
]

/** Opens GitHub's form with everything filled in except which repositories to allow. */
const TOKEN_URL = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams({
  name: 'FlatCode',
  description: 'Lets the FlatCode agent work with your repositories',
  expires_in: '90',
  contents: 'write',
  issues: 'write',
  pull_requests: 'write',
  actions: 'write'
}).toString()}`

/** Services the user has no connector for yet. */
export function useMissingServices(): typeof SERVICES {
  const connectors = useApp((state) => state.connectors)
  return SERVICES.filter(({ id }) => !connectors.some((server) => serviceOf(server.transport) === id))
}

export function ServiceCards() {
  const missing = useMissingServices()
  if (missing.length === 0) return null
  return (
    <ul className="mt-4 grid grid-cols-2 gap-2.5">
      {missing.map(({ id, name, description }) => (
        <li key={id} className="flex flex-col rounded-lg border border-line p-3.5">
          <div className="flex items-center gap-2">
            <ServiceLogo service={id} />
            <span className="font-medium">{name}</span>
          </div>
          <p className="mt-1 mb-3 flex-1 text-ink-3">{description}</p>
          <Button className="self-start" onClick={() => openSettings('connectors', id)}>
            Connect {name}
          </Button>
        </li>
      ))}
    </ul>
  )
}

export function ConnectService({ service }: { service: ServiceId }) {
  const [token, setToken] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const name = SERVICES.find(({ id }) => id === service)?.name ?? ''
  const done = (): void => openSettings('connectors')

  const connect = async (request: ConnectRequest): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const { server, account } = await api('mcp:connect-service', request)
      toast(account ? `${server.name} is connected as ${account}.` : `${server.name} is connected.`)
      done()
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        if (service === 'roblox') void connect({ service })
        else if (token.trim()) void connect({ service, token: token.trim() })
      }}
    >
      <button type="button" onClick={done} className="flex items-center gap-1.5 self-start text-ink-3 hover:text-ink">
        <ArrowLeft size={14} aria-hidden /> All connectors
      </button>
      <h3 className="flex items-center gap-2 text-base font-semibold">
        <ServiceLogo service={service} /> Connect {name}
      </h3>
      {service === 'github' ? (
        <>
          <Steps>
            <li>
              <ExternalLink href={TOKEN_URL} className="text-accent hover:underline">
                Create a token on GitHub
              </ExternalLink>
              . The permissions are already filled in.
            </li>
            <li>
              Under <b className="font-medium text-ink">Repository access</b>, choose the repositories the agent may use, then generate the token.
            </li>
            <li>Copy the token and paste it here.</li>
          </Steps>
          <Field label="GitHub token" hint="It is encrypted on this computer and sent only to GitHub.">
            {(id) => (
              <input
                id={id}
                type="password"
                autoComplete="off"
                autoFocus
                spellCheck={false}
                placeholder="github_pat_..."
                className={`${inputClass} font-mono`}
                value={token}
                onChange={(event) => setToken(event.target.value)}
              />
            )}
          </Field>
        </>
      ) : (
        <>
          <Steps>
            <li>Open your game in Roblox Studio, on this computer.</li>
            <li>
              In Studio, open <b className="font-medium text-ink">Assistant</b>, then its <b className="font-medium text-ink">...</b> menu and{' '}
              <b className="font-medium text-ink">Manage MCP Servers</b>.
            </li>
            <li>
              Turn on <b className="font-medium text-ink">Enable Studio as MCP server</b>, then connect here.
            </li>
          </Steps>
          <p className="text-ink-3">The agent can then read and change any place you can open in Studio, so save a version you can go back to.</p>
        </>
      )}
      {error && (
        <p role="alert" className="selectable rounded-md bg-bad-soft px-2.5 py-2 break-words whitespace-pre-wrap">
          {error}
        </p>
      )}
      <div className="flex justify-end">
        <Button type="submit" variant="primary" busy={busy} disabled={busy || (service === 'github' && !token.trim())}>
          Connect
        </Button>
      </div>
    </form>
  )
}

function Steps({ children }: { children: ReactNode }) {
  return <ol className="flex list-decimal flex-col gap-1.5 pl-5 text-ink-2 marker:text-ink-3">{children}</ol>
}
