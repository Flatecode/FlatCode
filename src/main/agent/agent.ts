import type {
  AgentEvent,
  ApprovalDecision,
  AssistantItem,
  Chat,
  ChatItem,
  ContextUsage,
  ModelInfo,
  NoticeItem,
  RunState,
  Settings,
  ToolCall,
  ToolItem
} from '@shared/types'
import type { GroqClient } from '../groq/client'
import { explainGroqError, formatDuration, GroqError } from '../groq/errors'
import { reasoningOptions } from '../groq/models'
import { withRetry } from '../groq/retry'
import type { ChatRequest, ChatResult, GroqMessage, GroqTool } from '../groq/types'
import { FileTracker } from '../tools/file-tracker'
import { ToolInputError, type Tool, type ToolContext, type ToolOutput } from '../tools/types'
import { AbortError, errorMessage, logError, newId } from '../util'
import {
  buildMessages,
  chooseCut,
  computeBudget,
  estimateMessages,
  estimateTokens,
  estimateTools,
  firstLiveIndex,
  mechanicalSummary,
  SUMMARY_PROMPT,
  transcript,
  type Budget
} from './context'
import { ApprovalBroker, decide } from './permissions'
import { detectChecks, loadInstructions, topLevelListing } from './project'
import type { ServiceState } from '../mcp/manager'
import { buildSystemPrompt } from './prompt'
import { LOADER, loaderTool, markLoaded, selectTools } from './tool-loader'

const MAX_BAD_CALLS = 3
const MAX_REPEATS = 3

export interface AgentDeps {
  groq: GroqClient
  getChat: (id: string) => Promise<Chat>
  saveChat: (chat: Chat) => Promise<void>
  saveChatSoon: (chat: Chat) => void
  getSettings: () => Settings
  /** The chat's model if it still exists, otherwise the recommended one. */
  resolveModel: (id: string | null) => Promise<ModelInfo>
  /** Built-in tools plus those of the connected MCP servers. */
  getTools: () => Tool[]
  /** GitHub and Roblox Studio, when they are turned on. */
  getServices: () => ServiceState[]
  /** Gives services that lost their connection another try. */
  reviveServices: () => Promise<void>
  shellLabel: () => string
  emit: (event: AgentEvent) => void
  onFilesChanged: (projectPath: string) => void
  /** Shorter in tests. */
  retryBaseMs?: number
}

/** Things that outlive one run but not the app: approvals given and files read. */
interface Session {
  files: FileTracker
  remembered: Set<string>
  /** Connector tools the model asked for, newest last. */
  loadedTools: string[]
}

interface Run {
  controller: AbortController
  state: RunState
  queue: string[]
  finished: Promise<void>
}

const IDLE: RunState = { phase: 'idle', step: 0 }

export class Agent {
  readonly approvals = new ApprovalBroker()
  private readonly runs = new Map<string, Run>()
  private readonly sessions = new Map<string, Session>()
  private readonly usage = new Map<string, ContextUsage>()
  /** Learned from Groq's headers and errors, because plans differ. */
  private readonly tokensPerMinute = new Map<string, number>()
  private readonly noReasoningOptions = new Set<string>()

  constructor(private readonly deps: AgentDeps) {}

  state(chatId: string): { run: RunState; usage: ContextUsage | null } {
    return { run: this.runs.get(chatId)?.state ?? IDLE, usage: this.usage.get(chatId) ?? null }
  }

  /** Starts a run, or queues the message if one is under way. Resolves once accepted. */
  async send(chatId: string, text: string): Promise<void> {
    const running = this.runs.get(chatId)
    if (running) {
      running.queue.push(text)
      this.setState(chatId, running, { ...running.state, queued: [...running.queue] })
      return
    }
    this.start(chatId, text)
  }

  async continue(chatId: string): Promise<void> {
    if (!this.runs.has(chatId)) this.start(chatId, null)
  }

  async stop(chatId: string): Promise<void> {
    const run = this.runs.get(chatId)
    if (!run) return
    run.controller.abort()
    await run.finished
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.runs.keys()].map((id) => this.stop(id)))
  }

  approve(approvalId: string, decision: ApprovalDecision): void {
    this.approvals.answer(approvalId, decision)
  }

  /** Waits for the current run, if any. */
  async settled(chatId: string): Promise<void> {
    await this.runs.get(chatId)?.finished
  }

  forget(chatId: string): void {
    this.sessions.delete(chatId)
    this.usage.delete(chatId)
  }

  private start(chatId: string, text: string | null): void {
    const run: Run = {
      controller: new AbortController(),
      state: { phase: 'thinking', step: 0 },
      queue: text === null ? [] : [text],
      finished: Promise.resolve()
    }
    this.runs.set(chatId, run)
    this.deps.emit({ type: 'run', chatId, run: run.state })
    run.finished = this.drive(chatId, run)
  }

  private async drive(chatId: string, run: Run): Promise<void> {
    let chat: Chat | null = null
    try {
      chat = await this.deps.getChat(chatId)
      await this.loop(chat, run)
    } catch (error) {
      if (chat) this.reportFailure(chat, error, run)
      else logError('starting a run', error)
    } finally {
      this.runs.delete(chatId)
      if (chat) {
        // A message that arrived too late to be handled must not vanish.
        for (const text of run.queue.splice(0)) this.addUser(chat, text)
        chat.updatedAt = Date.now()
        await this.deps.saveChat(chat).catch((error: unknown) => logError('saving chat', error))
        this.emitMeta(chat)
      }
      this.deps.emit({ type: 'run', chatId, run: IDLE })
    }
  }

  private reportFailure(chat: Chat, error: unknown, run: Run): void {
    if (error instanceof AbortError || run.controller.signal.aborted) {
      this.notice(chat, { level: 'info', text: 'Stopped.' })
      return
    }
    if (error instanceof GroqError) {
      const needsKey = error.status === 401
      this.notice(chat, {
        level: 'error',
        text: explainGroqError(error, chat.model ?? 'this model'),
        action: needsKey ? 'settings' : 'retry'
      })
      return
    }
    logError('agent run', error)
    this.notice(chat, { level: 'error', text: errorMessage(error), action: 'retry' })
  }

  // ---- The loop -------------------------------------------------------------------------------

  private async loop(chat: Chat, run: Run): Promise<void> {
    const signal = run.controller.signal
    const session = this.session(chat.id)
    const [checks] = await Promise.all([detectChecks(chat.projectPath), this.deps.reviveServices()])
    let step = 0
    let badCalls = 0
    let editedSinceCheck = false
    let reminded = false
    let lastCalls = ''
    let repeats = 0

    for (;;) {
      if (signal.aborted) throw new AbortError()
      for (const text of run.queue.splice(0)) this.addUser(chat, text)

      const limit = this.deps.getSettings().stepLimit
      if (step >= limit) {
        this.notice(chat, {
          level: 'warning',
          text: `Paused after ${limit} steps. Continue if it is on the right track.`,
          action: 'continue'
        })
        return
      }
      step++
      this.setState(chat.id, run, { phase: 'thinking', step })

      let turn: AssistantItem
      let finishReason: string | null
      try {
        ;({ turn, finishReason } = await this.think(chat, run, checks))
      } catch (error) {
        if (!(error instanceof GroqError) || !error.badToolCall || ++badCalls > MAX_BAD_CALLS) throw error
        // Groq rejects malformed calls before we see them. Tell the model what was wrong and go on.
        // It may have called a connector tool that was not loaded yet, so load it for the next try.
        const wrote = `${error.message} ${error.failedGeneration ?? ''}`
        const missing = this.deps.getTools().filter(({ name }) => name.startsWith('mcp__') && new RegExp(`${name}(?![\\w-])`).test(wrote))
        markLoaded(session.loadedTools, missing.map(({ name }) => name))
        const attempt = error.failedGeneration ? ` You wrote: ${error.failedGeneration.slice(0, 1500)}` : ''
        this.notice(chat, {
          level: 'info',
          text: 'The model made an invalid tool call. Asking it to try again.',
          modelText: `Your last tool call was rejected: ${error.message}.${attempt} Use only the listed tools, with valid JSON arguments that match their schema.`
        })
        continue
      }

      if (!turn.text.trim() && turn.toolCalls.length === 0 && finishReason !== 'length') {
        if (++badCalls > MAX_BAD_CALLS) throw new Error('The model kept returning empty answers. Try another model.')
        this.notice(chat, {
          level: 'info',
          text: 'The model returned an empty answer. Asking it to go on.',
          modelText: 'Your last reply was empty. Continue the task, or give your final answer.'
        })
        continue
      }
      badCalls = 0

      if (turn.toolCalls.length === 0) {
        if (run.queue.length > 0) continue
        if (finishReason === 'length') {
          this.notice(chat, {
            level: 'warning',
            text: 'The answer hit the output limit.',
            action: 'continue',
            modelText: 'Your last message was cut off by the output limit. Continue where it stopped.'
          })
          return
        }
        if (editedSinceCheck && !reminded && checks.length > 0) {
          reminded = true
          this.notice(chat, {
            level: 'info',
            text: 'Files changed since the last command, so the agent was asked to check its work.',
            modelText: `You changed files but have not run anything since. If it makes sense for this change, run the relevant check (${checks.join(', ')}) and fix any failures. Otherwise reply with one line saying why no check is needed.`
          })
          continue
        }
        return
      }

      const signature = turn.toolCalls.map((call) => `${call.name}${call.arguments}`).join('|')
      repeats = signature === lastCalls ? repeats + 1 : 0
      lastCalls = signature

      this.setState(chat.id, run, { phase: 'tools', step })
      let rejected = false
      for (const call of turn.toolCalls) {
        if (rejected) {
          this.addTool(chat, call, { status: 'cancelled', output: 'Not run, because the user rejected an earlier action.' })
          continue
        }
        const item = await this.runTool(chat, call, run, session)
        if (item.status === 'denied') rejected = true
        if (item.status === 'done' && (call.name === 'edit_file' || call.name === 'write_file')) editedSinceCheck = true
        if (call.name === 'run_command' && (item.status === 'done' || item.status === 'error')) editedSinceCheck = false
      }
      this.deps.saveChatSoon(chat)
      if (rejected) {
        this.notice(chat, { level: 'info', text: 'You rejected this action. Tell the agent what to do instead.' })
        return
      }
      if (repeats >= MAX_REPEATS) {
        this.notice(chat, {
          level: 'warning',
          text: 'The agent repeated the same step several times without progress, so it was paused.',
          action: 'continue',
          modelText: 'You repeated the same tool call several times with the same result. Take a different approach.'
        })
        return
      }
    }
  }

  // ---- Talking to the model -------------------------------------------------------------------

  private async think(
    chat: Chat,
    run: Run,
    checks: string[]
  ): Promise<{ turn: AssistantItem; finishReason: string | null }> {
    const signal = run.controller.signal
    const model = await this.deps.resolveModel(chat.model)
    if (chat.model !== model.id) {
      if (chat.model) {
        this.notice(chat, { level: 'warning', text: `${chat.model} is no longer available. Switched to ${model.id}.` })
      }
      chat.model = model.id
    }
    const { loadedTools } = this.session(chat.id)

    let shrink = 1
    for (let attempt = 0; ; attempt++) {
      const budget = computeBudget(model, this.tokensPerMinute.get(model.id) ?? null, shrink)
      const tools = selectTools(this.deps.getTools(), loadedTools, budget.prompt)
      const system = await this.systemPrompt(chat, checks, budget)
      const messages = await this.fit(chat, run, model, system, tools, budget)
      try {
        return await this.stream(chat, run, model, messages, tools, budget)
      } catch (error) {
        if (!(error instanceof GroqError) || signal.aborted) throw error
        if (error.tooLarge && attempt < 3) {
          const limit = error.tokenLimit
          const known = this.tokensPerMinute.get(model.id)
          if (limit && limit !== known) this.tokensPerMinute.set(model.id, limit)
          else shrink *= 0.6
          continue
        }
        if (error.status === 400 && /reasoning/i.test(error.message) && !this.noReasoningOptions.has(model.id)) {
          this.noReasoningOptions.add(model.id)
          continue
        }
        throw error
      }
    }
  }

  private async stream(
    chat: Chat,
    run: Run,
    model: ModelInfo,
    messages: GroqMessage[],
    tools: GroqTool[],
    budget: Budget
  ): Promise<{ turn: AssistantItem; finishReason: string | null }> {
    const item: AssistantItem = {
      kind: 'assistant',
      id: newId('i'),
      at: Date.now(),
      model: model.id,
      text: '',
      reasoning: '',
      toolCalls: [],
      streaming: true
    }
    let shown = false
    const discard = (): void => {
      if (!shown) return
      shown = false
      item.text = ''
      item.reasoning = ''
      chat.items = chat.items.filter((other) => other !== item)
      this.deps.emit({ type: 'remove-item', chatId: chat.id, itemId: item.id })
    }
    const onDelta = (field: 'text' | 'reasoning', text: string): void => {
      item[field] += text
      if (shown) this.deps.emit({ type: 'delta', chatId: chat.id, itemId: item.id, field, text })
      else {
        shown = true
        this.addItem(chat, item)
      }
    }
    const request: ChatRequest = {
      model: model.id,
      messages,
      tools,
      tool_choice: 'auto',
      max_completion_tokens: budget.output,
      ...this.reasoning(model.id)
    }

    let result: ChatResult
    try {
      result = await this.withWaitNotice(chat, run, model.id, () => {
        discard()
        return this.deps.groq.streamChat(request, run.controller.signal, {
          onText: (text) => onDelta('text', text),
          onReasoning: (text) => onDelta('reasoning', text)
        })
      })
    } catch (error) {
      // Keep what was already said when the user presses Stop; drop it when the request failed.
      if (run.controller.signal.aborted && item.text) {
        delete item.streaming
        this.addItem(chat, item)
      } else discard()
      throw error
    }

    if (result.tokensPerMinute) this.tokensPerMinute.set(model.id, result.tokensPerMinute)
    if (result.usage) this.setUsage(chat.id, result.usage.prompt_tokens, budget.prompt)
    item.text = result.text
    item.reasoning = result.reasoning
    item.toolCalls = result.toolCalls.map((call) => ({
      id: call.id || newId('call'),
      name: call.function.name,
      arguments: call.function.arguments || '{}'
    }))
    delete item.streaming
    if (item.text || item.reasoning || item.toolCalls.length) this.addItem(chat, item)
    return { turn: item, finishReason: result.finishReason }
  }

  private withWaitNotice<T>(chat: Chat, run: Run, modelId: string, call: () => Promise<T>): Promise<T> {
    const phase = run.state.phase
    const attempt = (): Promise<T> => {
      if (run.state.phase === 'retrying') this.setState(chat.id, run, { phase, step: run.state.step })
      return call()
    }
    return withRetry(
      attempt,
      run.controller.signal,
      ({ waitMs, error }) => {
        const limit = this.tokensPerMinute.get(modelId) ?? error.tokenLimit
        const detail = limit ? ` (${limit.toLocaleString('en-US')} tokens per minute on this model)` : ''
        const reason =
          error.status === 429
            ? `Groq rate limit reached${detail}`
            : error.status === 0
              ? `Connection to Groq failed: ${error.message}`
              : `Groq is busy (${error.status})`
        this.setState(chat.id, run, {
          phase: 'retrying',
          step: run.state.step,
          message: `${reason}. Retrying in ${formatDuration(waitMs)}.`,
          retryAt: Date.now() + waitMs
        })
      },
      this.deps.retryBaseMs
    )
  }

  private reasoning(modelId: string): Partial<ChatRequest> {
    if (this.noReasoningOptions.has(modelId)) return {}
    return reasoningOptions(modelId, this.deps.getSettings().reasoningEffort)
  }

  private async systemPrompt(chat: Chat, checks: string[], budget: Budget): Promise<string> {
    const [instructions, listing] = await Promise.all([
      loadInstructions(chat.projectPath),
      topLevelListing(chat.projectPath)
    ])
    return buildSystemPrompt({
      projectPath: chat.projectPath,
      platform: process.platform === 'win32' ? 'Windows' : process.platform,
      shellLabel: this.deps.shellLabel(),
      mode: chat.mode,
      listing,
      checks,
      services: this.deps.getServices(),
      instructions,
      maxInstructionChars: Math.min(40_000, budget.prompt),
      today: new Date().toISOString().slice(0, 10)
    })
  }

  // ---- Fitting the context --------------------------------------------------------------------

  /** Shortens, then summarizes, until the conversation fits the budget. */
  private async fit(
    chat: Chat,
    run: Run,
    model: ModelInfo,
    system: string,
    tools: GroqTool[],
    budget: Budget
  ): Promise<GroqMessage[]> {
    const includeReasoning = /gpt-oss/i.test(model.id) && !this.noReasoningOptions.has(model.id)
    const fixed = estimateTools(tools)
    const target = budget.prompt - fixed
    const size = (messages: GroqMessage[]): number => {
      const tokens = estimateMessages(messages)
      this.setUsage(chat.id, tokens + fixed, budget.prompt)
      return tokens
    }

    let messages = buildMessages(chat, system, { includeReasoning })
    if (size(messages) <= target * 0.85) return messages
    messages = buildMessages(chat, system, { includeReasoning: false, fullToolOutputs: 6 })
    if (size(messages) <= target * 0.85) return messages

    const room = target - estimateTokens(system)
    const cut = chooseCut(chat, Math.max(300, room * 0.35))
    if (cut !== null) {
      await this.summarize(chat, run, model, budget, cut)
      messages = buildMessages(chat, system, { includeReasoning: false, fullToolOutputs: 6 })
      if (size(messages) <= target) return messages
    }
    // What is left is recent but bulky, so cap each tool output harder and harder.
    for (const maxToolChars of [8000, 4000, 2000, 800]) {
      messages = buildMessages(chat, system, { includeReasoning: false, fullToolOutputs: 3, maxToolChars })
      if (size(messages) <= target) return messages
    }
    // Estimates err high, so let Groq have the final word.
    return messages
  }

  private async summarize(chat: Chat, run: Run, model: ModelInfo, budget: Budget, cut: number): Promise<void> {
    const start = firstLiveIndex(chat)
    const old = chat.items.slice(start, cut)
    const through = old.at(-1)
    if (!through) return
    const { step } = run.state
    this.setState(chat.id, run, { phase: 'summarizing', step, message: 'Summarizing older messages to free up space.' })

    const previous = chat.summary ? `SUMMARY OF EVEN EARLIER WORK:\n${chat.summary.text}\n\n` : ''
    const maxChars = Math.max(2000, budget.prompt * 3 - previous.length - SUMMARY_PROMPT.length)
    let text: string
    try {
      const result = await this.withWaitNotice(chat, run, model.id, () =>
        this.deps.groq.streamChat(
          {
            model: model.id,
            messages: [
              { role: 'system', content: SUMMARY_PROMPT },
              { role: 'user', content: previous + transcript(old, maxChars) }
            ],
            max_completion_tokens: Math.min(4096, budget.output),
            ...this.reasoning(model.id)
          },
          run.controller.signal
        )
      )
      text = result.text.trim() || mechanicalSummary(chat, old)
    } catch (error) {
      if (run.controller.signal.aborted) throw error
      logError('summarizing', error)
      text = mechanicalSummary(chat, old)
    }
    // Never let the summary itself grow past its share of the budget.
    chat.summary = { text: text.slice(0, Math.max(1500, budget.prompt)), throughItemId: through.id }
    this.notice(chat, { level: 'info', text: 'Older messages were summarized for the model. You can still read them all here.' })
    await this.deps.saveChat(chat)
    this.setState(chat.id, run, { phase: 'thinking', step })
  }

  // ---- Running tools --------------------------------------------------------------------------

  private async runTool(chat: Chat, call: ToolCall, run: Run, session: Session): Promise<ToolItem> {
    const signal = run.controller.signal
    const item = this.addTool(chat, call, { status: 'pending', output: '' })
    const finish = (patch: Partial<ToolItem>): ToolItem => {
      Object.assign(item, patch, { endedAt: Date.now() })
      delete item.approval
      this.addItem(chat, item)
      return item
    }

    try {
      const available = this.deps.getTools()
      const tool = call.name === LOADER ? loaderTool(available, session.loadedTools) : available.find(({ name }) => name === call.name)
      if (!tool) throw new ToolInputError(`There is no tool called ${call.name}.`)
      let args: unknown
      try {
        args = JSON.parse(call.arguments)
      } catch {
        throw new ToolInputError('The arguments were not valid JSON.')
      }

      const budget = computeBudget(await this.deps.resolveModel(chat.model), this.tokensPerMinute.get(chat.model ?? '') ?? null)
      const ctx: ToolContext = {
        chat,
        projectPath: chat.projectPath,
        settings: this.deps.getSettings(),
        signal,
        files: session.files,
        maxOutputChars: Math.max(2000, Math.min(30_000, Math.floor(budget.prompt * 0.9))),
        onOutput: (text) => {
          item.output += text
          this.deps.emit({ type: 'delta', chatId: chat.id, itemId: item.id, field: 'output', text })
        }
      }
      const prepared = await tool.prepare(args, ctx)
      item.title = prepared.title
      item.display = prepared.display

      const { permission } = prepared
      if (permission.kind !== 'none' && decide(chat.mode, permission, session.remembered) === 'ask') {
        const approvalId = newId('a')
        item.status = 'awaiting'
        item.approval = { id: approvalId, reason: permission.reason, rememberLabel: permission.remember?.label }
        const answer = this.approvals.wait(approvalId, chat.id, signal)
        this.addItem(chat, item)
        this.setState(chat.id, run, { phase: 'waiting', step: run.state.step })
        const decision = await answer
        delete item.approval
        this.setState(chat.id, run, { phase: 'tools', step: run.state.step })
        if (decision === 'deny') {
          return finish({ status: 'denied', output: 'The user rejected this action. It was not carried out.' })
        }
        if (decision === 'remember' && permission.remember) session.remembered.add(permission.remember.key)
      }

      item.status = 'running'
      this.addItem(chat, item)
      const output: ToolOutput = await prepared.execute()
      this.updateTodos(chat, item)
      const done = finish({
        status: output.isError ? 'error' : 'done',
        output: output.text,
        display: output.display ?? item.display
      })
      if (call.name === 'write_file' || call.name === 'edit_file') {
        this.deps.emit({ type: 'changes', chatId: chat.id, count: Object.keys(chat.baselines).length })
      }
      if (permission.kind === 'edit' || permission.kind === 'command' || permission.kind === 'outside') {
        this.deps.onFilesChanged(chat.projectPath)
      }
      return done
    } catch (error) {
      if (error instanceof AbortError || signal.aborted) {
        const partial = item.output ? `${item.output}\n\n` : ''
        finish({ status: 'cancelled', output: `${partial}Cancelled by the user.` })
        throw new AbortError()
      }
      if (!(error instanceof ToolInputError)) logError(`tool ${call.name}`, error)
      return finish({ status: 'error', output: `Error: ${errorMessage(error)}` })
    }
  }

  private updateTodos(chat: Chat, item: ToolItem): void {
    if (item.display.type !== 'todos') return
    chat.todos = item.display.todos
    this.deps.emit({ type: 'todos', chatId: chat.id, todos: chat.todos })
  }

  // ---- Chat items and events ------------------------------------------------------------------

  private session(chatId: string): Session {
    const session = this.sessions.get(chatId) ?? { files: new FileTracker(), remembered: new Set(), loadedTools: [] }
    this.sessions.set(chatId, session)
    return session
  }

  /** Adds the item, or announces a new version of one already in the chat. */
  private addItem(chat: Chat, item: ChatItem): void {
    if (!chat.items.includes(item)) chat.items.push(item)
    this.deps.emit({ type: 'item', chatId: chat.id, item })
    this.deps.saveChatSoon(chat)
  }

  private addUser(chat: Chat, text: string): void {
    const first = !chat.items.some((item) => item.kind === 'user')
    this.addItem(chat, { kind: 'user', id: newId('i'), at: Date.now(), text })
    if (first && chat.title === 'New chat') {
      const line = text.split('\n').find((part) => part.trim() !== '')?.trim() ?? text
      chat.title = line.length > 60 ? `${line.slice(0, 57).trimEnd()}...` : line
    }
    chat.updatedAt = Date.now()
    this.emitMeta(chat)
  }

  private addTool(chat: Chat, call: ToolCall, state: Pick<ToolItem, 'status' | 'output'>): ToolItem {
    const item: ToolItem = {
      kind: 'tool',
      id: newId('i'),
      at: Date.now(),
      callId: call.id,
      name: call.name,
      title: '',
      display: { type: 'text' },
      ...state
    }
    this.addItem(chat, item)
    return item
  }

  private notice(chat: Chat, notice: Omit<NoticeItem, 'kind' | 'id' | 'at'>): void {
    this.addItem(chat, { kind: 'notice', id: newId('i'), at: Date.now(), ...notice })
  }

  private emitMeta(chat: Chat): void {
    const { id, projectPath, title, createdAt, updatedAt } = chat
    this.deps.emit({ type: 'chat-meta', chat: { id, projectPath, title, createdAt, updatedAt } })
  }

  private setState(chatId: string, run: Run, state: RunState): void {
    run.state = run.queue.length ? { ...state, queued: [...run.queue] } : state
    this.deps.emit({ type: 'run', chatId, run: run.state })
  }

  private setUsage(chatId: string, used: number, budget: number): void {
    const usage = { used, budget }
    this.usage.set(chatId, usage)
    this.deps.emit({ type: 'usage', chatId, usage })
  }
}
