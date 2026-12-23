import { mkdtempSync, rmSync } from 'node:fs'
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

function sessionFixture(events: SessionEvent[]) {
  return {
    id: 'session-recall',
    events,
  }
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

  it('registers on Pollux and uses Castor model for extraction', async () => {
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

    let registered: { description: string; execute: (args: unknown, exec: unknown) => Promise<unknown> } | undefined
    const pollux = {
      id: 'session-recall',
      session: { id: 'session-recall' },
      ctx: {
        tools: {
          register(tool: { description: string; execute: (args: unknown, exec: unknown) => Promise<unknown> }) {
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

    installPolluxRecallTool(ctx, pollux, stateStore, () => database)

    expect(registered?.description.startsWith('除非用户指定，否则不要调用')).toBe(true)
    const result = await registered!.execute(
      { question: '回忆旧记忆', memories: [{ ref, content: '需要召回的旧记忆' }] },
      { agent: pollux, signal: new AbortController().signal },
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
    )).rejects.toThrow('召回工具实现有问题：记忆编号 S1M1 对应的数据库记忆内容与传入内容不一致。请通知用户修改工具；继续重试会持续失败。')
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

    installPolluxRecallTool(ctx, pollux, stateStore, () => database)
    await registered!.execute(
      { question: '回忆', memories: [{ ref, content: '持久化模型记忆' }] },
      { agent: pollux, signal: new AbortController().signal },
    )

    expect(streamRequests).toEqual([
      expect.objectContaining({ provider: 'persisted-provider', model: 'persisted-model' }),
    ])
  })
})
