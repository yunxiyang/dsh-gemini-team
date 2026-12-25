import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionSeq, deriveEventMessage, type SessionEvent } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { PolluxMemoryStore, type SnapshotRow } from '../src/compaction/store.ts'
import {
  MEMORY_RECALL_MAX_TOKENS,
  MemoryRecall,
  installPolluxRecallTool,
  type MemoryRecallLlm,
} from '../src/memory-recall.ts'
import { parseMemoryExtraction } from '../src/compaction/prompts.ts'
import { recallLogFilePath } from '../src/recall-log.ts'

const roots: string[] = []

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

function event(label: string, seq: number, raw: Record<string, unknown>): SessionEvent {
  return { seq: SessionSeq(seq), time: seq + 1, type: label, data: raw, surfaceOp: 'append' } as SessionEvent
}

function addFact(
  store: PolluxMemoryStore,
  snapshot: SnapshotRow,
  attemptKey: string,
  index: number,
  statement: string,
): void {
  const sourceSeq = Number(snapshot.sourceStartSeq) + index
  const segment = {
    index,
    entries: [],
    startSeq: SessionSeq(sourceSeq),
    endSeq: SessionSeq(sourceSeq),
    startTurn: index + 1,
    endTurn: index + 1,
    startStep: 1,
    endStep: 1,
    tokens: 10,
  }
  const summaryRun = store.beginRun({ attemptKey, segment, stage: 'summary' })
  const facts = store.recordSummaryEvents(snapshot, summaryRun, [{
    statement,
    sources: ['E0001'],
  }], new Map([['E0001', {
    seq: SessionSeq(sourceSeq),
    time: sourceSeq + 1,
    turn: index + 1,
    step: 1,
    role: 'user',
    sourceKind: 'user',
    text: statement,
    tokens: 10,
  }]]))
  store.completeRun(summaryRun, { rawOutput: '{"facts":[]}' })
  const mergeRun = store.beginRun({ attemptKey, segment, stage: 'merge' })
  store.applyMergeResults(snapshot, mergeRun, [{
    newRef: 'N0001',
    action: 'add',
    history: [],
    text: statement,
  }], facts.map(fact => ({ ...fact, ref: 'N0001' })), [])
  store.completeRun(mergeRun, { rawOutput: '{"results":[]}' })
}

function outputChunks(raw: string) {
  return (async function* () {
    yield { type: 'text-delta' as const, index: 0, text: raw }
    yield { type: 'finish' as const, reason: { kind: 'stop' as const } }
  })()
}

interface RegisteredRecallTool {
  readonly description: string
  readonly parameters: {
    readonly properties: {
      readonly question: { readonly description: string }
      readonly memories: {
        readonly description: string
        readonly items: {
          readonly properties: {
            readonly ref: { readonly description: string }
            readonly content: { readonly description: string }
          }
        }
      }
    }
  }
  execute: (args: unknown, exec: unknown) => Promise<unknown>
}

function sessionFixture(events: SessionEvent[]) {
  return {
    id: 'session-recall',
    events,
  }
}

interface RecallToolResultView {
  readonly text: string
  readonly tokenCount: number
  readonly truncated: boolean
  readonly stopReason: 'complete' | 'limit'
  readonly irrelevantRefs: readonly string[]
  readonly unprocessedRefs: readonly string[]
}

interface RecallLogHarnessOptions {
  readonly root: string
  readonly sessionId?: string
  readonly statements?: readonly string[]
  readonly events?: readonly SessionEvent[]
  readonly liveCastor?: boolean
  readonly state?: unknown
  readonly stream?: (options: unknown, callIndex: number, refs: readonly string[]) => AsyncIterable<unknown>
  readonly observe?: (sessionId: unknown, options?: { projectionMode?: string }) => Promise<unknown>
  readonly now?: () => Date
  readonly logDirectory?: string
}

function createRecallLogHarness(options: RecallLogHarnessOptions) {
  const sessionId = options.sessionId ?? 'session-recall'
  const statements = options.statements ?? ['需要召回的旧记忆']
  const database = join(options.root, 'memory.sqlite')
  const memoryStore = new PolluxMemoryStore(sessionId, database)
  for (const [index, statement] of statements.entries()) {
    const start = index * 2 + 1
    const attemptKey = `attempt-log-${index}`
    const snapshot = memoryStore.openAttempt({
      attemptKey,
      sourceStartSeq: start,
      sourceThroughSeq: start + 1,
      surfaceStartSeq: start,
      surfaceEndSeq: start + 1,
    })
    addFact(memoryStore, snapshot, attemptKey, index, statement)
  }
  const refs = statements.map((_, index) => memoryStore.memorySlice(index + 1).members[0]!.ref)
  memoryStore.close()

  const logDirectory = options.logDirectory ?? join(options.root, 'recall_logs')
  let registered: RegisteredRecallTool | undefined
  const pollux = {
    id: sessionId,
    session: { id: sessionId },
    ctx: {
      tools: {
        register(tool: RegisteredRecallTool) {
          registered = tool
          return () => undefined
        },
      },
    },
  } as never
  const castor = {
    id: 'castor-session',
    model: { current: () => ({ provider: 'castor-provider', model: 'castor-model' }) },
    session: { requestHeader: () => undefined },
    options: { provider: 'fallback-provider', model: 'fallback-model' },
  } as never
  const streamRequests: unknown[] = []
  const events = options.events ?? [
    event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '旧记忆原文' }], source: { kind: 'user' } }) as never),
    event('assistant/message', 1, {
      turn: 1,
      step: 1,
      message: createAssistantMessage({ content: [{ type: 'text', text: '相关原文' }], source: { provider: 'test', model: 'test' } }),
      stream: [],
    }),
  ]
  const ctx = {
    agents: { get: () => options.liveCastor === false ? undefined : castor },
    llm: {
      stream: (streamOptions: unknown) => {
        const callIndex = streamRequests.length
        streamRequests.push(streamOptions)
        if (options.stream !== undefined) return options.stream(streamOptions, callIndex, refs)
        return outputChunks(JSON.stringify({ segments: [], irrelevantRefs: refs }))
      },
    },
    sessionQuery: {
      observeSession: async (id: unknown, observeOptions?: { projectionMode?: string }): Promise<unknown> => (
        options.observe !== undefined
          ? options.observe(id, observeOptions)
          : { events, projections: undefined, [Symbol.dispose]: () => undefined }
      ),
    },
  } as never
  const state = 'state' in options ? options.state : { role: 'pollux', castor: { childId: 'castor-session' } }
  const stateStore = { read: () => state } as never
  installPolluxRecallTool(ctx, pollux, stateStore, () => database, {
    directory: logDirectory,
    ...(options.now === undefined ? {} : { now: options.now }),
  })
  return { tool: registered!, pollux, refs, logDirectory, sessionId, streamRequests }
}

function recallToolExec(
  pollux: unknown,
  callId: string,
  options: { rootCallId?: string; signal?: AbortSignal; agent?: unknown; extra?: Record<string, unknown> } = {},
) {
  return {
    agent: options.agent ?? pollux,
    callId,
    rootCallId: options.rootCallId ?? callId,
    name: 'recall_memory',
    arguments: {},
    signal: options.signal ?? new AbortController().signal,
    ...options.extra,
  }
}

function readRecallLogEntries(directory: string, date: Date): Array<Record<string, any>> {
  return readFileSync(recallLogFilePath(directory, date), 'utf8')
    .trimEnd()
    .split('\n')
    .map(line => JSON.parse(line) as Record<string, any>)
}

describe('pollux memory recall', () => {
  it('requires every selected ref to be handled and allows one segment to map to many refs', () => {
    const parsed = parseMemoryExtraction(
      JSON.stringify({
        segments: [{ fromSeq: 1, throughSeq: 2, refs: ['S1M1', 'S1M2'] }],
        irrelevantRefs: ['S1M3'],
      }),
      1,
      ['S1M1', 'S1M2', 'S1M3'],
    )
    expect(parsed.segments[0]?.refs).toEqual(['S1M1', 'S1M2'])
    expect(parsed.irrelevantRefs).toEqual(['S1M3'])
    expect(() => parseMemoryExtraction(
      JSON.stringify({ segments: [{ fromSeq: 1, throughSeq: 2, refs: ['S1M1'] }], irrelevantRefs: [] }),
      1,
      ['S1M1', 'S1M2'],
    )).toThrow('memory extraction did not handle refs: S1M2')
  })

  it('accepts an all-irrelevant extraction when the question matches no selected ref', () => {
    const parsed = parseMemoryExtraction(
      JSON.stringify({ segments: [], irrelevantRefs: ['S1M1', 'S1M2'] }),
      1,
      ['S1M1', 'S1M2'],
    )
    expect(parsed.segments).toEqual([])
    expect(parsed.irrelevantRefs).toEqual(['S1M1', 'S1M2'])
  })

  it('resolves S/M references with per-segment member numbering', () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-ref-'))
    roots.push(root)
    const database = join(root, 'memory.sqlite')
    const store = new PolluxMemoryStore('session-recall', database)
    const snapshot = store.openAttempt({
      attemptKey: 'attempt-1',
      sourceStartSeq: 1,
      sourceThroughSeq: 2,
      surfaceStartSeq: 1,
      surfaceEndSeq: 2,
    })
    addFact(store, snapshot, 'attempt-1', 0, '第一条记忆')
    addFact(store, snapshot, 'attempt-1', 1, '第二条记忆')
    store.renderSnapshot(snapshot.snapshotId, 128 * 1024)

    const resolved = store.resolveMemoryRef('S2M1')

    expect(resolved.memory.statement).toBe('第二条记忆')
    expect(resolved.memory.turn).toBe(2)
    expect(resolved.memory.step).toBe(1)
    expect(resolved.memory.sourceSeq).toBe(2)
    expect(store.memorySlice(1).text).toContain('- S1M1 第一条记忆')
    expect(store.memorySlice(2).text).toContain('- S2M1 第二条记忆')
    store.close()
  })

  it('processes slices oldest first and stops before a later LLM call after 12K', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-loop-'))
    roots.push(root)
    const database = join(root, 'memory.sqlite')
    const store = new PolluxMemoryStore('session-recall', database)
    const first = store.openAttempt({
      attemptKey: 'attempt-1',
      sourceStartSeq: 1,
      sourceThroughSeq: 2,
      surfaceStartSeq: 1,
      surfaceEndSeq: 2,
    })
    addFact(store, first, 'attempt-1', 0, '旧片记忆')
    const second = store.openAttempt({
      attemptKey: 'attempt-2',
      sourceStartSeq: 3,
      sourceThroughSeq: 4,
      surfaceStartSeq: 3,
      surfaceEndSeq: 4,
    })
    addFact(store, second, 'attempt-2', 1, '新片记忆')
    store.renderSnapshot(first.snapshotId, 128 * 1024)
    const secondRef = store.memorySlice(2).members[0]!.ref
    const firstRef = store.memorySlice(1).members[0]!.ref
    store.close()

    const calls: string[] = []
    const longText = 'x'.repeat(MEMORY_RECALL_MAX_TOKENS * 2)
    const llm: MemoryRecallLlm = {
      provider: 'commander-provider',
      model: 'commander-model',
      stream: (options) => {
        const prompt = options.messages[0]?.content
          ?.filter(block => block.type === 'text')
          .map(block => block.text)
          .join('') ?? ''
        calls.push(prompt)
        const ref = calls.length === 1 ? firstRef : secondRef
        const range = calls.length === 1
          ? { fromSeq: 1, throughSeq: 1 }
          : { fromSeq: 4, throughSeq: 4 }
        return outputChunks(JSON.stringify({
          segments: [{ ...range, refs: [ref] }],
          irrelevantRefs: [],
        }))
      },
    }
    const events = [
      event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '原始问题' }], source: { kind: 'user' } }) as never),
      event('assistant/message', 1, {
        turn: 1,
        step: 1,
        message: createAssistantMessage({
          content: [{ type: 'text', text: longText }],
          source: { provider: 'test', model: 'test' },
        }),
        stream: [],
      }),
    ]
    const observation = {
      events,
      [Symbol.dispose]: () => undefined,
    }
    const ctx = {
      sessionQuery: { observeSession: async () => observation },
    } as never
    const recall = new MemoryRecall(ctx, () => database)
    const controller = new AbortController()

    const result = await recall.recall(
      { sessionId: 'session-recall' },
      { question: '查详情', memories: [{ ref: firstRef, content: '旧片记忆' }, { ref: secondRef, content: '新片记忆' }] },
      llm,
      controller.signal,
    )

    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('当前片：S1')
    expect(calls[0]).toContain('"type":"assistant/message"')
    expect(calls[0]).toContain('"role":"assistant"')
    expect(calls[0]).toContain('"source":{"kind":"model","provider":"test","model":"test"}')
    expect(result).toMatchObject({ truncated: true, stopReason: 'limit' })
    expect(result.irrelevantRefs).toEqual([])
    expect(result.unprocessedRefs).toEqual([secondRef])
    expect(result.slices).toEqual([])
    expect(result.text).toContain('[原文]')
    expect(result.text).toContain('[对应记忆]')
    expect(result.omittedAfter).toEqual({ ref: firstRef, sliceNumber: 1 })
  })

  it('registers proactive recall guidance on Pollux and uses Castor model for extraction', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-tool-'))
    roots.push(root)
    const database = join(root, 'memory.sqlite')
    const memoryStore = new PolluxMemoryStore('session-recall', database)
    const snapshot = memoryStore.openAttempt({
      attemptKey: 'attempt-tool',
      sourceStartSeq: 0,
      sourceThroughSeq: 1,
      surfaceStartSeq: 0,
      surfaceEndSeq: 1,
    })
    addFact(memoryStore, snapshot, 'attempt-tool', 0, '需要召回的旧记忆')
    const ref = memoryStore.memorySlice(1).members[0]!.ref
    memoryStore.close()

    let registered: RegisteredRecallTool | undefined
    const pollux = {
      id: 'session-recall',
      session: { id: 'session-recall' },
      ctx: {
        tools: {
          register(tool: RegisteredRecallTool) {
            registered = tool
            return () => undefined
          },
        },
      },
    } as never
    const castor = {
      id: 'castor-session',
      model: { current: () => ({ provider: 'castor-provider', model: 'castor-model' }) },
      session: { requestHeader: () => undefined },
      options: { provider: 'fallback-provider', model: 'fallback-model' },
    } as never
    const streamRequests: unknown[] = []
    const ctx = {
      agents: { get: () => castor },
      llm: {
        stream: (options: unknown) => {
          streamRequests.push(options)
          return outputChunks(JSON.stringify({ segments: [], irrelevantRefs: [ref] }))
        },
      },
      sessionQuery: {
        observeSession: async () => ({
          events: [
            event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '旧记忆原文' }], source: { kind: 'user' } }) as never),
            event('assistant/message', 1, {
              turn: 1,
              step: 1,
              message: createAssistantMessage({ content: [{ type: 'text', text: '相关原文' }], source: { provider: 'test', model: 'test' } }),
              stream: [],
            }),
          ],
          [Symbol.dispose]: () => undefined,
        }),
      },
    } as never
    const stateStore = {
      read: () => ({ role: 'pollux', castor: { childId: 'castor-session' } }),
    } as never

    installPolluxRecallTool(ctx, pollux, stateStore, () => database, { directory: join(root, 'recall_logs') })

    const tool = registered!
    expect(tool.description).toContain('主动回忆')
    expect(tool.description).toContain('从 <pollux-memory> 中选择一条或多条相关记忆')
    expect(tool.description).toContain('程序按记忆所属的片提取与问题直接相关的历史原文，而不是重写摘要')
    expect(tool.description).toContain('例如记忆行是 `- S1M2 用户与 Pollux 讨论并确定了记忆压缩方案。`')
    expect(tool.description).toContain('ref 填 `S1M2`')
    expect(tool.description).toContain('content 填去掉列表符号和编号后的完整正文 `用户与 Pollux 讨论并确定了记忆压缩方案。`')
    expect(tool.description).toContain('irrelevantRefs 是在对应历史记录中未找到与本次问题直接相关依据的记忆编号')
    expect(tool.description).toContain('unprocessedRefs 是本次尚未处理的记忆编号')
    expect(tool.description).toContain('truncated 表示结果是否因达到上限被截断')
    expect(tool.description).toContain('stopReason 为 complete 表示所选记忆都已处理完成，为 limit 表示达到上限')
    expect(tool.description).toContain('tokenCount 是 text 的估算 token 数')
    expect(tool.description).toContain('单次最多返回约 12K tokens')
    expect(tool.description).toContain('可以只针对 unprocessedRefs 中的编号继续召回')
    expect(tool.description).toContain('缩小问题范围后再次召回')
    expect(tool.description).toContain('没有找到相关原文不代表事情一定没发生')

    const params = tool.parameters.properties
    expect(params.question.description).toBe('你希望通过本次回忆搞清楚的具体问题，根据当前工作的需要自行组织，明确希望找回哪些内容，不必照搬用户原话；若要具体方法、规则、步骤、结构、数据或原文，请指明要这些细节，而不仅是讨论和结论。')
    expect(params.memories.description).toBe('从 <pollux-memory> 选取与本次目的相关的记忆，可一次多条。')
    expect(params.memories.items.properties.ref.description).toBe('实际存在的记忆编号，如 S1M2。')
    expect(params.memories.items.properties.content.description).toBe('该编号对应的完整记忆正文，原样复制，不包含列表符号和编号前缀，不要改写、概括或省略。')

    const result = await tool.execute(
      { question: '回忆旧记忆', memories: [{ ref, content: '需要召回的旧记忆' }] },
      recallToolExec(pollux, 'call-recall-tool-1'),
    )
    expect(result).toMatchObject({
      text: '',
      tokenCount: 0,
      truncated: false,
      stopReason: 'complete',
      irrelevantRefs: ['S1M1'],
      unprocessedRefs: [],
    })
    expect(streamRequests).toEqual([
      expect.objectContaining({ provider: 'castor-provider', model: 'castor-model' }),
    ])
  })

  it('fails with an actionable tool error when a recalled reference content does not match', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-mismatch-'))
    roots.push(root)
    const database = join(root, 'memory.sqlite')
    const store = new PolluxMemoryStore('session-recall', database)
    const snapshot = store.openAttempt({
      attemptKey: 'attempt-mismatch', sourceStartSeq: 0, sourceThroughSeq: 1,
      surfaceStartSeq: 0, surfaceEndSeq: 1,
    })
    addFact(store, snapshot, 'attempt-mismatch', 0, '数据库中的记忆')
    const ref = store.memorySlice(1).members[0]!.ref
    store.close()

    const ctx = {
      sessionQuery: {
        observeSession: async () => ({
          events: [],
          [Symbol.dispose]: () => undefined,
        }),
      },
    } as never
    const recall = new MemoryRecall(ctx, () => database)
    const llm: MemoryRecallLlm = {
      provider: 'test', model: 'test',
      stream: () => outputChunks('{}'),
    }

    await expect(recall.recall(
      { sessionId: 'session-recall' },
      { question: '回忆', memories: [{ ref, content: '传错的记忆内容' }] },
      llm,
      new AbortController().signal,
    )).rejects.toThrow('召回工具实现有问题：记忆编号 S1M1 对应的数据库记忆内容与传入内容不一致。请通知用户修改工具；继续重试会持续失败。\n数据库中的记忆正文：数据库中的记忆')
  })

  it('accepts recalled content that includes its reference prefix', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-prefix-'))
    roots.push(root)
    const database = join(root, 'memory.sqlite')
    const store = new PolluxMemoryStore('session-recall', database)
    const snapshot = store.openAttempt({
      attemptKey: 'attempt-prefix', sourceStartSeq: 0, sourceThroughSeq: 1,
      surfaceStartSeq: 0, surfaceEndSeq: 1,
    })
    addFact(store, snapshot, 'attempt-prefix', 0, '数据库中的记忆')
    const ref = store.memorySlice(1).members[0]!.ref
    store.close()

    const ctx = {
      sessionQuery: {
        observeSession: async () => ({
          events: [
            event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '旧记忆原文' }], source: { kind: 'user' } }) as never),
            event('assistant/message', 1, {
              turn: 1,
              step: 1,
              message: createAssistantMessage({ content: [{ type: 'text', text: '相关原文' }], source: { provider: 'test', model: 'test' } }),
              stream: [],
            }),
          ],
          [Symbol.dispose]: () => undefined,
        }),
      },
    } as never
    const recall = new MemoryRecall(ctx, () => database)
    const llm: MemoryRecallLlm = {
      provider: 'test', model: 'test',
      stream: () => outputChunks(JSON.stringify({ segments: [], irrelevantRefs: [ref] })),
    }

    await expect(recall.recall(
      { sessionId: 'session-recall' },
      { question: '回忆', memories: [{ ref, content: `${ref} 数据库中的记忆` }] },
      llm,
      new AbortController().signal,
    )).resolves.toMatchObject({ irrelevantRefs: [ref] })
  })

  it('uses persisted Castor model selection when Castor is not live', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-projected-'))
    roots.push(root)
    const database = join(root, 'memory.sqlite')
    const memoryStore = new PolluxMemoryStore('session-recall', database)
    const snapshot = memoryStore.openAttempt({
      attemptKey: 'attempt-projected',
      sourceStartSeq: 0,
      sourceThroughSeq: 1,
      surfaceStartSeq: 0,
      surfaceEndSeq: 1,
    })
    addFact(memoryStore, snapshot, 'attempt-projected', 0, '持久化模型记忆')
    const ref = memoryStore.memorySlice(1).members[0]!.ref
    memoryStore.close()

    let registered: { execute: (args: unknown, exec: unknown) => Promise<unknown> } | undefined
    const pollux = {
      id: 'session-recall',
      session: { id: 'session-recall' },
      ctx: {
        tools: {
          register(tool: { execute: (args: unknown, exec: unknown) => Promise<unknown> }) {
            registered = tool
            return () => undefined
          },
        },
      },
    } as never
    const streamRequests: unknown[] = []
    const sourceObservation = {
        events: [
          event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '记忆原文' }], source: { kind: 'user' } }) as never),
          event('assistant/message', 1, {
            turn: 1,
            step: 1,
            message: createAssistantMessage({ content: [{ type: 'text', text: '相关原文' }], source: { provider: 'test', model: 'test' } }),
            stream: [],
          }),
        ],
        projections: undefined,
        [Symbol.dispose]: () => undefined,
      }
    const modelObservation = {
        events: [],
        projections: {
          values: {
            modelSelection: { lastUsed: { provider: 'persisted-provider', model: 'persisted-model' } },
          },
        },
        [Symbol.dispose]: () => undefined,
      }
    const ctx = {
      agents: { get: () => undefined },
      llm: {
        stream: (options: unknown) => {
          streamRequests.push(options)
          return outputChunks(JSON.stringify({ segments: [], irrelevantRefs: [ref] }))
        },
      },
      sessionQuery: {
        observeSession: async (_id: unknown, options?: { projectionMode?: string }) => (
          options?.projectionMode === 'all' ? modelObservation : sourceObservation
        ),
      },
    } as never
    const stateStore = {
      read: () => ({ role: 'pollux', castor: { childId: 'castor-session' } }),
    } as never

    installPolluxRecallTool(ctx, pollux, stateStore, () => database, { directory: join(root, 'recall_logs') })
    await registered!.execute(
      { question: '回忆', memories: [{ ref, content: '持久化模型记忆' }] },
      recallToolExec(pollux, 'call-recall-persisted-1'),
    )

    expect(streamRequests).toEqual([
      expect.objectContaining({ provider: 'persisted-provider', model: 'persisted-model' }),
    ])
  })
})

describe('recall_memory local call log', () => {
  it('logs successful calls with real correlation ids, whitelisted args and no recalled raw text', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-ok-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 30, 0)
    const sensitiveSource = '机密原文-ALPHA-98765'
    const harness = createRecallLogHarness({
      root,
      now: () => at,
      events: [
        event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '旧记忆原文' }], source: { kind: 'user' } }) as never),
        event('assistant/message', 1, {
          turn: 1,
          step: 1,
          message: createAssistantMessage({ content: [{ type: 'text', text: sensitiveSource }], source: { provider: 'test', model: 'test' } }),
          stream: [],
        }),
      ],
      stream: (_options, _callIndex, refs) => outputChunks(JSON.stringify({
        segments: [{ fromSeq: 1, throughSeq: 1, refs: [refs[0]] }],
        irrelevantRefs: [],
      })),
    })
    const args = {
      question: '当时具体定了什么？\n包括边界',
      memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }],
    }
    const argsBefore = JSON.stringify(args)
    const result = await harness.tool.execute(args, recallToolExec(harness.pollux, 'call_recall_ok_1', {
      rootCallId: 'call_root_1',
      extra: { host: { secret: 'EXEC-ONLY-SECRET' } },
    })) as RecallToolResultView
    expect(result.text).toContain('[原文]')
    expect(result.text).toContain(sensitiveSource)
    expect(result).toMatchObject({
      truncated: false,
      stopReason: 'complete',
      irrelevantRefs: [],
      unprocessedRefs: [],
    })
    expect(JSON.stringify(args)).toBe(argsBefore)
    expect(harness.streamRequests).toEqual([
      expect.objectContaining({ provider: 'castor-provider', model: 'castor-model' }),
    ])

    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw.endsWith('\n')).toBe(true)
    expect(raw.trimEnd().split('\n')).toHaveLength(1)
    expect(raw).not.toContain(sensitiveSource)
    expect(raw).not.toContain('[原文]')
    expect(raw).not.toContain('[对应记忆]')
    expect(raw).not.toContain('旧记忆原文')
    expect(raw).not.toContain('EXEC-ONLY-SECRET')

    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      timestamp: at.toISOString(),
      sessionId: 'session-recall',
      callId: 'call_recall_ok_1',
      rootCallId: 'call_root_1',
      question: args.question,
      memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }],
      success: true,
      result: {
        tokenCount: result.tokenCount,
        truncated: false,
        stopReason: 'complete',
        irrelevantRefs: [],
        unprocessedRefs: [],
      },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 1 },
    })
    expect(typeof entry.durationMs).toBe('number')
    expect(entry.durationMs).toBeGreaterThanOrEqual(0)
    expect(Object.keys(entry).sort()).toEqual([
      'callId', 'durationMs', 'extraction', 'memories', 'question', 'result', 'rootCallId', 'sessionId', 'success', 'timestamp',
    ])
    expect(entry).not.toHaveProperty('text')
    expect(entry).not.toHaveProperty('failure')
  })

  it('logs an all-irrelevant recall as success', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-irrelevant-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 31, 0)
    const harness = createRecallLogHarness({ root, now: () => at })
    const args = { question: '这条记忆和当前问题有关吗？', memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }] }
    const result = await harness.tool.execute(args, recallToolExec(harness.pollux, 'call_recall_irrelevant_1')) as RecallToolResultView
    expect(result).toMatchObject({
      text: '',
      tokenCount: 0,
      truncated: false,
      stopReason: 'complete',
      irrelevantRefs: [harness.refs[0]!],
      unprocessedRefs: [],
    })
    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      callId: 'call_recall_irrelevant_1',
      question: args.question,
      success: true,
      result: {
        tokenCount: 0,
        truncated: false,
        stopReason: 'complete',
        irrelevantRefs: [harness.refs[0]!],
        unprocessedRefs: [],
      },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 1 },
    })
    expect(entry).not.toHaveProperty('failure')
  })

  it('logs a 12K truncation as success with actual extraction calls, not slices length', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-limit-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 32, 0)
    const longSource = 'x'.repeat(MEMORY_RECALL_MAX_TOKENS * 2)
    const harness = createRecallLogHarness({
      root,
      statements: ['旧片记忆', '新片记忆'],
      now: () => at,
      events: [
        event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '原始问题' }], source: { kind: 'user' } }) as never),
        event('assistant/message', 1, {
          turn: 1,
          step: 1,
          message: createAssistantMessage({ content: [{ type: 'text', text: longSource }], source: { provider: 'test', model: 'test' } }),
          stream: [],
        }),
      ],
      stream: (_options, callIndex, refs) => outputChunks(JSON.stringify(callIndex === 0
        ? { segments: [{ fromSeq: 1, throughSeq: 1, refs: [refs[0]] }], irrelevantRefs: [] }
        : { segments: [], irrelevantRefs: refs })),
    })
    const args = { question: '查一下旧片细节', memories: [{ ref: harness.refs[0]!, content: '旧片记忆' }, { ref: harness.refs[1]!, content: '新片记忆' }] }
    const result = await harness.tool.execute(args, recallToolExec(harness.pollux, 'call_recall_limit_1')) as RecallToolResultView
    expect(result).toMatchObject({
      truncated: true,
      stopReason: 'limit',
      irrelevantRefs: [],
      unprocessedRefs: [harness.refs[1]!],
    })
    expect(harness.streamRequests).toHaveLength(1)

    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain('x'.repeat(64))
    expect(raw).not.toContain('[原文]')
    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      callId: 'call_recall_limit_1',
      success: true,
      result: {
        tokenCount: result.tokenCount,
        truncated: true,
        stopReason: 'limit',
        irrelevantRefs: [],
        unprocessedRefs: [harness.refs[1]!],
      },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 1 },
    })
    expect(entry.result).not.toHaveProperty('text')
    expect(entry.result).not.toHaveProperty('slices')
    expect(entry.result).not.toHaveProperty('omittedAfter')
    expect(entry).not.toHaveProperty('failure')
  })

  it('logs validation failures with safe codes and preserves original errors', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-validate-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 33, 0)
    const harness = createRecallLogHarness({ root, now: () => at })
    const ref = harness.refs[0]!
    await expect(harness.tool.execute(
      { question: '   ', memories: [{ ref, content: '需要召回的旧记忆' }] },
      recallToolExec(harness.pollux, 'call_validate_empty'),
    )).rejects.toThrow('memory recall question is empty')
    await expect(harness.tool.execute(
      { question: '回忆', memories: [{ ref, content: '被改写的记忆' }] },
      recallToolExec(harness.pollux, 'call_validate_mismatch'),
    )).rejects.toThrow('召回工具实现有问题：记忆编号 S1M1 对应的数据库记忆内容与传入内容不一致。请通知用户修改工具；继续重试会持续失败。\n数据库中的记忆正文：需要召回的旧记忆')
    expect(harness.streamRequests).toHaveLength(0)

    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain('memory recall question is empty')
    expect(raw).not.toContain('请通知用户修改工具')
    expect(raw).not.toContain('Error:')
    const entries = readRecallLogEntries(harness.logDirectory, at)
    expect(entries).toHaveLength(2)
    expect(entries[0]).toMatchObject({
      callId: 'call_validate_empty',
      question: '   ',
      memories: [{ ref, content: '需要召回的旧记忆' }],
      success: false,
      failure: { stage: 'validate', code: 'invalid_input' },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 0 },
    })
    expect(entries[0]).not.toHaveProperty('result')
    expect(entries[1]).toMatchObject({
      callId: 'call_validate_mismatch',
      question: '回忆',
      memories: [{ ref, content: '被改写的记忆' }],
      success: false,
      failure: { stage: 'validate', code: 'memory_content_mismatch' },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 0 },
    })
  })

  it('shows the exact database body for internal-space mismatches without logging it', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-mismatch-spaces-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 33, 30)
    const statement = '目标会话运行于 desktop 环境，使用与当前工作区构建一致的 arch 插件。'
    const passed = '目标会话运行于desktop环境，使用与当前工作区构建一致的arch插件。'
    const harness = createRecallLogHarness({ root, statements: [statement], now: () => at })
    const ref = harness.refs[0]!
    const original = `召回工具实现有问题：记忆编号 ${ref} 对应的数据库记忆内容与传入内容不一致。请通知用户修改工具；继续重试会持续失败。`
    let error: unknown
    try {
      await harness.tool.execute(
        { question: '回忆', memories: [{ ref, content: passed }] },
        recallToolExec(harness.pollux, 'call_validate_spaces'),
      )
    } catch (caught) {
      error = caught
    }
    expect(error).toBeInstanceOf(Error)
    const message = (error as Error).message
    expect(message).toBe(`${original}\n数据库中的记忆正文：${statement}`)
    expect(message.startsWith(original + '\n')).toBe(true)
    expect(message).toContain(statement)
    expect(message.indexOf('数据库中的记忆正文：')).toBe(original.length + 1)
    expect(harness.streamRequests).toHaveLength(0)

    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain(statement)
    expect(raw).not.toContain('数据库中的记忆正文')
    expect(raw).not.toContain(original)
    expect(raw).not.toContain('Error:')
    const entries = readRecallLogEntries(harness.logDirectory, at)
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({
      callId: 'call_validate_spaces',
      success: false,
      failure: { stage: 'validate', code: 'memory_content_mismatch' },
      memories: [{ ref, content: passed }],
      extraction: { role: 'castor', calls: 0 },
    })
    expect(entries[0]).not.toHaveProperty('result')
    expect(raw.split('\n').filter(Boolean)).toHaveLength(1)
  })

  it('logs state and model-selection failures before any extraction call', async () => {

    const at = new Date(2026, 11, 23, 10, 34, 0)
    const stateRoot = mkdtempSync(join(tmpdir(), 'gemini-recall-log-state-'))
    roots.push(stateRoot)
    const stateHarness = createRecallLogHarness({ root: stateRoot, state: null, now: () => at })
    await expect(stateHarness.tool.execute(
      { question: '回忆', memories: [{ ref: stateHarness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(stateHarness.pollux, 'call_state_fail'),
    )).rejects.toThrow('Pollux has no bound Castor for memory recall')
    expect(stateHarness.streamRequests).toHaveLength(0)
    const stateRaw = readFileSync(recallLogFilePath(stateHarness.logDirectory, at), 'utf8')
    expect(stateRaw).not.toContain('Pollux has no bound Castor')
    const stateEntry = readRecallLogEntries(stateHarness.logDirectory, at)[0]!
    expect(stateEntry).toMatchObject({
      sessionId: 'session-recall',
      callId: 'call_state_fail',
      success: false,
      failure: { stage: 'state', code: 'state_unavailable' },
      extraction: { role: 'castor', calls: 0 },
    })
    expect(stateEntry.extraction).not.toHaveProperty('provider')
    expect(stateEntry.extraction).not.toHaveProperty('model')

    const modelRoot = mkdtempSync(join(tmpdir(), 'gemini-recall-log-model-'))
    roots.push(modelRoot)
    const modelHarness = createRecallLogHarness({ root: modelRoot, liveCastor: false, now: () => at })
    await expect(modelHarness.tool.execute(
      { question: '回忆', memories: [{ ref: modelHarness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(modelHarness.pollux, 'call_model_fail'),
    )).rejects.toThrow('Castor has no persisted model selection')
    expect(modelHarness.streamRequests).toHaveLength(0)
    const modelRaw = readFileSync(recallLogFilePath(modelHarness.logDirectory, at), 'utf8')
    expect(modelRaw).not.toContain('Castor has no persisted model selection')
    const modelEntry = readRecallLogEntries(modelHarness.logDirectory, at)[0]!
    expect(modelEntry).toMatchObject({
      callId: 'call_model_fail',
      success: false,
      failure: { stage: 'model', code: 'model_unavailable' },
      extraction: { role: 'castor', calls: 0 },
    })
    expect(modelEntry.extraction).not.toHaveProperty('provider')
    expect(modelEntry.extraction).not.toHaveProperty('model')
  })

  it('logs read failures without leaking the original read error', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-read-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 35, 0)
    const readError = new Error('读取原文失败 secret-read-detail-4242')
    const harness = createRecallLogHarness({
      root,
      now: () => at,
      observe: async () => { throw readError },
    })
    await expect(harness.tool.execute(
      { question: '回忆', memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(harness.pollux, 'call_read_fail'),
    )).rejects.toBe(readError)
    expect(harness.streamRequests).toHaveLength(0)
    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain('secret-read-detail-4242')
    expect(raw).not.toContain('读取原文失败')
    expect(raw).not.toContain('Error:')
    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      callId: 'call_read_fail',
      success: false,
      failure: { stage: 'read', code: 'source_unavailable' },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 0 },
    })
  })

  it('logs extraction failures with a safe code and rethrows the exact original error', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-extract-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 36, 0)
    const upstreamError = new Error('上游响应 secret-upstream-token-777')
    const harness = createRecallLogHarness({
      root,
      now: () => at,
      stream: () => { throw upstreamError },
    })
    await expect(harness.tool.execute(
      { question: '回忆', memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(harness.pollux, 'call_extract_fail'),
    )).rejects.toBe(upstreamError)
    expect(harness.streamRequests).toHaveLength(1)
    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain('secret-upstream-token-777')
    expect(raw).not.toContain('上游响应')
    expect(raw).not.toContain('Error:')
    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      callId: 'call_extract_fail',
      success: false,
      failure: { stage: 'extract', code: 'extraction_failed' },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 1 },
    })
  })

  it('logs parse failures without raw model output or raw exceptions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-parse-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 37, 0)
    const rawOutput = 'RAW-MODEL-OUTPUT-敏感内容-8888'
    const harness = createRecallLogHarness({
      root,
      now: () => at,
      stream: () => outputChunks(rawOutput),
    })
    await expect(harness.tool.execute(
      { question: '回忆', memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(harness.pollux, 'call_parse_fail'),
    )).rejects.toThrow('memory extraction response contains no JSON object')
    expect(harness.streamRequests).toHaveLength(1)
    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain('RAW-MODEL-OUTPUT')
    expect(raw).not.toContain('敏感内容')
    expect(raw).not.toContain('memory extraction response contains no JSON object')
    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      callId: 'call_parse_fail',
      success: false,
      failure: { stage: 'parse', code: 'invalid_extraction_output' },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 1 },
    })
  })

  it('logs cancellation as cancel/cancelled and rethrows the original abort reason', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-cancel-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 38, 0)
    const controller = new AbortController()
    const reason = new Error('用户取消 secret-cancel-reason-555')
    controller.abort(reason)
    const harness = createRecallLogHarness({ root, now: () => at })
    await expect(harness.tool.execute(
      { question: '回忆', memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(harness.pollux, 'call_cancel_1', { signal: controller.signal }),
    )).rejects.toBe(reason)
    expect(harness.streamRequests).toHaveLength(0)
    const raw = readFileSync(recallLogFilePath(harness.logDirectory, at), 'utf8')
    expect(raw).not.toContain('secret-cancel-reason-555')
    expect(raw).not.toContain('用户取消')
    const entry = readRecallLogEntries(harness.logDirectory, at)[0]!
    expect(entry).toMatchObject({
      callId: 'call_cancel_1',
      success: false,
      failure: { stage: 'cancel', code: 'cancelled' },
      extraction: { role: 'castor', provider: 'castor-provider', model: 'castor-model', calls: 0 },
    })
  })

  it('keeps successful results and original failures when log writing fails', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-writefail-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 10, 39, 0)
    const blocked = join(root, 'blocked-log-path')
    writeFileSync(blocked, 'not a directory')

    const okHarness = createRecallLogHarness({ root: join(root, 'ok'), now: () => at, logDirectory: blocked })
    const okArgs = { question: '日志写入失败时仍应正常返回', memories: [{ ref: okHarness.refs[0]!, content: '需要召回的旧记忆' }] }
    const result = await okHarness.tool.execute(okArgs, recallToolExec(okHarness.pollux, 'call_log_blocked_ok')) as RecallToolResultView
    expect(result).toMatchObject({
      text: '',
      tokenCount: 0,
      truncated: false,
      stopReason: 'complete',
      irrelevantRefs: [okHarness.refs[0]!],
      unprocessedRefs: [],
    })
    expect(readFileSync(blocked, 'utf8')).toBe('not a directory')

    const failure = new Error('secret-business-error-999')
    const failingHarness = createRecallLogHarness({
      root: join(root, 'fail'),
      now: () => at,
      logDirectory: blocked,
      stream: () => { throw failure },
    })
    await expect(failingHarness.tool.execute(
      { question: '日志写入失败时仍应抛原错误', memories: [{ ref: failingHarness.refs[0]!, content: '需要召回的旧记忆' }] },
      recallToolExec(failingHarness.pollux, 'call_log_blocked_fail'),
    )).rejects.toBe(failure)
    expect(readFileSync(blocked, 'utf8')).toBe('not a directory')
  })

  it('splits logs by local day and prunes expired day files when the tool writes', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-days-'))
    roots.push(root)
    const logDirectory = join(root, 'recall_logs')
    let now = new Date(2026, 11, 23, 23, 59, 30)
    const harness = createRecallLogHarness({ root, logDirectory, now: () => now })
    mkdirSync(logDirectory, { recursive: true })
    const expired = recallLogFilePath(logDirectory, new Date(2026, 10, 23, 12))
    const boundary = recallLogFilePath(logDirectory, new Date(2026, 10, 24, 12))
    const future = recallLogFilePath(logDirectory, new Date(2026, 11, 25, 12))
    const unrelated = join(logDirectory, 'keep.txt')
    writeFileSync(expired, 'expired\n')
    writeFileSync(boundary, 'boundary\n')
    writeFileSync(future, 'future\n')
    writeFileSync(unrelated, 'keep')
    const args = { question: '跨日回忆', memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }] }

    await harness.tool.execute(args, recallToolExec(harness.pollux, 'call_day_1'))
    expect(existsSync(expired)).toBe(false)
    expect(existsSync(boundary)).toBe(true)
    expect(existsSync(future)).toBe(true)
    expect(existsSync(unrelated)).toBe(true)
    const day1File = recallLogFilePath(logDirectory, now)
    const day1Entries = readRecallLogEntries(logDirectory, now)
    expect(day1Entries).toHaveLength(1)
    expect(day1Entries[0]).toMatchObject({ callId: 'call_day_1', timestamp: now.toISOString(), sessionId: 'session-recall' })

    now = new Date(2026, 11, 24, 0, 0, 30)
    await harness.tool.execute(args, recallToolExec(harness.pollux, 'call_day_2'))
    expect(existsSync(boundary)).toBe(false)
    expect(existsSync(unrelated)).toBe(true)
    expect(readFileSync(day1File, 'utf8').trimEnd().split('\n')).toHaveLength(1)
    const day2Entries = readRecallLogEntries(logDirectory, now)
    expect(day2Entries).toHaveLength(1)
    expect(day2Entries[0]).toMatchObject({ callId: 'call_day_2', timestamp: now.toISOString(), sessionId: 'session-recall' })
    if (process.platform !== 'win32') {
      expect(statSync(logDirectory).mode & 0o777).toBe(0o700)
      expect(statSync(recallLogFilePath(logDirectory, now)).mode & 0o777).toBe(0o600)
    }
  })

  it('appends sequential and concurrent calls as intact JSON lines across sessions', async () => {
    const root = mkdtempSync(join(tmpdir(), 'gemini-recall-log-concurrent-'))
    roots.push(root)
    const at = new Date(2026, 11, 23, 12, 0, 0)
    const logDirectory = join(root, 'shared_recall_logs')
    const harnessA = createRecallLogHarness({ root: join(root, 'a'), sessionId: 'session-a', logDirectory, now: () => at })
    const harnessB = createRecallLogHarness({ root: join(root, 'b'), sessionId: 'session-b', logDirectory, now: () => at })
    const argsFor = (harness: ReturnType<typeof createRecallLogHarness>, question: string) => ({
      question,
      memories: [{ ref: harness.refs[0]!, content: '需要召回的旧记忆' }],
    })

    await harnessA.tool.execute(argsFor(harnessA, '顺序\n回忆'), recallToolExec(harnessA.pollux, 'call_seq_1'))
    await Promise.all([
      harnessA.tool.execute(argsFor(harnessA, '来自 A 的并发一'), recallToolExec(harnessA.pollux, 'call_con_a')),
      harnessB.tool.execute(argsFor(harnessB, '来自 B 的并发一'), recallToolExec(harnessB.pollux, 'call_con_b')),
      harnessB.tool.execute(argsFor(harnessB, '来自 B 的并发二'), recallToolExec(harnessB.pollux, 'call_con_c')),
    ])

    const raw = readFileSync(recallLogFilePath(logDirectory, at), 'utf8')
    expect(raw.endsWith('\n')).toBe(true)
    const lines = raw.trimEnd().split('\n')
    expect(lines).toHaveLength(4)
    const entries = lines.map(line => JSON.parse(line) as Record<string, any>)
    const byCall = new Map(entries.map(entry => [entry.callId, entry]))
    expect([...byCall.keys()].sort()).toEqual(['call_con_a', 'call_con_b', 'call_con_c', 'call_seq_1'])
    expect(byCall.get('call_seq_1')).toMatchObject({ sessionId: 'session-a', question: '顺序\n回忆', success: true })
    expect(byCall.get('call_con_a')).toMatchObject({ sessionId: 'session-a', success: true })
    expect(byCall.get('call_con_b')).toMatchObject({ sessionId: 'session-b', success: true })
    expect(byCall.get('call_con_c')).toMatchObject({ sessionId: 'session-b', success: true })
    expect(entries.every(entry => entry.extraction.calls === 1 && entry.extraction.role === 'castor')).toBe(true)
  })
})
