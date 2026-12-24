import type { ModelInfo, ModelList } from '@shared/types'
import type { GroqClient } from './client'
import { parseModels } from './models'

const MAX_AGE_MS = 10 * 60_000

/** Caches Groq's model list and turns a saved choice into a usable model. */
export class ModelService {
  private cache: { list: ModelList; at: number } | null = null
  private loading: Promise<ModelList> | null = null

  constructor(
    private readonly groq: GroqClient,
    private readonly preferred: () => string | null
  ) {}

  async list(refresh = false): Promise<ModelList> {
    if (!refresh && this.cache && Date.now() - this.cache.at < MAX_AGE_MS) return this.cache.list
    this.loading ??= this.groq
      .listModels()
      .then((raw) => {
        const list = parseModels(raw)
        this.cache = { list, at: Date.now() }
        return list
      })
      .finally(() => (this.loading = null))
    try {
      return await this.loading
    } catch (error) {
      // An old list beats none while the connection is down.
      if (this.cache && !refresh) return this.cache.list
      throw error
    }
  }

  clear(): void {
    this.cache = null
  }

  async resolve(id: string | null): Promise<ModelInfo> {
    const { models, recommended } = await this.list()
    const wanted = [id, this.preferred(), recommended]
    for (const candidate of wanted) {
      const model = models.find((entry) => entry.id === candidate)
      if (model) return model
    }
    throw new Error('Groq offers no chat models for this key.')
  }

  /** Browser search runs on Groq's servers and only with the gpt-oss family. The small one is enough. */
  async browserSearchModel(): Promise<string | null> {
    const { models } = await this.list()
    const capable = models.filter((model) => /gpt-oss-\d+b$/i.test(model.id))
    return (capable.find((model) => /-20b$/i.test(model.id)) ?? capable[0])?.id ?? null
  }
}
