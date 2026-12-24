/** Text plus what is needed to write it back without changing its encoding or line endings. */
export interface TextFile {
  /** Contents with LF line endings and no byte-order mark. */
  text: string
  crlf: boolean
  bom: boolean
}

export function decodeText(raw: Buffer): TextFile | null {
  if (raw.subarray(0, 8000).includes(0)) return null
  let text: string
  try {
    text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(raw)
  } catch {
    return null
  }
  const bom = text.startsWith('\uFEFF')
  if (bom) text = text.slice(1)
  const crlfCount = text.split('\r\n').length - 1
  const lfCount = text.split('\n').length - 1 - crlfCount
  return { text: text.replace(/\r\n/g, '\n'), crlf: crlfCount > lfCount, bom }
}

export function encodeText(file: TextFile): Buffer {
  const body = file.crlf ? file.text.replace(/\r?\n/g, '\r\n') : file.text
  return Buffer.from((file.bom ? '\uFEFF' : '') + body, 'utf8')
}
