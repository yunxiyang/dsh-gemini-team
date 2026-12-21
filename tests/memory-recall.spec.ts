import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SessionSeq, deriveEventMessage, type SessionEvent } from '@deepseek-ai/dsh-session'
import { createAssistantMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { PolluxMemoryStore, type SnapshotRow } from '../src/compaction/store.ts'
import { MEMORY_RECALL_MAX_TOKENS, MemoryRecall, type MemoryRecallLlm } from '../src/memory-recall.ts'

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
  const segment = {
    index,
    entries: [],
    startSeq: SessionSeq(index + 1),
    endSeq: SessionSeq(index + 1),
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
    seq: SessionSeq(index + 1),
    time: index + 1,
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
  it('resolves S/M references to stable memory positions', () => {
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

    const resolved = store.resolveMemoryRef('S1M2')

    expect(resolved.memory.statement).toBe('第二条记忆')
    expect(resolved.memory.turn).toBe(2)
    expect(resolved.memory.step).toBe(1)
    expect(resolved.memory.sourceSeq).toBe(2)
    expect(store.memorySlice(1).text).toContain('- S1M1 第一条记忆')
    expect(store.memorySlice(1).text).toContain('- S1M2 第二条记忆')
    store.close()
  })

  it('processes slices newest first and stops before a later LLM call after 12K', async () => {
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
    const secondMembers = store.memorySlice(2).members
    const secondRef = secondMembers[1]?.ref ?? secondMembers[0]!.ref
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
        return outputChunks(JSON.stringify({
          segments: [{ text: longText, refs: calls.length === 1 ? [secondRef] : [firstRef] }],
        }))
      },
    }
    const events = [
      event('user/message', 0, createUserMessage({ content: [{ type: 'text', text: '原始问题' }], source: { kind: 'user' } }) as never),
      event('assistant/message', 1, {
        turn: 1,
        step: 1,
        message: createAssistantMessage({ content: [{ type: 'text', text: '原始回答' }], source: { provider: 'test', model: 'test' } }),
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
      { question: '查详情', refs: [firstRef, secondRef] },
      llm,
      controller.signal,
    )

    expect(calls).toHaveLength(1)
    expect(calls[0]).toContain('当前片：S2')
    expect(result).toMatchObject({ truncated: true, stopReason: 'limit' })
    expect(result.slices).toEqual([])
    expect(result.tokenCount).toBeLessThanOrEqual(MEMORY_RECALL_MAX_TOKENS)
    expect(result.text).toContain('[详情]')
    expect(result.text).toContain('[对应记忆]')
    expect(result.omittedAfter).toEqual({ ref: secondRef, sliceNumber: 2 })
  })
})
