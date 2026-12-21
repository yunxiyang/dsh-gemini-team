import type { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import {
  BlockAssembler,
  LlmError,
  ReasoningEffortId,
  createUserMessage,
  type ContentBlock,
  type GenerateOptions,
  type StreamChunk,
} from '@deepseek-ai/dsh-llm'
import { SessionId, deriveEventMessage, type SessionEvent } from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-session-query'
import { PolluxMemoryStore, defaultDatabasePath, type ResolvedMemoryRef } from './compaction/store.ts'
import { memoryExtractionPrompt, parseMemoryExtraction, type MemoryExtractionSegment } from './compaction/prompts.ts'

export const MEMORY_RECALL_MAX_TOKENS = 12 * 1024

export interface MemoryRecallInput {
  readonly question: string
  readonly refs: readonly string[]
}

export interface MemoryRecallSegment extends MemoryExtractionSegment {
  readonly sliceNumber: number
}

export interface MemoryRecallResult {
  readonly text: string
  readonly tokenCount: number
  readonly truncated: boolean
  readonly stopReason: 'complete' | 'limit'
  readonly omittedAfter?: {
    readonly ref: string
    readonly sliceNumber: number
  }
  readonly slices: readonly {
    readonly sliceNumber: number
    readonly refs: readonly string[]
  }[]
}

export interface MemoryRecallLlm {
  readonly provider: string
  readonly model: string
  readonly stream: (options: GenerateOptions) => AsyncIterable<StreamChunk>
}

function estimateTokens(text: string): number {
  return Math.ceil(text.length / 2)
}

function assertFinish(assembler: BlockAssembler): void {
  const finish = assembler.finish
  if (finish.kind === 'error' || finish.kind === 'aborted') {
    throw LlmError.fromFailure(finish.failure)
  }
  if (finish.kind === 'max-tokens') {
    throw new Error('memory extraction output reached max tokens')
  }
}

async function callExtraction(
  llm: MemoryRecallLlm,
  agent: Agent | undefined,
  prompt: string,
  signal: AbortSignal,
): Promise<string> {
  const options: GenerateOptions = {
    provider: llm.provider,
    model: llm.model,
    messages: [createUserMessage({
      content: [{ type: 'text', text: prompt }],
      source: { kind: 'user' },
    })],
    maxTokens: MEMORY_RECALL_MAX_TOKENS,
    reasoningEffort: ReasoningEffortId('off'),
    ...agent === undefined ? {} : { sessionId: agent.session.id },
    purpose: 'compaction',
    signal,
  }
  const assembler = new BlockAssembler()
  for await (const chunk of llm.stream(options)) {
    signal.throwIfAborted()
    assembler.push(chunk)
  }
  signal.throwIfAborted()
  assertFinish(assembler)
  const raw = assembler.blocks()
    .filter((block): block is Extract<ContentBlock, { type: 'text' }> => block.type === 'text')
    .map(block => block.text)
    .join('')
  if (raw.trim() === '') throw new Error('memory extraction model returned no text')
  return raw
}

function groupedSlices(refs: readonly ResolvedMemoryRef[]): ResolvedMemoryRef[][] {
  const grouped = new Map<number, ResolvedMemoryRef[]>()
  for (const ref of refs) {
    const group = grouped.get(ref.sliceNumber) ?? []
    group.push(ref)
    grouped.set(ref.sliceNumber, group)
  }
  return [...grouped.entries()]
    .sort(([left], [right]) => right - left)
    .map(([, group]) => group)
}

function formatSegments(segments: readonly MemoryRecallSegment[]): string {
  return segments.map(segment => [
    '[详情]',
    segment.text,
    '',
    '[对应记忆]',
    ...segment.refs.map(ref => `- ${ref}`),
  ].join('\n')).join('\n\n')
}

function sliceSourceText(sliceNumber: number, events: readonly SessionEvent[]): string {
  const lines: string[] = []
  for (const event of events) {
    if (event.type !== 'user/message' && event.type !== 'assistant/message' && event.type !== 'tool/result') continue
    const message = deriveEventMessage(event)
    if (message === null) continue
    const text = message.content
      .filter(block => block.type === 'text')
      .map(block => block.text)
      .join('\n')
      .trim()
    if (text === '') continue
    lines.push(`[S${String(sliceNumber)} seq=${String(event.seq)}] ${text}`)
  }
  return lines.join('\n\n')
}

export class MemoryRecall {
  private readonly stores = new Map<string, PolluxMemoryStore>()

  constructor(
    private readonly ctx: Context,
    private readonly databasePath: (sessionId: string) => string = defaultDatabasePath,
  ) {}

  async recall(
    session: { readonly sessionId: string; readonly agent?: Agent | undefined },
    input: MemoryRecallInput,
    llm: MemoryRecallLlm,
    signal: AbortSignal,
  ): Promise<MemoryRecallResult> {
    if (input.question.trim() === '') throw new Error('memory recall question is empty')
    const uniqueRefs = [...new Set(input.refs.map(ref => ref.trim()).filter(ref => ref !== ''))]
    if (uniqueRefs.length === 0) throw new Error('memory recall refs are empty')
    const store = this.store(session.sessionId)
    const resolved = uniqueRefs.map(ref => store.resolveMemoryRef(ref))
    const groups = groupedSlices(resolved)
    const segments: MemoryRecallSegment[] = []
    const processedSlices: Array<{ sliceNumber: number; refs: readonly string[] }> = []
    let omittedAfter: MemoryRecallResult['omittedAfter']
    let truncated = false
    for (const group of groups) {
      signal.throwIfAborted()
      const sliceNumber = group[0]!.sliceNumber
      const slice = store.memorySlice(sliceNumber)
      const sourceText = await this.sliceSource(session.sessionId, sliceNumber, signal)
      const prompt = memoryExtractionPrompt({
        question: input.question,
        sliceNumber,
        memoryText: slice.text,
        sourceText,
      })
      const raw = await callExtraction(llm, session.agent, prompt, signal)
      const extracted = parseMemoryExtraction(raw, sliceNumber).map(segment => ({
        ...segment,
        sliceNumber,
      }))
      for (const segment of extracted) {
        const candidate = formatSegments([...segments, segment])
        if (estimateTokens(candidate) > MEMORY_RECALL_MAX_TOKENS) {
          let available = MEMORY_RECALL_MAX_TOKENS * 2
          const prefix = formatSegments([...segments, { ...segment, text: '' }])
          available -= prefix.length
          if (available > 0) {
            const clipped = { ...segment, text: segment.text.slice(0, Math.max(0, available)).trimEnd() }
            const partial = formatSegments([...segments, clipped])
            if (clipped.text !== '' && estimateTokens(partial) <= MEMORY_RECALL_MAX_TOKENS) segments.push(clipped)
          }
          return {
            text: formatSegments(segments),
            tokenCount: estimateTokens(formatSegments(segments)),
            truncated: true,
            stopReason: 'limit',
            omittedAfter: {
              ref: segment.refs.at(-1) ?? `S${String(sliceNumber)}M1`,
              sliceNumber,
            },
            slices: processedSlices,
          }
        }
        segments.push(segment)
      }
      processedSlices.push({ sliceNumber, refs: group.map(ref => ref.ref) })
    }

    const text = formatSegments(segments)
    return {
      text,
      tokenCount: estimateTokens(text),
      truncated,
      stopReason: 'complete',
      slices: processedSlices,
    }
  }

  private store(sessionId: string): PolluxMemoryStore {
    const existing = this.stores.get(sessionId)
    if (existing !== undefined) return existing
    const store = new PolluxMemoryStore(sessionId, this.databasePath(sessionId))
    this.stores.set(sessionId, store)
    return store
  }

  private async sliceSource(sessionId: string, sliceNumber: number, signal: AbortSignal): Promise<string> {
    const slice = this.store(sessionId).memorySlice(sliceNumber)
    using observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId), { signal })
    const events = observation.events.filter(event => (
      Number(event.seq) >= slice.snapshot.sourceStartSeq
      && Number(event.seq) <= slice.snapshot.sourceThroughSeq
    ))
    return sliceSourceText(sliceNumber, events)
  }

}

export function commanderLlmTarget(agent: Agent): { provider: string; model: string } {
  const selected = agent.model.current()
  const provider = selected?.provider ?? agent.session.requestHeader()?.config.provider ?? agent.options.provider
  const model = selected?.model ?? agent.session.requestHeader()?.config.model ?? agent.options.model
  if (!provider || !model) throw new Error(`Session ${agent.id}: commander has no model route`)
  return { provider, model }
}

export function recallToolDefinition(_recall: MemoryRecall): {
  readonly name: 'recall_memory'
  readonly description: string
  readonly parameters: {
    readonly type: 'object'
    readonly additionalProperties: false
    readonly properties: {
      readonly question: { readonly type: 'string'; readonly required: true }
      readonly refs: {
        readonly type: 'array'
        readonly required: true
        readonly items: { readonly type: 'string' }
      }
    }
  }
} {
  return {
    name: 'recall_memory',
    description: '根据问题和压缩记忆编号提取相关原始详情。refs 使用 S1M2 这类编号；程序按片处理并返回连续原文。',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        question: { type: 'string', required: true },
        refs: { type: 'array', required: true, items: { type: 'string' } },
      },
    },
  }
}
