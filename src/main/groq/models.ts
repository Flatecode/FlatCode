import { z } from 'zod'
import type { ModelInfo, ModelList, ReasoningEffort } from '@shared/types'
import type { ChatRequest } from './types'

const modelSchema = z.object({
  id: z.string().min(1),
  owned_by: z.string().default(''),
  active: z.boolean().default(true),
  context_window: z.number().positive().default(8192),
  max_completion_tokens: z.number().positive().nullish()
})

/** Speech, moderation and similar endpoints share the models list but cannot run an agent. */
const NOT_CHAT = /whisper|tts|speech|orpheus|playai|guard|embed|rerank|transcri|compound/i

/**
 * How well a family does agentic coding. The list of models always comes from Groq; this only
 * orders it. Unknown families still get a score from their size, so new models are usable at once.
 */
const FAMILY_SCORES: [RegExp, number][] = [
  [/gpt-oss/i, 60],
  [/minimax-m/i, 55],
  [/kimi-k/i, 55],
  [/glm-\d/i, 50],
  [/deepseek-v/i, 50],
  [/qwen.*coder/i, 48],
  [/qwen/i, 42],
  [/llama-4/i, 25],
  [/llama-3\.3/i, 25],
  [/llama/i, 10]
]

function score(model: ModelInfo): number {
  const family = FAMILY_SCORES.find(([pattern]) => pattern.test(model.id))?.[1] ?? 20
  const billions = Number(/(\d+(?:\.\d+)?)b\b/i.exec(model.id)?.[1] ?? 0)
  const size = billions > 0 ? Math.min(30, Math.log2(billions + 1) * 4) : 15
  const version = Number(/(?:qwen|kimi-k|minimax-m|glm-|llama-)(\d+(?:\.\d+)?)/i.exec(model.id)?.[1] ?? 0)
  const roomy = model.contextWindow >= 100_000 ? 10 : model.contextWindow >= 32_000 ? 4 : -30
  return family + size + Math.min(version, 9) + roomy
}

export function parseModels(raw: unknown[]): ModelList {
  const models: ModelInfo[] = []
  for (const entry of raw) {
    const parsed = modelSchema.safeParse(entry)
    if (!parsed.success || !parsed.data.active || NOT_CHAT.test(parsed.data.id)) continue
    const { id, owned_by, context_window, max_completion_tokens } = parsed.data
    models.push({
      id,
      ownedBy: owned_by,
      contextWindow: context_window,
      maxOutput: max_completion_tokens ?? Math.min(8192, context_window)
    })
  }
  models.sort((a, b) => score(b) - score(a) || a.id.localeCompare(b.id))
  return { models, recommended: models[0]?.id ?? null }
}

/** Reasoning options differ by family, and Groq rejects ones a model does not know. */
export function reasoningOptions(model: string, effort: ReasoningEffort): Partial<ChatRequest> {
  if (/gpt-oss/i.test(model)) return { reasoning_effort: effort, include_reasoning: true }
  if (/qwen3\.8/i.test(model)) return { reasoning_effort: effort, reasoning_format: 'parsed' }
  // With tools, these models must not return raw <think> text.
  if (/qwen3|qwq|deepseek-r|minimax-m/i.test(model)) return { reasoning_format: 'parsed' }
  return {}
}
