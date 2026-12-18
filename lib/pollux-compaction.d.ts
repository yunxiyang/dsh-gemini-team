import { SessionSeq } from "@deepseek-ai/dsh-session";
import { Agent } from "@deepseek-ai/dsh-agent";
import { CompactionResult, CompactionTrigger } from "@deepseek-ai/dsh-compaction";
import z from "@deepseek-ai/schemastery";
import { BasicCompactionConfig, BasicCompactionEngine } from "@deepseek-ai/dsh-compaction-basic";
import { Context } from "@deepseek-ai/cordis";
interface PolluxCompactionPreview {
  readonly shadowedTokenCount: number;
}
interface PolluxCompactionConfig extends BasicCompactionConfig {
  readonly dedupWindow?: number;
}
declare class PolluxCompactionEngine extends BasicCompactionEngine {
  static inject: string[];
  static Config: z<PolluxCompactionConfig>;
  private readonly stores;
  private readonly dedupWindow;
  constructor(ctx: Context, config?: PolluxCompactionConfig);
  previewCompactNow(agent: Agent): PolluxCompactionPreview | null;
  compactIfNeeded(agent: Agent, trigger: CompactionTrigger, signal: AbortSignal): Promise<CompactionResult | null>;
  private planCompaction;
  compactRegion(start: SessionSeq, end: SessionSeq, agent: Agent, signal?: AbortSignal): Promise<CompactionResult>;
  compactNow(agent: Agent, signal: AbortSignal, sourceCommandId?: Parameters<BasicCompactionEngine['compactNow']>[2]): Promise<CompactionResult | null>;
  private store;
  private llm;
  private targetOf;
  private recoverPending;
  private assertCheckpointConsistency;
  private includeVisibleSegments;
  private prepareMemory;
  private runCompaction;
}
export { PolluxCompactionEngine, PolluxCompactionEngine as default };