import {
  Ban,
  Check,
  ChevronRight,
  CircleAlert,
  FilePen,
  FilePlus2,
  FileText,
  Folder,
  Globe,
  ListTodo,
  Plug,
  Search,
  SquareTerminal,
  type LucideIcon
} from 'lucide-react'
import { memo, useEffect, useRef, useState, type ReactNode } from 'react'
import type { ToolItem } from '@shared/types'
import { duration } from '../lib/format'
import { answerApproval, showPanel } from '../lib/store'
import { ChangeCount, InlineDiff } from './InlineDiff'
import { CopyButton, ExternalLink } from './Markdown'
import { Button, cx, Kbd, Spinner } from './ui'

const TOOLS: Record<string, { icon: LucideIcon; verb: string }> = {
  read_file: { icon: FileText, verb: 'Read' },
  write_file: { icon: FilePlus2, verb: 'Write' },
  edit_file: { icon: FilePen, verb: 'Edit' },
  list_folder: { icon: Folder, verb: 'List' },
  glob: { icon: Search, verb: 'Find files' },
  grep: { icon: Search, verb: 'Search' },
  run_command: { icon: SquareTerminal, verb: 'Run' },
  command_output: { icon: SquareTerminal, verb: 'Read output' },
  stop_command: { icon: Ban, verb: 'Stop process' },
  web_search: { icon: Globe, verb: 'Search the web' },
  web_fetch: { icon: Globe, verb: 'Open page' },
  update_todos: { icon: ListTodo, verb: 'Update plan' },
  load_connector_tools: { icon: Plug, verb: 'Load tools' }
}

function StatusMark({ item }: { item: ToolItem }) {
  switch (item.status) {
    case 'pending':
    case 'running':
      return <Spinner size={12} />
    case 'awaiting':
      return <span className="rounded-full bg-warn-soft px-2 text-xs font-medium text-warn">Needs approval</span>
    case 'done':
      return <Check size={14} className="text-good" aria-label="Done" />
    case 'error':
      return <CircleAlert size={14} className="text-bad" aria-label="Failed" />
    case 'denied':
      return <span className="text-xs text-ink-3">Rejected</span>
    case 'cancelled':
      return <span className="text-xs text-ink-3">Cancelled</span>
  }
}

function Output({ text, live }: { text: string; live: boolean }) {
  const box = useRef<HTMLPreElement>(null)
  useEffect(() => {
    if (live && box.current) box.current.scrollTop = box.current.scrollHeight
  }, [text, live])
  return (
    <pre ref={box} className="code selectable max-h-72 overflow-auto px-3 py-2 break-words whitespace-pre-wrap text-ink-2">
      {text}
    </pre>
  )
}

/** The model's copy is wrapped in tags that mark it as data. People do not need to see those. */
function withoutTags(text: string): string {
  return text.replace(/^<(untrusted-[0-9a-f]+) source="[^"]*">\n([\s\S]*)\n<\/\1>\nThe block above[^\n]*$/, '$2')
}

function Body({ item }: { item: ToolItem }) {
  const { display } = item
  const live = item.status === 'running'
  const output = withoutTags(item.output)
  const problem = item.status === 'error' || item.status === 'cancelled'
  if (display.type === 'diff') {
    return (
      <>
        <InlineDiff before={display.before} after={display.after} />
        {problem && output && <Output text={output} live={false} />}
      </>
    )
  }
  if (display.type === 'command') {
    return (
      <>
        <div className="flex items-start gap-2 px-3 py-2">
          <pre className="code selectable min-w-0 flex-1 break-words whitespace-pre-wrap">
            <span className="text-ink-3 select-none">$ </span>
            {display.command}
          </pre>
          {display.cwd !== '.' && <span className="shrink-0 font-mono text-xs text-ink-3">in {display.cwd}</span>}
        </div>
        {output && (
          <div className="border-t border-line">
            <Output text={output} live={live} />
          </div>
        )}
      </>
    )
  }
  if (display.type === 'sources' && display.sources.length > 0) {
    return (
      <ul className="flex flex-col gap-2 px-3 py-2.5">
        {display.sources.map((source) => (
          <li key={source.url} className="min-w-0">
            <ExternalLink href={source.url} className="block truncate font-medium text-accent hover:underline">
              {source.title}
            </ExternalLink>
            <span className="block truncate text-xs text-ink-3">{source.url}</span>
            {source.snippet && <span className="selectable line-clamp-2 text-ink-2">{source.snippet}</span>}
          </li>
        ))}
        {display.provider && <li className="text-xs text-ink-3">Results from {display.provider}</li>}
        {problem && output && <li className="selectable text-bad">{output}</li>}
      </ul>
    )
  }
  return output ? <Output text={output} live={live} /> : null
}

function Approval({ item }: { item: ToolItem }) {
  const approval = item.approval
  const accept = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    accept.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  }, [])
  if (!approval) return null
  const verb = { diff: 'Accept', command: 'Run', sources: 'Allow', todos: 'Allow', text: 'Allow' }[item.display.type]
  const [first, ...rest] = approval.reason.split('\n')
  return (
    <div className="border-t border-line bg-warn-soft/40 px-3 py-2.5" data-approval={approval.id}>
      <p className="text-ink-2">{first}</p>
      {rest.length > 0 && <pre className="code selectable mt-1.5 max-h-48 overflow-auto whitespace-pre-wrap">{rest.join('\n')}</pre>}
      <div className="mt-2.5 flex flex-wrap items-center gap-2">
        <Button ref={accept} variant="primary" onClick={() => void answerApproval(approval.id, 'once')}>
          {verb}
        </Button>
        <Button onClick={() => void answerApproval(approval.id, 'deny')}>Reject</Button>
        {approval.rememberLabel && (
          <Button variant="ghost" className="min-w-0 max-w-full shrink" onClick={() => void answerApproval(approval.id, 'remember')}>
            <span className="truncate">{approval.rememberLabel}</span>
          </Button>
        )}
        <span className="ml-auto flex items-center gap-1.5 text-xs text-ink-3">
          <Kbd>Ctrl+Enter</Kbd> to {verb.toLowerCase()}
        </span>
      </div>
    </div>
  )
}

export const ToolCard = memo(function ToolCard({ item }: { item: ToolItem }) {
  const meta = TOOLS[item.name] ?? { icon: item.name.startsWith('mcp__') ? Plug : SquareTerminal, verb: '' }
  const { display } = item
  const isDiff = display.type === 'diff'
  const [choice, setChoice] = useState<boolean | null>(null)
  // Things worth watching open themselves; a click always wins.
  const auto = item.status === 'awaiting' || (item.status === 'running' && display.type === 'command') || (isDiff && item.status === 'done')
  const open = choice ?? auto
  const hasBody = isDiff || display.type === 'command' || item.output !== '' || (display.type === 'sources' && display.sources.length > 0)
  const verb = isDiff && item.name === 'write_file' ? (display.isNew ? 'Create' : 'Replace') : meta.verb
  let detail: ReactNode = null
  if (isDiff) detail = <ChangeCount before={display.before} after={display.after} />
  else if (display.type === 'command' && display.exitCode) detail = <span className="shrink-0 text-xs text-bad">exit {display.exitCode}</span>
  else if (display.type === 'command' && display.processId && display.exitCode === null) {
    detail = <span className="shrink-0 text-xs text-ink-3">background</span>
  }

  return (
    <div className={cx('overflow-hidden rounded-lg border bg-raised', item.status === 'awaiting' ? 'border-warn/50' : 'border-line')} data-tool={item.name} data-status={item.status}>
      <div className="flex h-9 items-center gap-1 pr-2">
        <button
          type="button"
          aria-expanded={open}
          disabled={!hasBody}
          onClick={() => setChoice(!open)}
          className="flex h-full min-w-0 flex-1 items-center gap-2 pl-2.5 text-left -outline-offset-2"
        >
          <ChevronRight size={13} className={cx('shrink-0 text-ink-3 transition-transform', open && 'rotate-90', !hasBody && 'opacity-0')} aria-hidden />
          <meta.icon size={14} strokeWidth={1.75} className="shrink-0 text-ink-2" aria-hidden />
          <span className="shrink-0 font-medium">{verb || item.title || item.name}</span>
          {verb && <span className="truncate font-mono text-xs text-ink-2">{item.title}</span>}
          {detail}
        </button>
        {isDiff && (
          <button
            type="button"
            className="h-6 shrink-0 rounded-sm px-1.5 text-xs text-ink-3 hover:bg-hover hover:text-ink"
            onClick={() => showPanel('changes', { openDiff: { path: display.path, before: display.before, after: display.after } })}
          >
            Open diff
          </button>
        )}
        {!isDiff && open && item.output && <CopyButton getText={() => withoutTags(item.output)} />}
        {item.endedAt && display.type === 'command' && <span className="tabular text-xs text-ink-3">{duration(item.endedAt - item.at)}</span>}
        <StatusMark item={item} />
      </div>
      {open && hasBody && (
        <div className="border-t border-line bg-surface">
          <Body item={item} />
        </div>
      )}
      {item.status === 'awaiting' && <Approval item={item} />}
    </div>
  )
})
