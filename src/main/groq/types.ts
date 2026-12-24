export interface GroqToolCall {
  id: string
  type: 'function'
  function: { name: string; arguments: string }
}
export type GroqMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; reasoning?: string; tool_calls?: GroqToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string }

export interface GroqTool {
  type: 'function'
  function: { name: string; description: string; parameters: Record<string, unknown> }
}

export interface Usage {
  prompt_tokens: number
  completion_tokens: number
  total_tokens: number
}

export interface ExecutedTool {
  type?: string
  name?: string
  arguments?: string
  output?: string | null
  search_results?: { results?: { title?: string; url?: string; content?: string }[] } | null
  browser_results?: { title?: string; url?: string; content?: string }[]
}

export interface ChatRequest {
  model: string
  messages: GroqMessage[]
  tools?: (GroqTool | { type: 'browser_search' })[]
  tool_choice?: 'auto' | 'none' | 'required'
  max_completion_tokens?: number
  temperature?: number
  reasoning_effort?: string
  reasoning_format?: string
  include_reasoning?: boolean
}

export interface ChatResult {
  text: string
  reasoning: string
  toolCalls: GroqToolCall[]
  executedTools: ExecutedTool[]
  finishReason: string | null
  usage: Usage | null
  /** Tokens-per-minute cap from the response headers, when Groq sends it. */
  tokensPerMinute: number | null
}
