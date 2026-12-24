import { Readability } from '@mozilla/readability'
import { parseHTML } from 'linkedom'
import TurndownService from 'turndown'
import type { FetchLike } from '../groq/client'
import { ToolInputError } from '../tools/types'

const MAX_BYTES = 5 * 1024 * 1024
const MAX_REDIRECTS = 5

export interface FetchedPage {
  url: string
  title: string
  text: string
}

export function parseWebUrl(input: string): URL {
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new ToolInputError('Give a full URL, starting with https://.')
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new ToolInputError('Only http and https URLs can be fetched.')
  }
  // Cloud metadata services hand out credentials to anything that asks.
  if (/^(169\.254\.|\[fe80:|\[fd00:ec2::254\]|metadata\.google\.internal$)/i.test(url.hostname)) {
    throw new ToolInputError('That address is not allowed.')
  }
  return url
}

/** http to https and with or without www. still count as the same site. */
function sameSite(a: URL, b: URL): boolean {
  const name = (url: URL): string => url.hostname.replace(/^www\./, '')
  const port = (url: URL): string => url.port || 'default'
  return name(a) === name(b) && port(a) === port(b)
}

/** Follows redirects within the approved site only. Any other address needs its own approval. */
async function follow(fetchFn: FetchLike, start: URL, signal: AbortSignal): Promise<{ url: URL; response: Response }> {
  let url = start
  for (let i = 0; i <= MAX_REDIRECTS; i++) {
    const response = await fetchFn(url.href, {
      signal,
      redirect: 'manual',
      credentials: 'omit',
      headers: { 'User-Agent': 'FlatCode', Accept: 'text/html,text/markdown,application/json,text/*;q=0.9,*/*;q=0.1' }
    })
    const location = response.headers.get('location')
    if (response.status < 300 || response.status >= 400 || !location) return { url, response }
    await response.body?.cancel()
    if (!URL.canParse(location, url.href)) throw new Error(`${url.hostname} redirects to an address that is not valid`)
    const next = parseWebUrl(new URL(location, url.href).href)
    if (!sameSite(url, next)) {
      throw new ToolInputError(`${url.href} redirects to another site: ${next.href} To read it, fetch that address.`)
    }
    url = next
  }
  throw new Error(`${start.hostname} redirected too many times`)
}

export async function fetchPage(fetchFn: FetchLike, start: URL, signal: AbortSignal): Promise<FetchedPage> {
  const limited = AbortSignal.any([signal, AbortSignal.timeout(30_000)])
  const { url, response } = await follow(fetchFn, start, limited)
  if (!response.ok) throw new Error(`${url.hostname} answered with status ${response.status}`)
  const finalUrl = url.href
  const type = (response.headers.get('content-type') ?? 'text/plain').toLowerCase()
  if (!/^(text\/|application\/(json|xml|xhtml|javascript|[\w.-]+\+(json|xml)))/.test(type)) {
    await response.body?.cancel()
    throw new Error(`${finalUrl} is ${type.split(';')[0]}, which cannot be read as text`)
  }
  const body = await readLimited(response)
  if (!/html/.test(type)) return { url: finalUrl, title: finalUrl, text: body }
  return { url: finalUrl, ...htmlToMarkdown(body) }
}

async function readLimited(response: Response): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const parts: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
    if (size > MAX_BYTES) {
      await reader.cancel()
      break
    }
  }
  return Buffer.concat(parts).toString('utf8')
}

/** HTML may leave out <html>, <head> and <body>. Browsers add them; the parser used here does not. */
function withBody(html: string): string {
  if (/<body[\s>]/i.test(html)) return html
  const title = /<title[^>]*>[\s\S]*?<\/title>/i.exec(html)?.[0] ?? ''
  const rest = html.replace(title, '').replace(/<!doctype[^>]*>|<\/?(html|head)(\s[^>]*)?>/gi, '')
  return `<html><head>${title}</head><body>${rest}</body></html>`
}

export function htmlToMarkdown(source: string): { title: string; text: string } {
  const html = withBody(source)
  const { document } = parseHTML(html)
  const title = (document.querySelector('title')?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const fallback = parseHTML(html).document
  for (const node of fallback.querySelectorAll('script, style, noscript, svg, iframe, template, nav, footer')) node.remove()
  const plain = fallback.body?.innerHTML || fallback.documentElement?.innerHTML || ''

  let article: string | null = null
  try {
    article = new Readability(document as unknown as Document).parse()?.content ?? null
  } catch {
    // Not an article; use the cleaned page.
  }
  const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-' })
  turndown.remove(['script', 'style', 'img' as never])
  let text = turndown.turndown(article ?? plain)
  // Readability sometimes keeps one paragraph of an index page; prefer the full page then.
  if (article && text.length < 400) text = turndown.turndown(plain)
  return { title: title || 'Untitled', text: text.replace(/\n{3,}/g, '\n\n').trim() }
}
