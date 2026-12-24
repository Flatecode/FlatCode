import { join } from 'node:path'
import { z } from 'zod'
import type { KeyStatus } from '@shared/types'
import { readJson, writeFileAtomic } from './util'

/** The part of Electron's safeStorage we use. Tests supply their own. */
export interface Encryptor {
  available(): Promise<boolean>
  encrypt(plain: string): Promise<Buffer>
  decrypt(cipher: Buffer): Promise<string>
}

const fileSchema = z.object({
  groqKey: z.string().optional(),
  mcp: z.record(z.string(), z.string()).default({})
})
const valuesSchema = z.record(z.string(), z.string())

/**
 * Holds the Groq key and MCP tokens. On disk they are always encrypted; if the OS cannot
 * encrypt, they stay in memory for this session and are never written.
 */
export class SecretStore {
  private file: z.infer<typeof fileSchema> = { mcp: {} }
  private memoryKey: string | null = null
  private memoryMcp = new Map<string, Record<string, string>>()
  private readonly path: string

  constructor(
    dir: string,
    private readonly encryptor: Encryptor,
    /** The key that ships with the app, used until the user adds their own. */
    private readonly builtInKey: string | null = null
  ) {
    this.path = join(dir, 'secrets.json')
  }

  async load(): Promise<void> {
    const parsed = fileSchema.safeParse(await readJson(this.path))
    if (parsed.success) this.file = parsed.data
  }

  encryptionAvailable(): Promise<boolean> {
    return this.encryptor.available()
  }

  async getGroqKey(): Promise<string | null> {
    return (await this.ownKey()) ?? this.builtInKey
  }

  private async ownKey(): Promise<string | null> {
    if (this.memoryKey) return this.memoryKey
    if (!this.file.groqKey) return null
    try {
      this.memoryKey = await this.encryptor.decrypt(Buffer.from(this.file.groqKey, 'base64'))
      return this.memoryKey
    } catch {
      // Encrypted under another Windows account or profile: unusable, so ask for it again.
      return null
    }
  }

  async keyStatus(): Promise<KeyStatus> {
    const key = await this.ownKey()
    if (!key && this.builtInKey) return { hasKey: true, builtIn: true, hint: null, persisted: true }
    return { hasKey: key !== null, builtIn: false, hint: key ? key.slice(-4) : null, persisted: Boolean(this.file.groqKey) }
  }

  async setGroqKey(key: string): Promise<void> {
    this.memoryKey = key
    if (await this.encryptor.available()) {
      this.file.groqKey = (await this.encryptor.encrypt(key)).toString('base64')
    } else {
      delete this.file.groqKey
    }
    await this.save()
  }

  async clearGroqKey(): Promise<void> {
    this.memoryKey = null
    delete this.file.groqKey
    await this.save()
  }

  async getMcp(serverId: string): Promise<Record<string, string>> {
    const cached = this.memoryMcp.get(serverId)
    if (cached) return cached
    const cipher = this.file.mcp[serverId]
    if (!cipher) return {}
    try {
      const values = valuesSchema.parse(JSON.parse(await this.encryptor.decrypt(Buffer.from(cipher, 'base64'))))
      this.memoryMcp.set(serverId, values)
      return values
    } catch {
      return {}
    }
  }

  async setMcp(serverId: string, values: Record<string, string>): Promise<void> {
    this.memoryMcp.set(serverId, values)
    delete this.file.mcp[serverId]
    if (Object.keys(values).length > 0 && (await this.encryptor.available())) {
      this.file.mcp[serverId] = (await this.encryptor.encrypt(JSON.stringify(values))).toString('base64')
    }
    await this.save()
  }

  async removeMcp(serverId: string): Promise<void> {
    this.memoryMcp.delete(serverId)
    delete this.file.mcp[serverId]
    await this.save()
  }

  private save(): Promise<void> {
    return writeFileAtomic(this.path, JSON.stringify(this.file))
  }
}
