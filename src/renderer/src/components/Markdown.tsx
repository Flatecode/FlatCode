import { Check, Copy } from 'lucide-react'
import { isValidElement, memo, useRef, useState, type ReactNode } from 'react'
import ReactMarkdown, { type Components } from 'react-markdown'
import rehypeHighlight from 'rehype-highlight'
import remarkGfm from 'remark-gfm'
import { attempt } from '../lib/store'
import { api } from '../lib/api'

export function ExternalLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <a
      href={href}
      title={href}
      className={className}
      onClick={(event) => {
        event.preventDefault()
        void attempt(() => api('app:open-external', { url: href }))
      }}
    >
      {children}
    </a>
  )
}

export function CopyButton({ getText, label = 'Copy' }: { getText: () => string; label?: string }) {
  const [copied, setCopied] = useState(false)
  const copy = async (): Promise<void> => {
    await attempt(() => navigator.clipboard.writeText(getText()))
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  const Icon = copied ? Check : Copy
  return (
    <button
      type="button"
      onClick={() => void copy()}
      className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs text-ink-3 hover:bg-hover hover:text-ink"
    >
      <Icon size={12} aria-hidden /> {copied ? 'Copied' : label}
    </button>
  )
}

function CodeBlock({ children }: { children?: ReactNode }) {
  const pre = useRef<HTMLPreElement>(null)
  const className = isValidElement<{ className?: string }>(children) ? (children.props.className ?? '') : ''
  const language = /language-([\w+#-]+)/.exec(className)?.[1] ?? 'text'
  return (
    <div className="overflow-hidden rounded-lg border border-line bg-raised">
      <div className="flex h-8 items-center justify-between border-b border-line pr-1 pl-3 text-xs text-ink-3">
        <span>{language}</span>
        <CopyButton getText={() => pre.current?.textContent?.replace(/\n$/, '') ?? ''} />
      </div>
      <pre ref={pre} className="code overflow-x-auto px-3 py-2.5">
        {children}
      </pre>
    </div>
  )
}

const COMPONENTS: Components = {
  pre: CodeBlock,
  a: ({ href, children }) => (href && /^https?:\/\//.test(href) ? <ExternalLink href={href}>{children}</ExternalLink> : <span>{children}</span>),
  // Remote images are never loaded: a crafted URL could leak data. Show a link instead.
  img: ({ src, alt }) =>
    typeof src === 'string' && /^https?:\/\//.test(src) ? <ExternalLink href={src}>{alt || src}</ExternalLink> : <span>{alt}</span>,
  table: ({ children }) => (
    <div className="table-wrap">
      <table>{children}</table>
    </div>
  )
}

export const Markdown = memo(function Markdown({ text }: { text: string }) {
  return (
    <div className="prose selectable">
      <ReactMarkdown remarkPlugins={[remarkGfm]} rehypePlugins={[[rehypeHighlight, { detect: false }]]} components={COMPONENTS}>
        {text}
      </ReactMarkdown>
    </div>
  )
})
