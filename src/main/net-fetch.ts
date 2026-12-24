import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { net } from 'electron'
import type { FetchLike } from './groq/client'
import { AbortError } from './util'

/**
 * Fetch over Chromium's network stack, so system proxies and certificates work. Electron's own
 * net.fetch follows redirects without saying so and fails on `redirect: 'manual'`; this one answers
 * with the 3xx response, as the standard says, so the caller can decide whether to go there.
 */
export const netFetch: FetchLike = (url, init) => {
  if (init?.redirect !== 'manual' || init.body) return net.fetch(url, init)
  return new Promise((resolve, reject) => {
    const { signal } = init
    if (signal?.aborted) return reject(new AbortError())
    const request = net.request({ url, method: init.method ?? 'GET', redirect: 'manual', credentials: 'omit' })
    for (const [name, value] of new Headers(init.headers)) request.setHeader(name, value)
    signal?.addEventListener('abort', () => {
      request.abort()
      reject(signal.reason instanceof Error ? signal.reason : new AbortError())
    })
    request.on('redirect', (status, _method, location) => {
      resolve(new Response(null, { status, headers: { location } }))
      request.abort()
    })
    request.on('response', (message) => {
      const headers = new Headers()
      for (const [name, value] of Object.entries(message.headers)) {
        for (const part of [value].flat()) headers.append(name, part)
      }
      const empty = [204, 205, 304].includes(message.statusCode)
      const body = empty ? null : (Readable.toWeb(message as unknown as Readable) as ReadableStream<Uint8Array>)
      resolve(new Response(body as BodyInit | null, { status: message.statusCode, headers }))
    })
    request.on('error', reject)
    request.end()
  })
}
