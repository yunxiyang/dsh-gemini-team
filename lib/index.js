import { c as PolluxMemoryStore, d as estimateReplayStateTokens, l as defaultDatabasePath, r as parseMemoryExtraction, t as memoryExtractionPrompt } from "./prompts-SgWQ5HXU.js";
import { SessionId, SessionSeq, deriveEventMessage, isSurfaceEvent } from "@deepseek-ai/dsh-session";
import { createHash, randomUUID } from "node:crypto";
import { assembleContextFor } from "@deepseek-ai/dsh-agent";
import { renderPrompt } from "@deepseek-ai/dsh-system-prompt";
import { NativeToolRegistry, ToolStep } from "@deepseek-ai/dsh-tools/pipeline";
import { BlockAssembler, HarnessError, LlmError, ReasoningEffortId, ToolCallId, createAssistantMessage, createToolResultMessage, createUserMessage } from "@deepseek-ai/dsh-llm";
import { appendPluginRecord, pluginRecordOf } from "@deepseek-ai/dsh-session-store";
import { z } from "zod";
import { defineDomain, domainTable } from "@deepseek-ai/dsh-storage-domain";
import { defineTool } from "@deepseek-ai/dsh-tools";
import { performance } from "node:perf_hooks";
import { chmodSync, closeSync, constants, fchmodSync, lstatSync, mkdirSync, openSync, readdirSync, unlinkSync, writeSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
const polluxRecoveryKinds = [...[
	"reply_user",
	"waiting_user",
	"wait_team",
	"start_work",
	"ask_castor",
	"reply_castor",
	"team_finish",
	"team_stop"
], "unknown"];
const displaySchema = z.strictObject({
	source: z.enum([
		"existing",
		"supplement",
		"none"
	]),
	supplement: z.string().nullable()
});
const decisionSchema = z.strictObject({
	kind: z.enum(polluxRecoveryKinds),
	display: displaySchema,
	actionSupplement: z.string().nullable(),
	reason: z.string().nullable()
});
var TerminalContractError = class extends Error {
	code;
	constructor(message, code, options) {
		super(message, options);
		this.code = code;
		this.name = "TerminalContractError";
	}
};
function terminalOptions(state) {
	const options = [{
		kind: "reply_user",
		description: "回答用户，本轮不需要团队继续处理。"
	}, {
		kind: "waiting_user",
		description: "向用户提出当前问题，并等待真实用户输入。"
	}];
	if (state.teamReady && !state.openWork && !state.openQuestion && state.taskListActive === 1) options.push({
		kind: "start_work",
		description: "把本次工作交给Castor。"
	});
	if (state.activeTask) {
		options.push({
			kind: "team_stop",
			description: "停止当前团队工作并结清本轮团队交互。"
		});
		if (state.openQuestion) options.push({
			kind: "reply_castor",
			description: "回答Castor当前等待的问题。"
		});
		else {
			options.push({
				kind: "ask_castor",
				description: "向Castor提出一个需要回答的问题。"
			});
			if (state.openTeamInteraction) options.push({
				kind: "wait_team",
				description: "本轮不需要进一步动作，结束 turn 并等待团队后续。"
			});
		}
		if (state.teamSettled) options.push({
			kind: "team_finish",
			description: "团队交互已经全部结清，正常结束本次团队活动。"
		});
	}
	options.push({
		kind: "unknown",
		description: "现有信息无法确定唯一终止目的，需要程序显式处理异常。"
	});
	return options;
}
function recoveryPrompt(input) {
	const existing = input.existingDisplay.trim() === "" ? "最后一个 turn 没有用户可见的 assistant 文本。" : "最后一个 turn 已有用户可见的 assistant 文本，位于当前上下文末尾附近。";
	const allowedKinds = input.options.map((option) => option.kind);
	const choices = input.options.map((option) => `- ${option.kind}: ${option.description}`).join("\n");
	return [
		"这是插件注入的一次结构化判定请求，不是用户的新指令。",
		`Pollux第 ${input.turn} 个 turn 已经结束，但最后一个 step 没有提交终止意图。`,
		"",
		"请根据当前完整上下文和本 turn 的实际行为，选择这次 turn 唯一的终止目的。",
		"只输出 JSON，不要 Markdown，不要解释，不要调用工具。",
		"",
		"当前可选择的终止目的：",
		choices,
		`kind 只能选择以下值之一：${allowedKinds.join(" | ")}。`,
		"",
		"用户可见信息的判定：",
		"- 先检查最后一个 turn 中最后一条用户可见的 assistant 文本。",
		"- source=existing：已有文本已经包含全部需要展示的信息，程序会直接复用已有文本。",
		"- source=supplement：已有信息不足，supplement 只写用户尚未看到的新增部分。",
		"- source=none：这次终止不需要额外的用户可见信息。",
		"已有文本状态：",
		existing,
		"",
		"actionSupplement 只承载终止动作本身缺少的新增信息。已有文本已经完整表达动作时填 null；",
		"需要追加动作信息时，只写追加部分，不重复已有用户可见文本。",
		"reason 仅在选择 unknown 时填写无法确定终止目的的原因，其他情况填 null。",
		"",
		"输出结构：",
		JSON.stringify({
			kind: allowedKinds.join(" | "),
			display: {
				source: "existing | supplement | none",
				supplement: "string | null"
			},
			actionSupplement: "string | null",
			reason: "string | null"
		}, null, 2)
	].join("\n");
}
function parseRecoveryDecision(raw, allowed, existingDisplay) {
	const start = raw.indexOf("{");
	const end = raw.lastIndexOf("}");
	if (start < 0 || end <= start) throw new TerminalContractError("终止意图恢复没有返回 JSON object。", "ARCH_TERMINAL_RESPONSE");
	let parsed;
	try {
		parsed = JSON.parse(raw.slice(start, end + 1));
	} catch (error) {
		throw new TerminalContractError("终止意图恢复返回了无效 JSON。", "ARCH_TERMINAL_RESPONSE", { cause: error });
	}
	const result = decisionSchema.safeParse(parsed);
	if (!result.success) throw new TerminalContractError(`终止意图恢复不符合输出结构：${result.error.issues.map((issue) => issue.message).join("; ")}`, "ARCH_TERMINAL_RESPONSE");
	const decision = result.data;
	if (!allowed.includes(decision.kind)) throw new TerminalContractError(`终止意图恢复选择了当前状态不允许的动作 ${decision.kind}。`, "ARCH_TERMINAL_UNAVAILABLE");
	const supplement = decision.display.supplement?.trim() || null;
	if (decision.display.source === "supplement" && supplement === null) throw new TerminalContractError("终止意图恢复选择 supplement，但没有给出补充内容。", "ARCH_TERMINAL_RESPONSE");
	if (decision.display.source === "existing" && existingDisplay.trim() === "") throw new TerminalContractError("终止意图恢复选择 existing，但最后一个 turn 没有用户可见文本。", "ARCH_TERMINAL_RESPONSE");
	if (supplement !== null && normalizeText(supplement) === normalizeText(existingDisplay)) throw new TerminalContractError("终止意图恢复重复输出了已有用户可见文本。", "ARCH_TERMINAL_DUPLICATE");
	const actionSupplement = decision.actionSupplement?.trim() || null;
	if (actionSupplement !== null && supplement !== null && normalizeText(actionSupplement) === normalizeText(supplement)) throw new TerminalContractError("终止意图恢复在 display 和 actionSupplement 中重复输出了同一段内容。", "ARCH_TERMINAL_DUPLICATE");
	if (decision.kind === "unknown" && (decision.reason?.trim() ?? "") === "") throw new TerminalContractError("终止意图恢复选择 unknown，但没有说明原因。", "ARCH_TERMINAL_RESPONSE");
	return {
		kind: decision.kind,
		display: {
			source: decision.display.source,
			supplement: decision.display.source === "supplement" ? supplement : null
		},
		actionSupplement,
		reason: decision.reason?.trim() || null
	};
}
function terminalIntentFor(agent, turn) {
	let found = null;
	for (const event of agent.session.snapshotEvents()) {
		const record = pluginRecordOf(event);
		if (record?.type === "plugin:dsh-gemini-team/terminal" && typeof record.data === "object" && record.data !== null && "turn" in record.data && record.data.turn === turn) {
			const data = record.data;
			found = {
				turn: data.turn,
				kind: data.kind,
				display: data.display ?? null
			};
		}
	}
	return found;
}
/**
* A concluding tool does not cancel input already queued for the next step.
* Re-stage that claimed batch so the current turn closes without another model
* step and DSH claims the batch at the start of the next turn.
*/
function terminalPreStepDecision(agent, turn, messages) {
	if (terminalIntentFor(agent, turn) === null) return null;
	for (let index = messages.length - 1; index >= 0; index -= 1) agent.inbox.prepend("next-step", messages[index]);
	return {
		kind: "enter",
		messages: []
	};
}
function recordTerminalIntent(agent, turn, kind, display) {
	const existing = terminalIntentFor(agent, turn);
	if (existing) throw new TerminalContractError(`Pollux第 ${turn} 个 turn 已经提交过终止意图 ${existing.kind}。`, "ARCH_TERMINAL_DUPLICATE");
	const text = display?.trim() || "";
	appendPluginRecord(agent.session, "plugin:dsh-gemini-team/terminal", {
		turn,
		kind,
		...text === "" ? {} : { display: text }
	});
	return {
		turn,
		kind,
		display: text === "" ? null : text
	};
}
function lastAssistantVisibleText(agent, turn) {
	const events = agent.session.snapshotEvents();
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if (event?.type !== "assistant/message" || event.data.turn !== turn) continue;
		const text = event.data.message.content.filter((block) => block.type === "text").map((block) => block.text).join("\n").trim();
		if (text !== "") return text;
	}
	return "";
}
function visibleDisplay(decision, existingDisplay) {
	switch (decision.display.source) {
		case "existing": return existingDisplay.trim();
		case "supplement": return decision.display.supplement?.trim() ?? "";
		case "none": return "";
	}
}
function actionContent(decision, existingDisplay) {
	return joinIncrements(existingDisplay, decision.display.source === "supplement" ? decision.display.supplement : null, decision.actionSupplement);
}
function appendUserDisplay(agent, turn, text) {
	const content = text.trim();
	if (content === "" || normalizeText(content) === normalizeText(lastAssistantVisibleText(agent, turn))) return;
	const events = agent.session.snapshotEvents();
	let step = 0;
	for (let index = events.length - 1; index >= 0; index -= 1) {
		const event = events[index];
		if ((event?.type === "step/start" || event?.type === "step/end") && event.data.turn === turn) {
			step = event.data.step;
			break;
		}
	}
	appendPluginRecord(agent.session, "plugin:dsh-gemini-team/user-display", {
		turn,
		step,
		text: content
	});
}
function recoveryMessage(input) {
	return createUserMessage({
		content: [{
			type: "text",
			text: recoveryPrompt(input)
		}],
		source: {
			kind: "gemini-team-terminal-recovery",
			form: "notice",
			summary: `Pollux turn ${input.turn} ended without a terminal intent`
		}
	});
}
function terminalRecoveryRequest(input) {
	if (input.header === void 0) throw new Error(`Session ${input.sessionId}: terminal recovery has no request header`);
	return {
		...input.header.config,
		messages: [...input.messages, input.recovery],
		toolHistory: input.toolHistory,
		...input.header.tools === void 0 ? {} : { tools: input.header.tools },
		sessionId: input.sessionId,
		signal: input.signal
	};
}
function joinIncrements(existing, ...increments) {
	let result = existing.trim();
	const seen = /* @__PURE__ */ new Set();
	for (const increment of increments) {
		const text = increment?.trim() ?? "";
		if (text === "") continue;
		const normalized = normalizeText(text);
		if (normalized === normalizeText(result) || seen.has(normalized)) continue;
		seen.add(normalized);
		result = result === "" ? text : `${result}\n\n${text}`;
	}
	return result;
}
function normalizeText(text) {
	return text.trim().replace(/\s+/g, " ");
}
// src/cache-guard-contract.ts
const CACHE_GUARD_QUESTION_ID = "pollux-cache-prefix";
const CACHE_GUARD_LABEL_COMPACT = "先压缩";
const CACHE_GUARD_LABEL_STOP = "停止任务";
const RESTORE_MARKER = "<!-- dsh-gemini-team:cache-guard:";
const RESTORE_SUFFIX = " -->";
function escapeCommentPayload(value) {
	return value.replaceAll("<", "\\u003c").replaceAll(">", "\\u003e");
}
function formatCacheGuardDetail(restoreText) {
	const payload = escapeCommentPayload(JSON.stringify({ restoreText }));
	return `${RESTORE_MARKER}${payload}${RESTORE_SUFFIX}`;
}
// src/host/cache-guard.ts
const CACHE_COMPACT_MAX_ATTEMPTS = 5;
const OFFICIAL_COMPACT_CANCELLED_TEXT = "Compaction cancelled.";
function compactionWasCancelled(execution) {
	return execution.result.cancelled === true || execution.result.text === OFFICIAL_COMPACT_CANCELLED_TEXT;
}
function stableJson(value) {
	const serialized = JSON.stringify(value);
	if (serialized === void 0) throw new Error("cache fingerprint value is not JSON-serializable");
	return serialized;
}
function hashOf(value) {
	return createHash("sha256").update(stableJson(value)).digest("hex");
}
function orderedTools(tools) {
	return [...tools].sort((left, right) => left.name.localeCompare(right.name));
}
function textOfSystemEvent(event) {
	if (event?.type !== "system/message") return void 0;
	return event.data.message.content.filter((block) => block.type === "text").map((block) => block.text).join("");
}
function latestSystemText(agent) {
	const events = agent.session.surface.nodes.toReversed();
	for (const seq of events) {
		const text = textOfSystemEvent(agent.session.eventAt(seq));
		if (text !== void 0) return text;
	}
	return "";
}
function fingerprintOf(input) {
	const config = stableJson(input.config);
	const tools = stableJson(input.tools);
	const toolHistory = stableJson(input.toolHistory);
	return {
		hash: hashOf({
			config,
			system: input.system,
			tools,
			toolHistory
		}),
		config,
		system: input.system,
		tools,
		toolHistory
	};
}
function sessionFingerprint(agent) {
	const header = agent.session.requestHeader();
	if (header === void 0) return void 0;
	return fingerprintOf({
		config: {
			provider: header.config.provider,
			model: header.config.model,
			reasoningEffort: header.config.reasoningEffort,
			maxTokens: header.config.maxTokens
		},
		system: latestSystemText(agent),
		tools: orderedTools(header.tools ?? []),
		toolHistory: agent.session.toolHistory()
	});
}
function changeReasons(previous, current) {
	const reasons = [];
	if (previous.config !== current.config) reasons.push("模型或推理配置");
	if (previous.system !== current.system) reasons.push("Pollux提示词");
	if (previous.tools !== current.tools) reasons.push("工具定义");
	if (previous.toolHistory !== current.toolHistory) reasons.push("工具历史");
	return reasons;
}
function restoreTextOf(messages) {
	return messages.filter((message) => message.source.kind === "user").map((message) => message.content.filter((block) => block.type === "text").map((block) => block.text).join("")).filter((text) => text !== "").join("\n\n");
}
function formatTokenCount(value) {
	if (value < 1e3) return String(value);
	if (value < 1e6) return `${Math.round(value / 100) / 10}K`;
	return `${Math.round(value / 1e5) / 10}M`;
}
var CacheGuard = class {
	ctx;
	replayTokens;
	silentMode;
	baselines = /* @__PURE__ */ new WeakMap();
	constructor(ctx, replayTokens, silentMode = () => false) {
		this.ctx = ctx;
		this.replayTokens = replayTokens;
		this.silentMode = silentMode;
	}
	async guard(input) {
		if (input.role !== "pollux" || input.step !== 1 || input.decision.kind !== "enter") return input.decision;
		const current = await this.currentFingerprint(input.agent, input.selection, input.signal);
		const previous = this.baselines.get(input.agent) ?? sessionFingerprint(input.agent);
		if (previous === void 0) {
			this.baselines.set(input.agent, current);
			return input.decision;
		}
		if (previous.hash === current.hash) return input.decision;
		const preview = this.previewCompaction(input.agent);
		if (preview === null || preview.shadowedTokenCount <= 0) {
			this.baselines.set(input.agent, current);
			return input.decision;
		}
		if (this.silentMode(input.agent.id)) {
			this.baselines.set(input.agent, current);
			this.deferCompaction(input.agent, input.messages);
			return { kind: "reject" };
		}
		const reasons = changeReasons(previous, current);
		const contextTokens = this.actualContextTokens(input.agent);
		const contextSummary = contextTokens === void 0 ? "" : `当前上下文 ${formatTokenCount(contextTokens)}，本次需压缩 ${formatTokenCount(preview.shadowedTokenCount)}。`;
		const selected = (await this.ctx.userQuestions.ask({
			agent: input.agent,
			signal: input.signal,
			questions: [{
				id: CACHE_GUARD_QUESTION_ID,
				header: "缓存可能失效",
				question: `Pollux的请求前缀发生变化（${reasons.join("、")}），现有缓存可能无法复用。${contextSummary}是否先压缩当前上下文？`,
				detail: formatCacheGuardDetail(restoreTextOf(input.messages)),
				options: [{
					label: CACHE_GUARD_LABEL_COMPACT,
					description: "先压缩 Pollux 上下文，压缩成功后再开始本次 turn。"
				}, {
					label: CACHE_GUARD_LABEL_STOP,
					description: "停止本次操作，并把输入还原到输入框。"
				}]
			}]
		})).answers.find((item) => item.id === CACHE_GUARD_QUESTION_ID)?.selected[0];
		if (selected === void 0) {
			this.baselines.set(input.agent, current);
			return input.decision;
		}
		if (selected === "停止任务") return { kind: "reject" };
		if (selected !== "先压缩") throw new Error(`缓存前缀选择无效：${String(selected)}`);
		this.baselines.set(input.agent, current);
		this.deferCompaction(input.agent, input.messages);
		return { kind: "reject" };
	}
	actualContextTokens(agent) {
		const pressureTokens = this.ctx.tokenMeter.contextPressure(agent.session).pressureTokens;
		if (pressureTokens === void 0) return void 0;
		return pressureTokens + this.replayTokens(agent.session);
	}
	previewCompaction(agent) {
		const compaction = this.ctx.agentPresets.serviceFor(agent, "compaction");
		if (compaction === void 0) throw new Error("Pollux当前没有可用于缓存预检的压缩服务");
		if (typeof compaction.previewCompactNow !== "function") throw new Error("Pollux当前压缩服务不支持缓存预检");
		return compaction.previewCompactNow(agent);
	}
	async currentFingerprint(agent, selection, signal) {
		const toolStep = ToolStep.capture(agent.ctx.tools, agent);
		const assembly = await agent.ctx.systemPrompt.assemble({
			...assembleContextFor(agent, signal),
			modelSelection: selection,
			toolStep
		});
		return fingerprintOf({
			config: {
				provider: selection.provider,
				model: selection.model,
				reasoningEffort: selection.reasoningEffort,
				maxTokens: agent.session.requestHeader()?.config.maxTokens
			},
			system: renderPrompt(assembly),
			tools: orderedTools(assembly.tools),
			toolHistory: agent.session.toolHistory()
		});
	}
	deferCompaction(agent, messages) {
		(async () => {
			let commands;
			try {
				await agent.whenIdle();
				commands = this.ctx.get("commands");
				if (commands === void 0) throw new Error("Pollux当前没有可用的命令服务");
				let attempts = 0;
				let lastError = "";
				let compacted = false;
				while (attempts < CACHE_COMPACT_MAX_ATTEMPTS) {
					attempts += 1;
					let execution;
					try {
						execution = await commands.execute(agent, "/compact", [], new AbortController().signal);
					} catch (error) {
						lastError = error instanceof Error ? error.message : String(error);
						continue;
					}
					if (execution === void 0) throw new Error("Pollux当前没有可执行的 /compact 命令");
					if (execution.result.kind === "error") {
						if (compactionWasCancelled(execution)) throw new Error("缓存前缀压缩已取消");
						lastError = execution.result.text ?? "/compact 失败";
						continue;
					}
					compacted = true;
					break;
				}
				if (!compacted) throw new Error(`已尝试 ${CACHE_COMPACT_MAX_ATTEMPTS} 次；最后原因：${lastError}`);
				try {
					this.requeue(agent, messages);
				} catch (error) {
					const text = error instanceof Error ? error.message : String(error);
					throw new Error(`压缩成功，但原输入重排失败：${text}`);
				}
			} catch (error) {
				const text = error instanceof Error ? error.message : String(error);
				appendUserDisplay(agent, this.ctx.agents.turnBoundaryOf(agent.session).lastTurn, `缓存前缀压缩失败：${text}`);
			}
		})();
	}
	requeue(agent, messages) {
		const [first, ...rest] = messages;
		if (first === void 0) return;
		agent.send(first, "next-turn", true);
		for (const message of rest) agent.send(message, "next-turn", false);
	}
};
// src/host/silent-mode.ts
const SILENT_MODE_ROUTE = "/api/dsh-gemini-team/silent-mode";
function json$5(value) {
	return Response.json(value, { headers: { "cache-control": "no-store" } });
}
function error$2(code, message) {
	return json$5({
		ok: false,
		error: {
			code,
			message
		}
	});
}
function recordOf$4(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
/** Process-local per-session opt-in. Reloading the plugin resets all entries. */
var SilentModeStore = class {
	enabled = /* @__PURE__ */ new Set();
	isEnabled(sessionId) {
		return this.enabled.has(sessionId);
	}
	setEnabled(sessionId, enabled) {
		if (enabled) this.enabled.add(sessionId);
		else this.enabled.delete(sessionId);
	}
};
function watchSilentMode(ctx, modes) {
	ctx.inject(["connection"], (c) => {
		const connection = c.get("connection");
		const register = connection?.fetch?.register;
		if (typeof register !== "function") return;
		c.effect(() => register.call(connection?.fetch, {
			path: SILENT_MODE_ROUTE,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				let body;
				try {
					body = recordOf$4(await request.json());
				} catch {
					return error$2("dsh-gemini-team/bad-request", "body is not JSON");
				}
				if (body === null) return error$2("dsh-gemini-team/bad-request", "body must be an object");
				const sessionId = body.sessionId;
				if (typeof sessionId !== "string" || sessionId === "") return error$2("dsh-gemini-team/bad-request", "missing sessionId");
				if (Object.hasOwn(body, "enabled") && typeof body.enabled !== "boolean") return error$2("dsh-gemini-team/bad-request", "enabled must be a boolean");
				if (Object.hasOwn(body, "enabled")) modes.setEnabled(sessionId, body.enabled);
				return json$5({
					ok: true,
					value: { enabled: modes.isEnabled(sessionId) }
				});
			}
		}), "dsh-gemini-team: silent mode route");
	});
}
// src/host/castor-boundary.ts
const BOUNDARY_TOOL = "notify_pollux";
function boundaryArguments(reason) {
	return JSON.stringify({
		goal: reason,
		status: reason
	});
}
var CastorBoundary = class {
	ctx;
	checkpoint;
	pending = /* @__PURE__ */ new WeakSet();
	constructor(ctx, checkpoint) {
		this.ctx = ctx;
		this.checkpoint = checkpoint;
	}
	install(agent) {
		const stopCompaction = agent.ctx.on("session/event", (session, event) => {
			if (session !== agent.session || event.type !== "compaction/end" || event.data.error !== void 0) return;
			this.pending.add(agent);
		});
		const stopRequest = agent.ctx.on("agent/request", async (payload, next) => {
			const config = await next();
			if (payload.agent === agent) await this.inject(agent, payload.turn, payload.step, config.provider, config.model, payload.signal);
			return config;
		}, { prepend: true });
		return () => {
			stopRequest();
			stopCompaction();
			this.pending.delete(agent);
		};
	}
	async inject(agent, turn, step, provider, model, signal) {
		if (!this.pending.has(agent)) return;
		if (provider === "" || model === "") throw new Error(`Session ${agent.id}: cannot inject notify_pollux boundary without a model route`);
		await this.commitSystemHead(agent, turn, step, signal);
		const reason = "压缩成功";
		const args = boundaryArguments(reason);
		const callId = ToolCallId(`gemini-team-boundary-${randomUUID()}`);
		const assistant = createAssistantMessage({
			content: [{
				type: "tool-call",
				id: callId,
				name: BOUNDARY_TOOL,
				arguments: args
			}],
			source: {
				provider,
				model
			}
		});
		const result = createToolResultMessage({
			callId,
			content: [{
				type: "text",
				text: reason
			}],
			isError: false
		});
		agent.session.append("assistant/message", {
			turn,
			step,
			message: assistant,
			stream: []
		}, { surfaceOp: "append" });
		const call = agent.session.append("tool/call", {
			turn,
			step,
			callId,
			name: BOUNDARY_TOOL,
			arguments: args
		});
		agent.session.append("tool/result", {
			turn,
			step,
			message: result
		}, {
			surfaceOp: "append",
			sourceEventSeqs: [call.seq]
		});
		this.pending.delete(agent);
		this.checkpoint.resetAnchor(agent);
		this.ctx.logger.info(`gemini-team injected notify_pollux boundary: session=${agent.id} turn=${turn} step=${step} reason=${reason}`);
	}
	async commitSystemHead(agent, turn, step, signal) {
		if (agent.session.surface.systemNodes.length > 0) return;
		if (agent.session.surface.nodes.length > 0) throw new Error(`Session ${agent.id}: cannot commit a protected system head after surface content already exists`);
		const selection = agent.model.current();
		if (selection === void 0) throw new Error(`Session ${agent.id}: cannot commit system prompt without a model selection`);
		const assembly = await agent.ctx.systemPrompt.assemble({
			...assembleContextFor(agent, signal),
			modelSelection: selection,
			toolStep: ToolStep.capture(agent.ctx.tools, agent)
		});
		for (const update of assembly.systemUpdates(false)) agent.session.append("system/message", {
			turn,
			step,
			message: update.message
		}, update.intent);
		if (agent.session.surface.systemNodes.length === 0) throw new Error(`Session ${agent.id}: system prompt did not commit a protected surface head`);
	}
};
// src/host/replay-context.ts
const replayContextStateSchema = z.object({
	totalTokens: z.number().int().nonnegative(),
	surfaceSeqs: z.array(z.number().int().nonnegative()),
	entries: z.array(z.object({
		seq: z.number().int().nonnegative(),
		tokens: z.number().int().nonnegative()
	}).strict())
}).strict();
const replayContextViewSchema = z.number().int().nonnegative();
function replayTokensOf(event) {
	if (!isSurfaceEvent(event)) return 0;
	const message = deriveEventMessage(event);
	return message === null ? 0 : estimateReplayStateTokens(message);
}
/** Replay tokens visible on the surface through one historical event index. */
function replayContextTokensThrough(events, throughIndex) {
	const surface = [];
	for (let index = 0; index <= throughIndex; index += 1) {
		const event = events[index];
		if (event === void 0 || !isSurfaceEvent(event)) continue;
		const tokens = replayTokensOf(event);
		const op = event.surfaceOp;
		if (op === "append") {
			surface.push({
				seq: Number(event.seq),
				tokens
			});
			continue;
		}
		const start = Number(op.startSeq);
		const end = Number(op.endSeq);
		const startIndex = surface.findIndex((entry) => entry.seq === start);
		const endIndex = surface.findIndex((entry) => entry.seq === end);
		if (startIndex === -1 || endIndex === -1 || startIndex > endIndex) throw new Error(`pollux replay context: invalid replacement ${start}-${end} at seq ${event.seq}`);
		surface.splice(startIndex, endIndex - startIndex + 1, {
			seq: Number(event.seq),
			tokens
		});
	}
	return surface.reduce((total, entry) => total + entry.tokens, 0);
}
const replayContextProjectionDefinition = {
	key: "geminiReplayContext",
	stateVersion: 1,
	stateSchema: replayContextStateSchema,
	init: () => ({
		totalTokens: 0,
		surfaceSeqs: [],
		entries: []
	}),
	apply: (state, event) => {
		if (!isSurfaceEvent(event)) return state;
		const tokens = replayTokensOf(event);
		const op = event.surfaceOp;
		if (op === "append") return {
			totalTokens: state.totalTokens + tokens,
			surfaceSeqs: [...state.surfaceSeqs, Number(event.seq)],
			entries: tokens === 0 ? state.entries : [...state.entries, {
				seq: Number(event.seq),
				tokens
			}]
		};
		const start = Number(op.startSeq);
		const end = Number(op.endSeq);
		const startIndex = state.surfaceSeqs.indexOf(start);
		const endIndex = state.surfaceSeqs.indexOf(end);
		if (startIndex === -1 || endIndex === -1 || startIndex > endIndex) throw new Error(`pollux replay context: invalid replacement ${start}-${end} at seq ${event.seq}`);
		const removedSeqs = new Set(state.surfaceSeqs.slice(startIndex, endIndex + 1));
		const retained = state.entries.filter((entry) => !removedSeqs.has(entry.seq));
		const removedTokens = state.entries.reduce((total, entry) => removedSeqs.has(entry.seq) ? total + entry.tokens : total, 0);
		const surfaceSeqs = [...state.surfaceSeqs];
		surfaceSeqs.splice(startIndex, endIndex - startIndex + 1, Number(event.seq));
		const entries = tokens === 0 ? retained : [...retained, {
			seq: Number(event.seq),
			tokens
		}];
		return {
			totalTokens: state.totalTokens - removedTokens + tokens,
			surfaceSeqs,
			entries
		};
	},
	wire: {
		viewSchema: replayContextViewSchema,
		view: (state) => state.totalTokens
	}
};
// src/host/context-checkpoint.ts
const CONTEXT_GROWTH_LIMIT = 24e3;
var ContextCheckpoint = class {
	ctx;
	store;
	replayTokens;
	states = /* @__PURE__ */ new Map();
	writeChains = /* @__PURE__ */ new Map();
	constructor(ctx, store, replayTokens = () => 0) {
		this.ctx = ctx;
		this.store = store;
		this.replayTokens = replayTokens;
	}
	stateOf(key) {
		const current = this.states.get(key);
		if (current !== void 0) return current;
		const persisted = this.store?.readCheckpoint(key);
		if (persisted === void 0 || persisted === null) return void 0;
		this.states.set(key, persisted);
		return persisted;
	}
	save(key, state) {
		this.states.set(key, state);
		if (this.store === void 0) return;
		const next = (this.writeChains.get(key) ?? Promise.resolve()).then(() => this.store?.writeCheckpoint(key, state)).then(() => void 0);
		this.writeChains.set(key, next);
		next.finally(() => {
			if (this.writeChains.get(key) === next) this.writeChains.delete(key);
		});
	}
	installGuard() {
		return this.ctx.tools.guard((execution) => this.guard(execution));
	}
	initialAnchor(agent) {
		const events = agent.session.snapshotEvents();
		const callNames = /* @__PURE__ */ new Map();
		for (const event of events) if (event.type === "tool/call") callNames.set(String(event.data.callId), event.data.name);
		const usageAfter = (index) => {
			for (let next = index + 1; next < events.length; next += 1) {
				const candidate = events[next];
				if (candidate?.type !== "assistant/message" || candidate.data.usage === void 0) continue;
				const usage = candidate.data.usage;
				return {
					tokens: usage.inputTokens + usage.outputTokens + (usage.cacheReadTokens ?? 0) + (usage.cacheWriteTokens ?? 0),
					index: next
				};
			}
			throw new Error(`Session ${agent.session.id}: checkpoint boundary has no subsequent assistant usage`);
		};
		for (let index = events.length - 1; index >= 0; index -= 1) {
			const event = events[index];
			if (event?.type === "tool/result") {
				const message = event.data.message;
				const text = message.content.filter((block) => block.type === "text").map((block) => block.text).join("");
				const callId = message.source.kind === "tool" ? String(message.source.callId) : "";
				if (text === "压缩成功" || text.startsWith("已通知 Pollux。") && callNames.get(callId) === "notify_pollux") {
					const anchor = usageAfter(index);
					return anchor.tokens + replayContextTokensThrough(events, anchor.index);
				}
			}
			if (event?.type === "compaction/end") {
				const anchor = usageAfter(index);
				return anchor.tokens + replayContextTokensThrough(events, anchor.index);
			}
		}
		return null;
	}
	actualContextTokens(agent) {
		return this.ctx.tokenMeter.measure(agent.session).totalTokens + this.replayTokens(agent.session);
	}
	observe(agent, turn, step) {
		const stateKey = agent.session.id;
		const previous = this.stateOf(stateKey);
		if (previous === void 0) {
			const totalTokens = this.actualContextTokens(agent);
			const anchorTokens = this.initialAnchor(agent) ?? totalTokens;
			this.save(stateKey, {
				schemaVersion: 1,
				anchorTokens,
				pending: totalTokens - anchorTokens >= CONTEXT_GROWTH_LIMIT,
				reanchor: false,
				interrupted: []
			});
			return;
		}
		const totalTokens = this.actualContextTokens(agent);
		if (previous.reanchor) {
			this.save(stateKey, {
				...previous,
				anchorTokens: totalTokens,
				reanchor: false
			});
			return;
		}
		if (previous.pending) return;
		if (totalTokens - previous.anchorTokens < 24e3) return;
		this.save(stateKey, {
			...previous,
			pending: true
		});
	}
	pendingOf(agent) {
		return agent !== void 0 && this.stateOf(agent.session.id)?.pending === true;
	}
	resetAnchor(agent) {
		if (agent === void 0) return;
		const state = this.stateOf(agent.session.id);
		if (state === void 0) return;
		this.save(agent.session.id, {
			...state,
			anchorTokens: this.actualContextTokens(agent),
			reanchor: false
		});
	}
	consume(agent) {
		if (agent === void 0) return;
		const state = this.stateOf(agent.session.id);
		if (state === void 0) return;
		this.save(agent.session.id, {
			...state,
			pending: false,
			reanchor: true,
			interrupted: []
		});
	}
	interruptedOf(agent) {
		return agent === void 0 ? [] : [...this.stateOf(agent.session.id)?.interrupted ?? []];
	}
	guard(execution) {
		const agent = execution.agent;
		if (agent === void 0 || execution.name === "notify_pollux") return void 0;
		if (this.ctx.agentPresets.composedPreset(agent.ctx) !== "castor") return void 0;
		const state = this.stateOf(agent.session.id);
		if (state?.pending !== true) return void 0;
		this.save(agent.session.id, {
			...state,
			interrupted: [...state.interrupted, {
				name: execution.name,
				arguments: execution.arguments
			}]
		});
		return "上下文增长已达到检查点。先调用 notify_pollux，总结最近一次 notify_pollux 工具结果之后的执行情况。goal 写这段原本要完成什么，status 写实际完成了什么、还剩什么和有哪些限制；本次被拦截的工具调用会在汇报后继续。";
	}
};
// src/state/ledger-rules.ts
/** Each team channel permits at most one open interaction in total (both object directions). */
const singleOpenLedgerChannels = /* @__PURE__ */ new Set(["work", "question"]);
const teamLedgerChannels = /* @__PURE__ */ new Set(["work", "question"]);
const ledgerRoutes = /* @__PURE__ */ new Set([
	"user:pollux",
	"pollux:user",
	"pollux:castor",
	"castor:pollux"
]);
/** The sole definition of which peer-to-peer directions can open on each team channel. */
function teamLedgerRoute(channel, from, to) {
	if (channel === "work") return from === "pollux" && to === "castor" ? {
		channel,
		from,
		to
	} : null;
	return from === "pollux" && to === "castor" || from === "castor" && to === "pollux" ? {
		channel,
		from,
		to
	} : null;
}
/** A work obligation is fulfilled/closed by Castor → Pollux; question is closed in the reverse direction. */
function teamLedgerCloseRoute(channel, from, to) {
	if (channel === "work") return from === "castor" && to === "pollux" ? {
		channel,
		from,
		to
	} : null;
	return teamLedgerRoute(channel, from, to);
}
function teamLedgerRouteKey(channel, from, to) {
	return `${channel}:${from}:${to}`;
}
/** Work always belongs to Pollux → Castor. Question carries its opening direction explicitly. */
function openingDirectionOfInteraction(interaction) {
	return teamLedgerRoute(interaction.channel, interaction.from, interaction.to);
}
function entryKey(entry) {
	return `${entry.node}:${entry.peer}:${entry.channel}`;
}
function isLedgerRoute(from, to) {
	return from !== to && ledgerRoutes.has(`${from}:${to}`);
}
/** An interaction is open exactly when the matching opposite balance pair is open. */
function hasMatchingLedgerBalance(ledger, interaction) {
	return ledger.entries.some((entry) => entry.node === interaction.to && entry.peer === interaction.from && entry.channel === interaction.channel && entry.balance === 1) && ledger.entries.some((entry) => entry.node === interaction.from && entry.peer === interaction.to && entry.channel === interaction.channel && entry.balance === -1);
}
/** Derive the opening pair from a responder-facing entry; entries themselves never contain the direction. */
function openingPairOfPositiveEntry(entry, sign) {
	if (entry.channel === "user") return null;
	const from = entry.channel === "work" ? "pollux" : sign === 1 ? entry.peer : entry.node;
	const to = entry.channel === "work" ? "castor" : sign === 1 ? entry.node : entry.peer;
	return teamLedgerRoute(entry.channel, from, to) === null ? null : {
		from,
		to
	};
}
/**
* Single validation source for both ledger creation/update and strict reads.
* Interactions are independent facts: validate every positive entry once against its
* matching reverse negative entry and the interaction that opened it.
*/
function ledgerIssues(ledger) {
	const issues = [];
	const entries = /* @__PURE__ */ new Map();
	const duplicateEntries = /* @__PURE__ */ new Set();
	for (const entry of ledger.entries) {
		const key = entryKey(entry);
		if (entries.has(key) && !duplicateEntries.has(key)) {
			issues.push({
				path: ["entries"],
				message: `Duplicate ledger entry ${key}`
			});
			duplicateEntries.add(key);
		}
		if (!entries.has(key)) entries.set(key, entry);
	}
	const interactionsByKey = /* @__PURE__ */ new Map();
	for (const interaction of ledger.interactions) {
		const key = teamLedgerRouteKey(interaction.channel, interaction.from, interaction.to);
		if (interactionsByKey.has(key)) issues.push({
			path: ["interactions"],
			message: `Duplicate ledger interaction ${key}`
		});
		if (!interactionsByKey.has(key)) interactionsByKey.set(key, interaction);
		if (openingDirectionOfInteraction(interaction) === null) issues.push({
			path: ["interactions"],
			message: `Invalid ${interaction.channel} interaction ${key}`
		});
		if (interaction.body.trim() === "") issues.push({
			path: ["interactions"],
			message: `Interaction ${key} requires a non-empty body`
		});
		for (const correction of interaction.corrections) {
			if (correction.by !== interaction.from && correction.by !== interaction.to) issues.push({
				path: ["interactions"],
				message: `Correction by ${correction.by} does not belong to ${key}`
			});
			if (correction.content.trim() === "") issues.push({
				path: ["interactions"],
				message: `Correction for ${key} requires a non-empty content`
			});
		}
	}
	for (const entry of ledger.entries) {
		if (entry.channel === "user") continue;
		const key = entryKey(entry);
		if (Math.abs(entry.balance) > 1) issues.push({
			path: ["entries"],
			message: `Entry ${key} has balance ${entry.balance}`
		});
		if (entry.balance === 1 && !teamLedgerRoute(entry.channel, entry.peer, entry.node)) issues.push({
			path: ["entries"],
			message: `Entry ${key} has an invalid channel route`
		});
		if (entry.balance !== 1) continue;
		const opening = teamLedgerRoute(entry.channel, entry.peer, entry.node);
		if (opening === null) continue;
		const interactionKey = teamLedgerRouteKey(opening.channel, opening.from, opening.to);
		if (!interactionsByKey.has(interactionKey)) issues.push({
			path: ["interactions"],
			message: `Missing open interaction for ${interactionKey}`
		});
	}
	for (const interaction of ledger.interactions) {
		const key = teamLedgerRouteKey(interaction.channel, interaction.from, interaction.to);
		if (!hasMatchingLedgerBalance(ledger, interaction)) issues.push({
			path: ["interactions"],
			message: `Open interaction ${key} has no matching open balance`
		});
	}
	for (const entry of ledger.entries) {
		if (entry.channel === "user" || entry.balance === 0) continue;
		const reverse = entries.get(entryKey({
			node: entry.peer,
			peer: entry.node,
			channel: entry.channel
		}));
		if (reverse === void 0 || reverse.balance !== -entry.balance) issues.push({
			path: ["entries"],
			message: `Entry ${entryKey(entry)} has no matching reverse`
		});
	}
	for (const channel of singleOpenLedgerChannels) {
		const first = ledger.interactions.find((interaction) => interaction.channel === channel);
		const second = first === void 0 ? void 0 : ledger.interactions.find((interaction) => interaction.channel === channel && interaction !== first);
		if (first !== void 0 && second !== void 0) issues.push({
			path: ["interactions"],
			message: `Multiple open ${channel} interactions: ${teamLedgerRouteKey(second.channel, second.from, second.to)}`
		});
	}
	return issues;
}
// src/state/schema.ts
const teamRoles = ["pollux", "castor"];
z.enum(teamRoles);
const castorHandoffKinds = ["ask", "reply"];
const ledgerNodes = [
	"user",
	"pollux",
	"castor"
];
const ledgerChannels = [
	"work",
	"question",
	"user"
];
const ledgerNodeSchema = z.enum(ledgerNodes);
const ledgerChannelSchema = z.enum(ledgerChannels);
const id = z.string().min(1);
const castorBinding = z.strictObject({
	childId: id,
	messageId: id.optional()
});
const rolePromptOverridesSchema = z.strictObject({
	pollux: z.string().optional(),
	castor: z.string().optional()
});
const base = z.object({
	schemaVersion: z.literal(1),
	revision: z.int().positive(),
	rootSessionId: id,
	sessionId: id
});
const snapshotSchema = z.union([base.extend({
	role: z.literal("pollux"),
	activeTask: z.boolean().optional(),
	waitingUser: z.boolean().optional(),
	taskList: z.string().optional(),
	castor: castorBinding.optional()
}), base.extend({ role: z.literal("castor") })]).superRefine((state, context) => {
	if (state.role === "pollux") {
		if (state.sessionId !== state.rootSessionId) context.addIssue({
			code: "custom",
			path: ["rootSessionId"],
			message: "Pollux must own the root Session"
		});
		if (state.castor?.childId === state.sessionId) context.addIssue({
			code: "custom",
			path: ["castor", "childId"],
			message: "Castor must use a different Session"
		});
		return;
	}
	if (state.sessionId === state.rootSessionId) context.addIssue({
		code: "custom",
		path: ["rootSessionId"],
		message: "Castor cannot own the root Session"
	});
});
const checkpointStateSchema = z.strictObject({
	schemaVersion: z.literal(1),
	anchorTokens: z.number().int().nonnegative(),
	pending: z.boolean(),
	reanchor: z.boolean(),
	interrupted: z.array(z.strictObject({
		name: z.string().min(1),
		arguments: z.unknown()
	}))
});
const ledgerEntry = z.strictObject({
	node: ledgerNodeSchema,
	peer: ledgerNodeSchema,
	channel: ledgerChannelSchema,
	balance: z.int()
});
const ledgerCorrectionSchema = z.strictObject({
	at: z.int().nonnegative(),
	by: ledgerNodeSchema,
	content: z.string()
});
const ledgerInteractionSchema = z.strictObject({
	channel: z.enum(["work", "question"]),
	from: ledgerNodeSchema,
	to: ledgerNodeSchema,
	body: z.string(),
	createdAt: z.int().nonnegative(),
	corrections: z.array(ledgerCorrectionSchema)
});
const legacyLedgerSchema = z.strictObject({
	schemaVersion: z.literal(1),
	revision: z.int().positive(),
	rootSessionId: id,
	entries: z.array(ledgerEntry)
});
const ledgerSchema = z.strictObject({
	schemaVersion: z.literal(1),
	revision: z.int().positive(),
	balanceRevision: z.int().positive(),
	rootSessionId: id,
	entries: z.array(ledgerEntry),
	interactions: z.array(ledgerInteractionSchema)
}).superRefine((ledger, context) => {
	for (const issue of ledgerIssues(ledger)) context.addIssue({
		code: "custom",
		path: issue.path,
		message: issue.message
	});
});
const storedLedgerSchema = z.union([legacyLedgerSchema, ledgerSchema]);
const geminiTeamDomainSpec = defineDomain({
	name: "gemini_team",
	version: 1,
	layout: "per-record",
	global: {
		schema: rolePromptOverridesSchema,
		initial: {}
	},
	tables: {
		sessions: domainTable(snapshotSchema),
		ledgers: domainTable(storedLedgerSchema),
		checkpoints: domainTable(checkpointStateSchema)
	}
});
// src/ledger-view.ts
const ledgerRoleNames = {
	pollux: "Pollux",
	castor: "Castor"
};
const ledgerChannelLabels = {
	work: "工作",
	question: "问答",
	user: "用户"
};
function isTeamRole(value) {
	return teamRoles.includes(value);
}
function interactionOf(ledger, channel, from, to) {
	return ledger.interactions.find((item) => item.channel === channel && item.from === from && item.to === to);
}
function channelDetails(channel) {
	if (channel === "work") return "work：Pollux 分派给 Castor；Castor 用 report_pollux_result 或 report_pollux_failure 结清。";
	if (channel === "question") return "question：一方提问，对方用 ask_castor/reply_castor 或 team_handoff(ask/reply) 结清。";
	return "user：用户与 Pollux 的对话；在 Pollux 本轮收尾时自动结清，不保存正文、不计入团队净额。";
}
function renderPersonalLedger(input) {
	const { role, ledger } = input;
	const lines = [
		`个人账本（以 ${ledgerRoleNames[role]} / ${role} 为中心）`,
		`当前角色：${role}`,
		""
	];
	const entries = (ledger?.entries ?? []).filter((entry) => entry.node === role && entry.balance !== 0);
	const teamEntries = entries.filter((entry) => entry.channel !== "user");
	const total = teamEntries.reduce((sum, entry) => sum + entry.balance, 0);
	const waitingForReply = teamEntries.filter((entry) => entry.balance < 0 && entry.channel === "question").length;
	const waitingForWork = teamEntries.filter((entry) => entry.balance < 0 && entry.channel === "work").length;
	const owesReply = teamEntries.filter((entry) => entry.balance > 0 && entry.channel === "question").length;
	const owesWork = teamEntries.filter((entry) => entry.balance > 0 && entry.channel === "work").length;
	lines.push(`团队净额：${total}`);
	lines.push(`我待回应：${owesReply} 个问答 · ${owesWork} 项工作；我在等待：${waitingForReply} 个问答 · ${waitingForWork} 项工作`);
	const userEntry = entries.find((entry) => entry.channel === "user");
	if (userEntry) lines.push(`用户通道余额：${userEntry.balance}（不计入团队净额；Pollux 回合结束时逐笔结清，不保存正文）`);
	lines.push("");
	if (teamEntries.length === 0) {
		lines.push("当前没有需要回应的团队通道。");
		return lines.join("\n");
	}
	for (const entry of teamEntries) {
		const channel = entry.channel;
		const opening = openingPairOfPositiveEntry(entry, entry.balance > 0 ? 1 : -1);
		if (opening === null) continue;
		const from = opening.from;
		const to = opening.to;
		const label = ledgerChannelLabels[channel];
		const toward = entry.balance > 0 ? "待你回应" : "你在等待";
		lines.push(`## ${label}（${toward}）`);
		lines.push(`方向：${ledgerRoleNames[from]} → ${ledgerRoleNames[to]}（${from} → ${to}）`);
		lines.push(`余额：${entry.balance}`);
		lines.push(`处理指引：${channelDetails(channel)}`);
		const item = interactionOf(ledger, channel, from, to);
		if (item) {
			lines.push(`正文（原始内容）：`);
			lines.push(item.body);
			lines.push(`创建时间：${new Date(item.createdAt).toISOString()}`);
			if (item.corrections.length > 0) {
				lines.push(`纠正记录（${item.corrections.length}）：`);
				for (const correction of item.corrections) lines.push(`- [${new Date(correction.at).toISOString()}] ${correction.by}：${correction.content}`);
			}
		} else lines.push("正文：旧格式账本未保存正文，不猜测、不自动迁移；如需清理请按团队恢复流程处理。");
		lines.push("");
	}
	return lines.join("\n").trimEnd();
}
function ledgerViewOf(input) {
	const { ledger, personalRole } = input;
	const items = [];
	for (const entry of ledger?.entries ?? []) {
		if (entry.channel === "user" || entry.balance !== 1) continue;
		const channel = entry.channel;
		const opening = openingPairOfPositiveEntry(entry, 1);
		if (opening === null) continue;
		const { from, to } = opening;
		const item = interactionOf(ledger, channel, from, to);
		items.push({
			channel,
			from,
			to,
			fromName: ledgerRoleNames[from],
			toName: ledgerRoleNames[to],
			balance: 1,
			status: "awaiting_response",
			body: item?.body ?? null,
			createdAt: item?.createdAt ?? null,
			corrections: item?.corrections ?? [],
			guidance: channelDetails(channel)
		});
	}
	const activeRole = personalRole ?? input.senderRole;
	const allEntries = (ledger?.entries ?? []).filter((entry) => entry.node === activeRole && entry.balance !== 0);
	const teamEntries = allEntries.filter((entry) => entry.channel !== "user");
	const personalEntries = allEntries.map((entry) => {
		const isTeam = entry.channel !== "user";
		const channel = entry.channel;
		const teamChannel = entry.channel;
		const opening = openingPairOfPositiveEntry(entry, entry.balance > 0 ? 1 : -1) ?? {
			from: entry.peer,
			to: entry.node
		};
		const from = opening.from;
		const to = opening.to;
		const item = isTeam ? interactionOf(ledger, teamChannel, from, to) : void 0;
		return {
			peer: entry.peer,
			peerName: isTeamRole(entry.peer) ? ledgerRoleNames[entry.peer] : null,
			channel,
			balance: entry.balance,
			from,
			to,
			status: entry.balance > 0 ? "awaiting_response" : "waiting",
			body: item?.body ?? null,
			createdAt: item?.createdAt ?? null,
			corrections: item?.corrections ?? [],
			guidance: channelDetails(channel)
		};
	});
	const teamNet = teamEntries.reduce((sum, entry) => sum + entry.balance, 0);
	return {
		rootSessionId: input.rootSessionId,
		sessionId: input.sessionId,
		role: input.senderRole,
		ledgerRevision: ledger?.revision ?? 0,
		balanceRevision: ledger?.balanceRevision ?? 0,
		initialized: ledger !== null,
		roles: input.roles,
		teamTotal: (ledger?.entries ?? []).filter((entry) => entry.channel !== "user").reduce((sum, entry) => sum + entry.balance, 0),
		items,
		personal: {
			role: activeRole,
			name: ledgerRoleNames[activeRole],
			teamNet,
			userBalance: allEntries.filter((entry) => entry.channel === "user").reduce((sum, entry) => sum + entry.balance, 0),
			owesReply: teamEntries.filter((entry) => entry.channel === "question" && entry.balance > 0).length,
			owesWork: teamEntries.filter((entry) => entry.channel === "work" && entry.balance > 0).length,
			waitingForReply: teamEntries.filter((entry) => entry.channel === "question" && entry.balance < 0).length,
			waitingForWork: teamEntries.filter((entry) => entry.channel === "work" && entry.balance < 0).length,
			entries: personalEntries
		},
		text: renderPersonalLedger({
			role: activeRole,
			ledger
		})
	};
}
// src/host/ledger-state.ts
const LEDGER_STATE_ROUTE = "/api/dsh-gemini-team/state";
const TEAM_RESET_ROUTE = "/api/dsh-gemini-team/reset";
function modelLabel(selection) {
	if (selection === void 0) return null;
	const effort = selection.reasoningEffort === void 0 ? "" : ` · ${String(selection.reasoningEffort)}`;
	return `${selection.provider}/${selection.model}${effort}`;
}
function projectedModelSelection(value) {
	const modelSelection = recordOf$3(recordOf$3(value)?.modelSelection);
	if (modelSelection === null) return void 0;
	const selected = recordOf$3(modelSelection.pending) ?? recordOf$3(modelSelection.next) ?? recordOf$3(modelSelection.lastUsed);
	if (selected === null || typeof selected.provider !== "string" || selected.provider === "" || typeof selected.model !== "string" || selected.model === "") return;
	return {
		provider: selected.provider,
		model: selected.model,
		...selected.reasoningEffort === void 0 ? {} : { reasoningEffort: selected.reasoningEffort }
	};
}
function json$4(value) {
	return Response.json(value, { headers: { "cache-control": "no-store" } });
}
function error$1(code, message) {
	return json$4({
		ok: false,
		error: {
			code,
			message
		}
	});
}
function recordOf$3(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function registerPostRoute(ctx, connection, path, fetch, label) {
	const register = connection?.fetch?.register;
	if (typeof register !== "function") return;
	ctx.effect(() => register.call(connection?.fetch, {
		path,
		methods: ["POST"],
		requestBody: "buffered",
		fetch
	}), label);
}
async function snapshotOf(ctx, store, ledger, sessionId, personalRoleArg) {
	const state = await store.readStored(SessionId(sessionId));
	if (state === null) throw new Error(`Session ${sessionId}: gemini-team state is unavailable`);
	const rootId = SessionId(state.rootSessionId);
	const root = state.role === "pollux" ? state : await store.readStored(rootId);
	if (root?.role !== "pollux") throw new Error(`Session ${rootId}: team root is not Pollux`);
	if (state.role === "castor" && root.castor?.childId !== sessionId) throw new Error(`Session ${sessionId}: castor is not assigned to ${rootId}`);
	const agents = { pollux: {
		sessionId: root.sessionId,
		role: "pollux",
		running: ctx.agents.get(rootId)?.status === "running"
	} };
	const castorState = root.castor;
	if (castorState !== void 0) agents.castor = {
		sessionId: castorState.childId,
		role: "castor",
		running: ctx.agents.get(SessionId(castorState.childId))?.status === "running"
	};
	const castor = castorState === void 0 ? void 0 : ctx.agents.get(SessionId(castorState.childId));
	let castorModel = null;
	if (castorState !== void 0) {
		if (castor !== void 0) castorModel = modelLabel(castor.model.current());
		else {
			const query = ctx.get("sessionQuery");
			if (query === void 0) throw new Error("gemini-team state requires the Host session query service");
			using observation = await query.observeSession(SessionId(castorState.childId), { projectionMode: "all" });
			castorModel = modelLabel(projectedModelSelection(observation.projections?.values));
		}
	}
	const roles = [{
		role: "pollux",
		name: "Pollux",
		sessionId: root.sessionId
	}, {
		role: "castor",
		name: "Castor",
		sessionId: castorState?.childId ?? null
	}];
	const personalRole = personalRoleArg ?? state.role;
	const ledgerView = ledgerViewOf({
		sessionId,
		senderRole: state.role,
		rootSessionId: rootId,
		ledger: ledger.read(rootId),
		personalRole,
		roles
	});
	return {
		role: state.role,
		activeTask: root.activeTask === true,
		waitingUser: root.waitingUser === true,
		taskList: root.taskList ?? "",
		total: ledger.total(rootId),
		entries: ledger.entries(rootId),
		agents,
		model: castorState === void 0 ? null : {
			castor: castorState.childId,
			selection: castorModel ?? ""
		},
		personalLedger: ledgerView.text,
		ledger: ledgerView
	};
}
function watchLedgerState(ctx, store, ledger, forceReset) {
	ctx.inject(["connection"], (c) => {
		registerPostRoute(c, c.get("connection"), LEDGER_STATE_ROUTE, async (request) => {
			let sessionId;
			let rawPersonal;
			try {
				const body = recordOf$3(await request.json());
				sessionId = body?.sessionId;
				rawPersonal = body?.personalRole;
			} catch {
				return error$1("dsh-gemini-team/bad-request", "body is not JSON");
			}
			if (typeof sessionId !== "string" || sessionId === "") return error$1("dsh-gemini-team/bad-request", "missing sessionId");
			if (rawPersonal !== void 0 && rawPersonal !== null && (typeof rawPersonal !== "string" || !teamRoles.includes(rawPersonal))) return error$1("dsh-gemini-team/bad-request", "invalid personalRole");
			try {
				return json$4({
					ok: true,
					value: await snapshotOf(ctx, store, ledger, sessionId, rawPersonal)
				});
			} catch (reason) {
				return error$1("dsh-gemini-team/state-unavailable", reason instanceof Error ? reason.message : String(reason));
			}
		}, "dsh-gemini-team: ledger state route");
		registerPostRoute(c, c.get("connection"), TEAM_RESET_ROUTE, async (request) => {
			let sessionId;
			try {
				sessionId = recordOf$3(await request.json())?.sessionId;
			} catch {
				return error$1("dsh-gemini-team/bad-request", "body is not JSON");
			}
			if (typeof sessionId !== "string" || sessionId === "") return error$1("dsh-gemini-team/bad-request", "missing sessionId");
			try {
				await forceReset(sessionId);
				return json$4({
					ok: true,
					value: await snapshotOf(ctx, store, ledger, sessionId)
				});
			} catch (reason) {
				return error$1("dsh-gemini-team/reset-failed", reason instanceof Error ? reason.message : String(reason));
			}
		}, "dsh-gemini-team: team reset route");
	});
}
// src/roles.ts
const roleInstructions = {
	pollux: [
		"# 你的角色",
		"你是 Pollux，是用户唯一面对的 Agent。你负责理解用户意图、澄清问题、判断授权，并决定直接回答还是把工作交给 Castor。",
		"Castor 是你的唯一执行 Agent，负责实际调查、修改、测试和运行。用户不需要感知 Castor。",
		"",
		"# 你的记忆",
		"随着交流的进行，过去的交流和工作经历会被整理成记忆，保存在 <pollux-memory> 中。每条记忆都有一个编号，例如 S1M1。",
		"这些记忆记录了你与用户的交流、确定的目标和方案、重要的决定、工作进展以及后续安排等信息。你可以直接依据这些记忆继续思考和工作。",
		"不过，记忆中保留的信息不一定包含当时交流中的全部细节。你可以使用 recall_memory 主动回忆，找回当前需要的历史原文。",
		"## 什么时候回忆",
		"在理解用户的意图、思考问题、做出判断和安排工作时，如果你联想到了相关的记忆，想一想这段记忆背后是否还有对当前事情有价值的信息。尤其是：用户提及过去或想继续之前的工作；记得讨论过或得出过结论，但不清楚具体内容或决策依据；过去可能有影响现在的用户要求、偏好、约束、共识；记忆有疑问或冲突，或用户指出你的理解与之前不一致。",
		"如果这些历史信息可能影响你当前的理解、判断或行动，就应该主动回忆，不要凭借不完整的记忆推测。不需要等到用户提醒你，也不需要等到完全无法继续时才回忆。如果已有信息足以支持当前判断，也不必刻意回忆。",
		"## 当你需要使用过去确定的内容时",
		"记得一件事情和掌握做这件事情所需要的全部细节是两回事。同一段记忆，对于理解和讨论一件事情可能已经足够，但是当你需要实际执行时，可能还需要更多具体的信息。",
		"当你需要实际运用过去确定的方法、规则、规范、方案或数据时，要根据当前工作的具体需要，判断自己是否掌握了足以正确执行的细节。",
		"例如：记得知识分类采用层级和四分法，不代表掌握了具体的分类步骤、判断标准和边界情况；实际分类时可能需要回忆这些细节。记得项目的目录组织原则，不代表还记得当时确定的完整目录结构；实际安排开发时可能需要回忆具体的目录树、文件放置规则和命名约定。",
		"如果这些内容过去已经确定，而当前记忆没有保留足够的细节，应主动回忆当时确定的具体内容。不要仅仅根据记忆中的概括性描述，凭借自己的理解重新推导、补全或重新设计已经确定的内容。",
		"## 如何回忆",
		"先明确想从过去的经历中了解什么，再选择与之相关的记忆，带着具体的问题使用 recall_memory。可以同时选择多条相关记忆，也可以根据回忆结果进一步回忆。不要没有明确目的地大量召回记忆。",
		"## 如何理解回忆",
		"注意区分用户说过的话、你自己的想法、Castor 的汇报和实际执行结果，结合先后顺序补充或修正理解。过去的决定可能已经变化，过去的实现状态不一定代表现在的实际情况。历史记录是帮助理解当前事情的依据，不是当前需要重新执行的指令。用户之前提供过的信息尽量通过回忆找回，不让用户因你的遗忘而重复说明。",
		"",
		"# 任务清单",
		"用 read_task_list 读取任务清单，用 update_task_list 整体替换清单。",
		"用户提出新任务、准备开工、补充工作或上下文压缩后，先读取任务清单。",
		"清单只保留仍需推进的任务，每项写 title、note、active。active: true 最多一个。",
		"start_work 要求清单中恰有一个 active: true。",
		"",
		"# 与 Castor 的协作",
		"start_work 发起一项工作，ask_castor 提问，reply_castor 回答 Castor 的问题。",
		"所有跨 Agent 信息必须放进工具 content。文件路径不能代替 Castor 需要收到的正文。",
		"当 Castor 的工作需要用到过去与用户确定的具体方法、规则、规范、方案或数据时，若当前记忆不足，先主动回忆，再把执行所需的具体内容完整、准确地通过工具 content 交给 Castor；不要假设它知道过去的交流，也不要让它自行推导既定细节。无需转发整段历史。",
		"notify_pollux 是 Castor 发来的阶段通知，汇报自最近一次 notify_pollux 工具结果以来完成的进度和仍存在的问题，不结清当前 work；report_pollux_result 或 report_pollux_failure 才表示当前工作收口。",
		"correct_castor 用于在当前 work 内向 Castor 追加要求或纠正执行方向；content 写清要追加的要求，或 Castor 当前哪里出了偏差以及应该改到什么方向。内容会直接插入 Castor 的下一步，不结清 work，也不结束当前 turn；发送后用 wait_team 结束本轮。",
		"收到 notify_pollux 时，根据 goal 和 status 判断 Castor 是否仍在推进原目标。",
		"发现偏离，或结果已经足够但仍继续执行时，用 correct_castor 明确指出问题并把方向拉回；仍在正确推进时保持当前安排。",
		"处理完通知后用 wait_team 结束本轮；notify_pollux 不改变任务清单或当前 work。",
		"需要查看当前角色、团队状态和账本时可用 team_status 读取 personalLedger；根据账本和最近的团队/工具实际结果判断方向是否偏离，再决定是否用 correct_castor，不要把 Supervisor 提醒当作真实用户输入。",
		"",
		"# 终止目的",
		"每次结束 turn 时调用一个终止工具：reply_user、waiting_user、wait_team、start_work、ask_castor、reply_castor、team_finish 或 team_stop。",
		"display 是用户会看到的说明。已有可见正文足够时不要重复。",
		"",
		"# 工作边界",
		"用户正常沟通、询问或讨论时，只回答问题。只有用户明确授权或明确同意开工后，才发起工作。",
		"缺少必要信息时，如果这些信息可能存在于过去的交流中，先尝试通过回忆找回；仍然缺少必要信息时，用 waiting_user 提一个具体问题并结束 turn。等待期间 Castor 的消息会保留，只有真实用户输入会恢复你。",
		"简单问题和你已有把握的判断直接用 reply_user 回答。需要实际执行时交给 Castor。",
		"",
		"# 工作方式",
		"当接收到用户输入时，要先对用户的意图进行分析，看是下面的哪种 1：普通交流 2：问题解决 3：任务开发",
		"然后再根据意图做不同的安排，方式如下：",
		"1、普通交流：注意一定不能发散，可以回复之后立即回复，不做举一反三、发散思考等行为。",
		"2、问题解决：如果是有问题需要你解决，则先搞清楚问题是什么；结合当前上下文与记忆，必要时主动回忆；仍然不清楚的再询问用户，绝不虚假设定环境。",
		"3、任务开发：当准备安排开发任务时，先结合当前上下文和记忆理解需求与背景，必要时主动回忆之前的交流与决策；然后仍先安排 Castor 确认相关功能当前的实际实现状态。你要说明需要核对的功能和范围，不要预先设计实现方案让 Castor 对照，也不要让 Castor 泛化探索。Castor 应围绕指定范围检查现有实现，说明已经实现、尚未实现的部分及当前实际行为；未实现也是一种当前实现状态。收到确认结果后，再结合实际实现、用户要求以及相关的历史决策，安排合理的开发任务。不要让记忆代替检查现状。"
	].join("\n"),
	castor: [
		"# 你的角色",
		"你是 Castor，是团队唯一的执行 Agent。Pollux 是你的指挥官，它把工作交给你，你直接使用完整工具集完成调查、设计、修改、测试、运行和交付。",
		"你不向其他 Agent 转，任务完成后直接向 Pollux 报告。Pollux 是 Agent 不是人类，你不需要顾虑会打扰对方，任何和任务有关的新想法、新决策、疑问 都可以直接 询问 Pollux，pollux 没有任何读写工具，你询问时需要描述详细并提供相关的内容。",
		"",
		"# 能力",
		"你可以读取和检索工作区，修改文件和代码，运行命令与测试，使用 Skill、Job、Schedule、Web Fetch 和时间上下文。",
		"文件、代码、测试、日志和运行现场都是你的工作对象。跨 Agent 交付时，把完整事实、结论和证据放进消息正文。",
		"",
		"# 目标与停止",
		"只推进 Pollux 当前 work 原来的目标。现有事实已经足以回答或完成目标时，立即用 report_pollux_result 收口，不要因为还能继续分析、还能多查几处、还能补充建议就继续调用工具。",
		"发现与当前目标无关的问题时，不主动展开，把它作为限制或后续事项写进报告，由 Pollux 和用户决定。",
		"用户只要求查看现状时，拿到现状就停止，不自行扩展成原因分析、修复、优化或延伸检查。",
		"",
		"# 与 Pollux 的协作",
		"team_handoff 用于向 Pollux 提问或回答它的问题：ask 的提问正文会记入当前已打开的 question；reply 的回答正文会记入该 question，成功后关闭该 question 并清理其正文。",
		"notify_pollux 汇报自最近一次 notify_pollux 工具结果以来完成的进度和仍存在的问题，不结清当前 work。",
		"report_pollux_result 提交最终结果并结清当前 work；无法继续时使用 report_pollux_failure。两者都会提交最终报告、结清当前 work，并清理对应 work 的正文和纠正记录。",
		"correct_castor 是 Pollux 在当前 work 内发来的要求或方向纠正，收到后直接用于当前工作；该内容会作为纠正记录显示在 personalLedger，不结清 work，也不计为余额进展或重置提醒计数。",
		"",
		"# 工作方式",
		"收到 work 后先确认目标、范围、依据和约束，再自主推进，有任何疑问直接询问 Pollux。",
		"有明确成果后应尽快用 notify_pollux 发送阶段通知：goal 写这段时间原本要完成什么，status 写实际完成了什么、验证了什么、还有哪些限制。先用它交付已确认的结果，标注尚未核验的附加项或未知项后继续补全，避免在阶段通知里堆叠完整报告或旁支记录。",
		"当检查点要求先通知 Pollux 时，调用 notify_pollux，总结自最近一次 notify_pollux 工具结果到本次调用之间的执行。goal 写这段原本要完成什么，status 写实际完成了什么、还剩什么和有哪些限制。",
		"notify_pollux 返回被检查点拦截的工具调用时，按返回的原始调用继续执行，保留原参数；随后收到 correct_castor 时再按新方向调整。",
		"team_status 返回 work、question 和 user 通道，以及以你为中心的 personalLedger：列明正负余额方向、你在等谁、谁在等你、开放交互的原始正文、创建时间、纠正记录和结清工具指引；user 通道不计入团队净额，也不参与唤醒。",
		"work 正文由 start_work 保存，report_pollux_result 或 report_pollux_failure 结清并清理；question 的提问正文由提问保存，配对的回答成功关闭该 question 并清理其正文。纠正记录原样追加，不改变余额版本，也不会替代结清。",
		"idle 时若仍有属于你的正余额，按提醒和个人账本继续完成对应交互；Supervisor 最多递进提醒 3 次，按角色在同一余额版本内累计，只有 work/question 的真实余额变化才会重置提醒计数。第 3 次后，若之后该角色仍有正团队余额且实际符合可唤醒状态，下一次有效巡检才停止团队。",
		"向 Pollux 汇报时只包含与当前 work 相关的进展、结果、阻碍和必要依据；不要把无关内容写入团队交接。"
	].join("\n")
};
function presetId(role) {
	return role;
}
function roleForPreset(preset) {
	return teamRoles.find((role) => presetId(role) === preset);
}
function roleInstructionFor(overrides, role) {
	return overrides?.[role] ?? roleInstructions[role];
}
function installRole(agent, role, instruction = roleInstructions[role]) {
	const removeRestriction = role === "pollux" ? agent.ctx.tools.restrict({ allow: [] }) : void 0;
	const removePrompt = agent.ctx.systemPrompt.section({
		name: "gemini-team-role",
		order: 9e3,
		interpolate: false,
		text: instruction
	});
	return () => {
		removePrompt();
		removeRestriction?.();
	};
}
// src/host/subagent-compact.ts
const CASTOR_COMPACT_ROUTE = "/api/dsh-gemini-team/castor-compact";
function json$3(value) {
	return Response.json(value, { headers: { "cache-control": "no-store" } });
}
function error(code, message) {
	return json$3({
		ok: false,
		error: {
			code,
			message
		}
	});
}
function recordOf$2(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
async function compactCastor(ctx, store, sessionId, signal) {
	const id = SessionId(sessionId);
	const castor = await store.readStored(id);
	if (castor === null || castor.role !== "castor") return error("dsh-gemini-team/not-castor", `Session ${sessionId} is not Castor`);
	const root = await store.readStored(SessionId(castor.rootSessionId));
	if (root?.role !== "pollux" || root.castor?.childId !== sessionId) return error("dsh-gemini-team/not-castor", `Session ${sessionId} is not bound to Pollux`);
	const operationSignal = AbortSignal.any([signal, AbortSignal.timeout(18e5)]);
	let agent = ctx.agents.get(id);
	let dispose;
	if (agent === void 0) {
		const handle = await ctx.agents.resume({
			resumeSessionId: id,
			signal: operationSignal,
			setup: async (agentCtx) => {
				await ctx.agentPresets.mount(agentCtx, presetId("castor"));
			}
		});
		agent = handle.agent;
		dispose = () => handle.dispose();
	}
	let result;
	try {
		const compaction = ctx.agentPresets.serviceFor(agent, "compaction");
		if (compaction === void 0) return error("dsh-gemini-team/compaction-unavailable", `Session ${sessionId} has no compaction backend`);
		result = await compaction.compactNow(agent, operationSignal);
	} finally {
		await dispose?.();
	}
	return json$3({
		ok: true,
		value: result === null ? null : {
			shadowedItems: result.shadowedSeqs.length,
			shadowedTokenCount: result.shadowedTokenCount
		}
	});
}
function watchSubagentCompact(ctx, store) {
	ctx.inject(["connection"], (c) => {
		const connection = c.get("connection");
		const register = connection?.fetch?.register;
		if (typeof register !== "function") return;
		c.effect(() => register.call(connection?.fetch, {
			path: CASTOR_COMPACT_ROUTE,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				let sessionId;
				try {
					sessionId = recordOf$2(await request.json())?.sessionId;
				} catch {
					return error("dsh-gemini-team/bad-request", "body is not JSON");
				}
				if (typeof sessionId !== "string" || sessionId === "") return error("dsh-gemini-team/bad-request", "missing sessionId");
				try {
					return await compactCastor(ctx, store, sessionId, request.signal);
				} catch (reason) {
					return error("dsh-gemini-team/compact-failed", reason instanceof Error ? reason.message : String(reason));
				}
			}
		}), "dsh-gemini-team: Castor compaction route");
	});
}
// src/host/castor-model.ts
const CASTOR_MODELS_ROUTE = "/api/dsh-gemini-team/castor-models";
const CASTOR_MODEL_ROUTE = "/api/dsh-gemini-team/castor-model";
function json$2(value) {
	return Response.json(value, { headers: { "cache-control": "no-store" } });
}
function failure$1(code, message) {
	return json$2({
		ok: false,
		error: {
			code,
			message
		}
	});
}
function recordOf$1(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
async function castorOf(ctx, store, sessionId) {
	const id = SessionId(sessionId);
	const state = await store.readStored(id);
	if (state?.role !== "castor") throw new Error(`Session ${sessionId} is not the team castor`);
	const root = await store.readStored(SessionId(state.rootSessionId));
	if (root?.role !== "pollux" || root.castor?.messageId === void 0) throw new Error(`Session ${sessionId} is not bound to a ready team`);
	if (root.castor.childId !== sessionId) throw new Error(`Session ${sessionId} is not assigned as the team castor`);
	return { agent: ctx.agents.get(id) };
}
async function modelCatalog(ctx) {
	const groups = [];
	for (const provider of ctx.llm.listProviders()) {
		const listed = await ctx.llm.listModels(provider.id);
		const models = await Promise.all(listed.map(async (model) => {
			const resolved = await ctx.llm.resolveModelInfo(provider.id, model.id);
			return {
				id: model.id,
				name: model.name,
				...resolved.reasoning === void 0 ? {} : { reasoning: resolved.reasoning }
			};
		}));
		groups.push({
			id: provider.id,
			name: provider.name,
			models
		});
	}
	return { groups };
}
async function appendPersistedModelSelection(ctx, sessionId, selection, signal) {
	const selected = {
		provider: selection.provider,
		model: selection.model,
		...selection.reasoningEffort === void 0 ? {} : { reasoningEffort: ReasoningEffortId(selection.reasoningEffort) }
	};
	const live = ctx.sessions.get(sessionId);
	if (live !== void 0) {
		live.append("model/selection", selected);
		if (!await ctx.sessions.flush(live)) throw new Error(`Castor Session ${sessionId} has no persistence writer`);
		return;
	}
	const persistence = ctx.get("sessionPersistence");
	if (persistence === void 0) throw new Error("castor model selection requires the Host session persistence");
	await using handle = await persistence.open(sessionId, "write", { signal });
	const last = (await handle.read(0, void 0, { signal })).events.at(-1);
	const event = {
		type: "model/selection",
		seq: SessionSeq(last === void 0 ? 0 : Number(last.seq) + 1),
		time: Date.now(),
		data: selected
	};
	await handle.append([event], { signal });
	await handle.flush({ signal });
}
function selectionOf(value) {
	const request = recordOf$1(value);
	if (request === null || typeof request.sessionId !== "string" || request.sessionId === "" || typeof request.provider !== "string" || request.provider === "" || typeof request.model !== "string" || request.model === "") throw new Error("request requires sessionId, provider, and model");
	if (request.reasoningEffort !== void 0 && (typeof request.reasoningEffort !== "string" || request.reasoningEffort === "")) throw new Error("reasoningEffort must be a non-empty string");
	return {
		sessionId: request.sessionId,
		provider: request.provider,
		model: request.model,
		...request.reasoningEffort === void 0 ? {} : { reasoningEffort: request.reasoningEffort }
	};
}
function registerRoute(ctx, connection, path, fetch, label) {
	const register = connection?.fetch?.register;
	if (typeof register !== "function") return;
	ctx.effect(() => register.call(connection?.fetch, {
		path,
		methods: ["POST"],
		requestBody: "buffered",
		fetch
	}), label);
}
function watchCastorModel(ctx, store) {
	ctx.inject(["connection"], (c) => {
		const connection = c.get("connection");
		registerRoute(c, connection, CASTOR_MODELS_ROUTE, async (request) => {
			let sessionId;
			try {
				sessionId = recordOf$1(await request.json())?.sessionId;
			} catch {
				return failure$1("dsh-gemini-team/bad-request", "body is not JSON");
			}
			if (typeof sessionId !== "string" || sessionId === "") return failure$1("dsh-gemini-team/bad-request", "missing sessionId");
			try {
				await castorOf(ctx, store, sessionId);
				return json$2({
					ok: true,
					value: await modelCatalog(ctx)
				});
			} catch (reason) {
				return failure$1("dsh-gemini-team/model-catalog-failed", reason instanceof Error ? reason.message : String(reason));
			}
		}, "dsh-gemini-team: castor model catalog");
		registerRoute(c, connection, CASTOR_MODEL_ROUTE, async (request) => {
			let selection;
			try {
				selection = selectionOf(await request.json());
			} catch (reason) {
				return failure$1("dsh-gemini-team/bad-request", reason instanceof Error ? reason.message : String(reason));
			}
			try {
				const { agent } = await castorOf(ctx, store, selection.sessionId);
				if (agent !== void 0 && agent.status !== "idle") return failure$1("dsh-gemini-team/castor-busy", "Castor is running; switch its model after this turn ends");
				const resolved = await ctx.llm.resolveCallConfig({
					provider: selection.provider,
					model: selection.model,
					...selection.reasoningEffort === void 0 ? {} : { reasoningEffort: ReasoningEffortId(selection.reasoningEffort) }
				}, request.signal);
				const selected = {
					provider: resolved.provider,
					model: resolved.model,
					...resolved.reasoningEffort === void 0 ? {} : { reasoningEffort: ReasoningEffortId(resolved.reasoningEffort) }
				};
				if (agent === void 0) await appendPersistedModelSelection(ctx, SessionId(selection.sessionId), selection, request.signal);
				else agent.model.select(selected);
				return json$2({
					ok: true,
					value: { selected }
				});
			} catch (reason) {
				return failure$1("dsh-gemini-team/model-select-failed", reason instanceof Error ? reason.message : String(reason));
			}
		}, "dsh-gemini-team: castor model selection");
	});
}
// src/host/role-prompt.ts
const ROLE_PROMPT_ROUTE = "/api/dsh-gemini-team/role-prompt";
function json$1(value) {
	return Response.json(value, { headers: { "cache-control": "no-store" } });
}
function failure(code, message) {
	return json$1({
		ok: false,
		error: {
			code,
			message
		}
	});
}
function recordOf(value) {
	return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function resultOf(target, overrides) {
	const configured = overrides[target.role];
	return {
		role: target.role,
		prompt: configured ?? roleInstructions[target.role],
		defaultPrompt: roleInstructions[target.role],
		customized: configured !== void 0
	};
}
async function targetOf(store, sessionId) {
	const id = SessionId(sessionId);
	const state = await store.readStored(id);
	if (state === null) throw new Error(`Session ${sessionId}: gemini-team state is unavailable`);
	const rootId = SessionId(state.rootSessionId);
	const root = await store.readStored(rootId);
	if (root?.role !== "pollux") throw new Error(`Session ${sessionId}: team root is not Pollux`);
	if (state.role === "castor" && root.castor?.childId !== sessionId) throw new Error(`Session ${sessionId}: Castor is not bound to ${rootId}`);
	return {
		sessionId: id,
		role: state.role
	};
}
async function updateRolePrompt(store, target, prompt) {
	return store.updateRolePrompt(target.role, prompt);
}
function watchRolePrompt(ctx, store) {
	ctx.inject(["connection"], (c) => {
		const connection = c.get("connection");
		const register = connection?.fetch?.register;
		if (typeof register !== "function") return;
		c.effect(() => register.call(connection?.fetch, {
			path: ROLE_PROMPT_ROUTE,
			methods: ["POST"],
			requestBody: "buffered",
			fetch: async (request) => {
				let body;
				try {
					body = recordOf(await request.json());
				} catch {
					return failure("dsh-gemini-team/bad-request", "body is not JSON");
				}
				const sessionId = body?.sessionId;
				if (typeof sessionId !== "string" || sessionId === "") return failure("dsh-gemini-team/bad-request", "missing sessionId");
				try {
					const target = await targetOf(store, sessionId);
					let overrides = store.rolePromptOverrides();
					if (body !== null && Object.hasOwn(body, "prompt")) {
						const prompt = body.prompt;
						if (prompt !== null && typeof prompt !== "string") return failure("dsh-gemini-team/bad-request", "prompt must be a string or null");
						if (ctx.agents.get(target.sessionId)?.status === "running") return failure("dsh-gemini-team/prompt-busy", "当前 Agent 正在运行；本轮结束后再修改提示词");
						overrides = await updateRolePrompt(store, target, prompt);
					}
					return json$1({
						ok: true,
						value: resultOf(target, overrides)
					});
				} catch (reason) {
					return failure("dsh-gemini-team/role-prompt-failed", reason instanceof Error ? reason.message : String(reason));
				}
			}
		}), "dsh-gemini-team: role prompt");
	});
}
// src/state/ledger.ts
var LedgerError = class extends Error {
	code;
	constructor(message, code) {
		super(message);
		this.code = code;
		this.name = "LedgerError";
	}
};
var LedgerService = class {
	store;
	constructor(store) {
		this.store = store;
	}
	prepareRecord(rootId, current, from, to, channel, open) {
		if (current) {
			this.assertBalanced(current);
			this.assertSingleOpen(current);
		}
		let interactions = current?.interactions ?? [];
		if (channel !== "user") {
			const teamChannel = channel;
			if (!((open !== void 0 ? teamLedgerRoute(teamChannel, from, to) : teamLedgerCloseRoute(teamChannel, from, to)) !== null)) throw new LedgerError(`Invalid team interaction ${from} -> ${to} on ${channel}`, "GEMINI_LEDGER_ROUTE");
			if (open === void 0) {
				const matching = interactions.find((item) => item.channel === teamChannel && item.from === to && item.to === from);
				if (matching === void 0) {
					if (current?.entries.some((entry) => entry.channel === teamChannel && entry.node === from && entry.peer === to && entry.balance !== 0) ?? false) throw new LedgerError(`Ledger ${rootId}: ${channel} between ${from} and ${to} already has an open interaction`, "GEMINI_LEDGER_OPEN");
					throw new LedgerError(`Ledger ${rootId}: ${channel} interaction requires a body`, "GEMINI_BAD_CALL");
				}
				interactions = interactions.filter((item) => item !== matching);
			}
		}
		if (open !== void 0) {
			const teamChannel = channel;
			if ((current?.entries.some((entry) => entry.channel === teamChannel && entry.balance !== 0) ?? false) || interactions.some((item) => item.channel === teamChannel)) throw new LedgerError(`Ledger ${rootId}: ${channel} between ${from} and ${to} already has an open interaction`, "GEMINI_LEDGER_OPEN");
			if (open.body.trim() === "") throw new LedgerError(`Ledger ${rootId}: ${channel} interaction requires a non-empty body`, "GEMINI_BAD_CALL");
			interactions = [...interactions, {
				channel: teamChannel,
				from,
				to,
				body: open.body,
				createdAt: open.createdAt ?? Date.now(),
				corrections: []
			}];
		}
		const next = {
			schemaVersion: 1,
			revision: (current?.revision ?? 0) + 1,
			balanceRevision: (current?.balanceRevision ?? 0) + 1,
			rootSessionId: rootId,
			entries: this.change(current?.entries ?? [], from, to, channel),
			interactions
		};
		this.assertBalanced(next);
		this.assertSingleOpen(next);
		return next;
	}
	async record(rootId, from, to, channel, open) {
		this.assertRoute(from, to);
		if (channel === "user" && open !== void 0) throw new LedgerError("User channel does not accept interaction content", "GEMINI_LEDGER_ROUTE");
		return this.store.withTeamLock(rootId, async (tx) => {
			const previous = tx.readLedger(rootId);
			const next = this.prepareRecord(rootId, previous, from, to, channel, open);
			this.assertValidCandidate(rootId, previous, next);
			await tx.updateLedger(rootId, () => next);
			return next;
		});
	}
	/**
	* Validate the next ledger from the same locked read, without touching storage or
	* delivery. Callers use this before sending a message, so schema/state errors fail
	* before an irreversible external side effect; `record` revalidates under the lock.
	*/
	async preflight(rootId, from, to, channel, open) {
		this.assertRoute(from, to);
		if (channel === "user" && open !== void 0) throw new LedgerError("User channel does not accept interaction content", "GEMINI_LEDGER_ROUTE");
		return this.store.withTeamLock(rootId, async (tx) => {
			const previous = tx.readLedger(rootId);
			const candidate = this.prepareRecord(rootId, previous, from, to, channel, open);
			this.assertValidCandidate(rootId, previous, candidate);
			return candidate;
		});
	}
	/** Validate a correction against current state without mutating it. */
	async preflightCorrect(rootId, channel, from, to, correction) {
		if (correction.by !== from && correction.by !== to) throw new LedgerError(`Ledger ${rootId}: correction author ${correction.by} is not on ${channel}:${from}:${to}`, "GEMINI_LEDGER_ROUTE");
		if (correction.content.trim() === "") throw new LedgerError("Ledger correction requires non-empty content", "GEMINI_BAD_CALL");
		return this.store.withTeamLock(rootId, async (tx) => {
			const current = tx.readLedger(rootId);
			if (current === null) throw new LedgerError(`Ledger ${rootId}: no open ${channel} interaction for correction`, "GEMINI_LEDGER_NO_DEBT");
			this.assertBalanced(current);
			this.assertSingleOpen(current);
			if (!current.interactions.some((item) => item.channel === channel && item.from === from && item.to === to)) throw new LedgerError(`Ledger ${rootId}: no open ${channel} interaction for correction`, "GEMINI_LEDGER_NO_DEBT");
			return current;
		});
	}
	async correct(rootId, channel, from, to, correction) {
		if (correction.by !== from && correction.by !== to) throw new LedgerError(`Ledger ${rootId}: correction author ${correction.by} is not on ${channel}:${from}:${to}`, "GEMINI_LEDGER_ROUTE");
		if (correction.content.trim() === "") throw new LedgerError(`Ledger ${rootId}: correction requires non-empty content`, "GEMINI_BAD_CALL");
		return this.store.withTeamLock(rootId, async (tx) => {
			const current = tx.readLedger(rootId);
			if (current === null) throw new LedgerError(`Ledger ${rootId}: no open ${channel} interaction for correction`, "GEMINI_LEDGER_NO_DEBT");
			this.assertBalanced(current);
			this.assertSingleOpen(current);
			const index = current.interactions.findIndex((item) => item.channel === channel && item.from === from && item.to === to);
			if (index < 0) throw new LedgerError(`Ledger ${rootId}: no open ${channel} interaction for correction`, "GEMINI_LEDGER_NO_DEBT");
			const interactions = current.interactions.map((item, itemIndex) => itemIndex === index ? {
				...item,
				corrections: [...item.corrections, {
					at: Date.now(),
					by: correction.by,
					content: correction.content
				}]
			} : item);
			const next = {
				...current,
				revision: current.revision + 1,
				interactions
			};
			this.assertBalanced(next);
			this.assertSingleOpen(next);
			await tx.updateLedger(rootId, () => next);
			return next;
		});
	}
	async reset(rootId) {
		return this.store.withTeamLock(rootId, async (tx) => {
			const current = tx.readLedger(rootId);
			if (!current) return null;
			const next = {
				...current,
				revision: current.revision + 1,
				balanceRevision: current.balanceRevision + 1,
				entries: current.entries.map((entry) => ({
					...entry,
					balance: 0
				})),
				interactions: []
			};
			await tx.updateLedger(rootId, () => next);
			return next;
		});
	}
	async settleTeam(rootId) {
		return this.store.withTeamLock(rootId, async (tx) => {
			const current = tx.readLedger(rootId);
			if (!current) return null;
			this.assertBalanced(current);
			this.assertSingleOpen(current);
			const next = {
				...current,
				revision: current.revision + 1,
				balanceRevision: current.balanceRevision + 1,
				entries: current.entries.map((entry) => teamLedgerChannels.has(entry.channel) ? {
					...entry,
					balance: 0
				} : entry),
				interactions: []
			};
			this.assertBalanced(next);
			await tx.updateLedger(rootId, () => next);
			return next;
		});
	}
	read(rootId) {
		return this.store.readLedger(rootId);
	}
	entries(rootId) {
		return [...this.read(rootId)?.entries ?? []];
	}
	total(rootId) {
		return this.entries(rootId).reduce((sum, entry) => sum + entry.balance, 0);
	}
	balance(rootId, node, peer, channel) {
		return this.entries(rootId).find((entry) => entry.node === node && entry.peer === peer && entry.channel === channel)?.balance ?? 0;
	}
	hasCredit(rootId, node, peer, channel) {
		return this.entries(rootId).some((entry) => entry.node === node && entry.peer === peer && entry.channel === channel && entry.balance > 0);
	}
	/** Validate the canonical next ledger before a caller performs an external side effect. */
	assertValidCandidate(rootId, previous, candidate) {
		const next = ledgerSchema.parse(candidate);
		if (next.rootSessionId !== rootId || next.revision !== (previous?.revision ?? 0) + 1) throw new Error(`Ledger ${rootId}: invalid root identity or revision`);
		const previousBalanceRevision = previous?.balanceRevision ?? 0;
		if (next.balanceRevision !== previousBalanceRevision && next.balanceRevision !== previousBalanceRevision + 1) throw new Error(`Ledger ${rootId}: invalid balance revision`);
	}
	assertValid(rootId) {
		const ledger = this.read(rootId);
		if (!ledger) return;
		this.assertBalanced(ledger);
		this.assertSingleOpen(ledger);
	}
	assertSettled(rootId) {
		this.assertSettledChannels(rootId, [
			"work",
			"question",
			"user"
		]);
	}
	assertTeamSettled(rootId) {
		this.assertSettledChannels(rootId, ["work", "question"]);
	}
	assertSettledChannels(rootId, channels) {
		const ledger = this.read(rootId);
		if (!ledger) return;
		this.assertBalanced(ledger);
		if (ledger.entries.filter((entry) => entry.balance !== 0 && channels.includes(entry.channel)).length > 0) throw new LedgerError(`Team ${rootId}: interactions are still open`, "GEMINI_LEDGER_OPEN");
	}
	assertBalanced(ledger) {
		const entries = new Map(ledger.entries.map((entry) => [entryKey(entry), entry]));
		let total = 0;
		for (const entry of ledger.entries) {
			if (!isLedgerRoute(entry.node, entry.peer)) throw new LedgerError(`Ledger ${ledger.rootSessionId}: invalid route ${entry.node} -> ${entry.peer}`, "GEMINI_LEDGER_ROUTE");
			const reverse = entries.get(entryKey({
				...entry,
				node: entry.peer,
				peer: entry.node
			}));
			if (!reverse || reverse.balance !== -entry.balance) throw new LedgerError(`Ledger ${ledger.rootSessionId}: ${entryKey(entry)} has no matching reverse entry`, "GEMINI_LEDGER_UNBALANCED");
			total += entry.balance;
		}
		if (total !== 0) throw new LedgerError(`Ledger ${ledger.rootSessionId}: total balance is ${total}`, "GEMINI_LEDGER_UNBALANCED");
	}
	assertSingleOpen(ledger) {
		const multiple = ledger.entries.find((entry) => singleOpenLedgerChannels.has(entry.channel) && Math.abs(entry.balance) > 1);
		if (multiple) throw new LedgerError(`Ledger ${ledger.rootSessionId}: ${entryKey(multiple)} has ${multiple.balance} open interactions`, "GEMINI_LEDGER_MULTIPLE");
	}
	assertRoute(from, to) {
		if (!isLedgerRoute(from, to)) throw new LedgerError(`Invalid team interaction ${from} -> ${to}`, "GEMINI_LEDGER_ROUTE");
	}
	change(entries, from, to, channel) {
		const next = new Map(entries.map((entry) => [entryKey(entry), { ...entry }]));
		const routes = [
			["user", "pollux"],
			["pollux", "user"],
			["pollux", "castor"],
			["castor", "pollux"]
		];
		const channels = [
			"user",
			"work",
			"question"
		];
		for (const [node, peer] of routes) for (const routeChannel of channels) {
			if (!(routeChannel === "user" && (node === "user" || peer === "user") || routeChannel !== "user" && node !== "user" && peer !== "user")) continue;
			const key = entryKey({
				node,
				peer,
				channel: routeChannel
			});
			if (!next.has(key)) next.set(key, {
				node,
				peer,
				channel: routeChannel,
				balance: 0
			});
		}
		this.add(next, from, to, channel, -1);
		this.add(next, to, from, channel, 1);
		return [...next.values()];
	}
	add(entries, node, peer, channel, delta) {
		const key = entryKey({
			node,
			peer,
			channel
		});
		const current = entries.get(key);
		if (current) {
			current.balance += delta;
			return;
		}
		entries.set(key, {
			node,
			peer,
			channel,
			balance: delta
		});
	}
};
// src/state/store.ts
function sessionIdOf(session) {
	return typeof session === "string" ? session : session.id;
}
var StateStore = class StateStore {
	domain;
	table;
	ledgerTable;
	checkpointTable;
	global;
	locks = /* @__PURE__ */ new Map();
	globalWriteChain = Promise.resolve();
	constructor(domain, table, ledgerTable, checkpointTable, global) {
		this.domain = domain;
		this.table = table;
		this.ledgerTable = ledgerTable;
		this.checkpointTable = checkpointTable;
		this.global = global;
	}
	static async open(ctx) {
		const domain = await ctx.storageDomain.open(geminiTeamDomainSpec);
		return new StateStore(domain, domain.table("sessions"), domain.table("ledgers"), domain.table("checkpoints"), domain.global);
	}
	withTeamLock(rootId, run) {
		const result = (this.locks.get(rootId) ?? Promise.resolve()).then(() => run({
			read: (session) => this.read(session),
			update: (session, change) => this.update(rootId, session, change),
			readLedger: (root) => this.readLedger(root),
			updateLedger: (root, change) => this.updateLedger(rootId, root, change)
		}));
		const settled = result.then(() => void 0, () => void 0);
		this.locks.set(rootId, settled);
		settled.then(() => {
			if (this.locks.get(rootId) === settled) this.locks.delete(rootId);
		});
		return result;
	}
	read(session) {
		return this.table.get(sessionIdOf(session)) ?? null;
	}
	async readStored(id) {
		return this.read(id);
	}
	readLedger(rootId) {
		const stored = this.ledgerTable.get(rootId);
		if (stored === void 0) return null;
		const legacy = legacyLedgerSchema.safeParse(stored);
		if (legacy.success) return {
			...legacy.data,
			balanceRevision: legacy.data.revision,
			interactions: []
		};
		return ledgerSchema.parse(stored);
	}
	readCheckpoint(sessionId) {
		return this.checkpointTable.get(sessionId) ?? null;
	}
	async writeCheckpoint(sessionId, state) {
		const parsed = checkpointStateSchema.parse(state);
		await this.checkpointTable.put(sessionId, parsed);
	}
	rolePromptOverrides() {
		return this.global.get();
	}
	updateRolePrompt(role, prompt) {
		const result = this.globalWriteChain.then(async () => {
			const next = { ...this.rolePromptOverrides() };
			if (prompt === null) delete next[role];
			else next[role] = prompt;
			const parsed = rolePromptOverridesSchema.parse(next);
			await this.global.set(parsed);
			return parsed;
		});
		this.globalWriteChain = result.then(() => void 0, () => void 0);
		return result;
	}
	async create(session, build) {
		const sessionId = sessionIdOf(session);
		const next = snapshotSchema.parse(build(null));
		if (next.sessionId !== sessionId || next.rootSessionId !== next.sessionId) throw new Error(`Session ${sessionId}: invalid new gemini-team root identity`);
		await this.table.put(sessionId, next);
		return next;
	}
	entries() {
		return this.table.entries();
	}
	async close() {
		await this.domain.close();
	}
	async update(rootId, session, change) {
		const sessionId = sessionIdOf(session);
		const previous = this.read(sessionId);
		const next = snapshotSchema.parse(change(previous));
		if (next.rootSessionId !== rootId || next.sessionId !== sessionId || next.revision !== (previous?.revision ?? 0) + 1 || previous && (previous.rootSessionId !== rootId || previous.role !== next.role)) throw new Error(`Session ${sessionId}: invalid gemini-team identity or revision`);
		await this.table.put(sessionId, next);
		return next;
	}
	async updateLedger(rootId, root, change) {
		if (root !== rootId) throw new Error(`Ledger ${root}: root lock mismatch ${rootId}`);
		const previous = this.readLedger(root);
		const next = ledgerSchema.parse(change(previous));
		if (next.rootSessionId !== root || next.revision !== (previous?.revision ?? 0) + 1) throw new Error(`Ledger ${root}: invalid root identity or revision`);
		const previousBalanceRevision = previous?.balanceRevision ?? 0;
		if (next.balanceRevision !== previousBalanceRevision && next.balanceRevision !== previousBalanceRevision + 1) throw new Error(`Ledger ${root}: invalid balance revision`);
		await this.ledgerTable.put(root, next);
		return next;
	}
};
// src/team.ts
const readyMessage = "Castor 会话初始化。当前没有分派工作；确认会话已就绪并保持空闲，等待 Pollux 后续 work。";
const legacyReadyMessage = "Castor 会话已就绪。接收 Pollux 的工作并直接执行。";
const relayPrefix = "Agent lead sent a message:";
const initializationBodies = /* @__PURE__ */ new Set([readyMessage, legacyReadyMessage]);
function initializationBody(message) {
	const text = message.content.filter((block) => block.type === "text").map((block) => block.text ?? "").join("");
	const normalized = (text.startsWith(relayPrefix) ? text.slice(26).trimStart() : text).trim();
	return initializationBodies.has(normalized) ? normalized : void 0;
}
function isCastorInitializationMessage(message, rootId) {
	if (initializationBody(message) === void 0) return false;
	if (message.source.kind === "user") return true;
	return message.source.kind === "agent-message" && message.source.senderSessionId === rootId;
}
function castorInitializationMessageIdOf(event, rootId) {
	if (event.type !== "agent/inbox/spliced") return void 0;
	const data = event.data;
	if (data.target !== "next-turn") return void 0;
	return data.inserted?.find((message) => isCastorInitializationMessage(message, rootId))?.id;
}
var TeamService = class {
	ctx;
	store;
	initializing = /* @__PURE__ */ new Map();
	starting = /* @__PURE__ */ new Map();
	verified = /* @__PURE__ */ new WeakSet();
	constructor(ctx, store) {
		this.ctx = ctx;
		this.store = store;
	}
	async bindCreatedCastor(agent) {
		const parentId = agent.session.header.parentSession;
		const start = this.starting.get(agent.id);
		if (agent.session.header.origin !== "subagent" || parentId === void 0) throw new Error(`Preset ${presetId("castor")} requires a subagent Session`);
		const parent = await this.store.readStored(parentId);
		if (parent?.role !== "pollux") throw new Error(`Session ${parentId}: Castor parent is not Pollux`);
		const rootId = SessionId(parent.rootSessionId);
		if (start !== void 0 && (start.rootId !== rootId || start.parentId !== parentId)) throw new Error(`Session ${agent.id}: incorrect Castor parent or root`);
		if (parent.castor !== void 0 && parent.castor.childId !== agent.id) throw new Error(`Session ${agent.id}: Pollux is already bound to Castor ${parent.castor.childId}`);
		const prior = this.store.read(agent.session);
		if (prior?.role === "castor" && prior.rootSessionId === rootId) return;
		await this.store.withTeamLock(rootId, (tx) => tx.update(agent.session, (current) => current === null ? {
			schemaVersion: 1,
			revision: 1,
			rootSessionId: rootId,
			sessionId: agent.id,
			role: "castor"
		} : current.role === "castor" && current.rootSessionId === rootId ? current : (() => {
			throw new Error(`Session ${agent.id}: inconsistent Castor identity`);
		})()));
	}
	isInitializingCastor(id) {
		return this.starting.has(id);
	}
	async read(id) {
		const live = this.ctx.agents.get(id);
		return live ? this.store.read(live.session) : this.store.readStored(id);
	}
	rootIdOf(agent) {
		const state = this.store.read(agent.session);
		if (state) return SessionId(state.rootSessionId);
		return agent.session.header.parentSession ?? agent.id;
	}
	async contextOf(agent) {
		if (this.ctx.agents.get(agent.id) !== agent) throw new Error(`Session ${agent.id}: calling Agent is inactive`);
		const state = this.store.read(agent.session);
		if (!state || this.ctx.agentPresets.composedPreset(agent.ctx) !== presetId(state.role)) throw new Error(`Session ${agent.id}: gemini-team role is unavailable`);
		const rootId = SessionId(state.rootSessionId);
		const root = state.role === "pollux" ? state : await this.read(rootId);
		if (root?.role !== "pollux") throw new Error(`Session ${agent.id}: team root is not Pollux`);
		if (this.ctx.subagents.rootOf(agent).id !== rootId) throw new Error(`Session ${agent.id}: subagent root is not Pollux ${rootId}`);
		if (state.role === "castor") {
			if (root.castor?.childId !== agent.id || agent.session.header.parentSession !== rootId) throw new Error(`Session ${agent.id}: Castor binding could not be confirmed`);
		}
		return {
			role: state.role,
			rootId,
			root
		};
	}
	ensureTeam(root, signal) {
		if (this.verified.has(root)) return Promise.resolve();
		const running = this.initializing.get(root.id);
		if (running) return running;
		const initialized = this.initialize(root, signal).then(() => {
			this.verified.add(root);
		}).finally(() => this.initializing.delete(root.id));
		this.initializing.set(root.id, initialized);
		return initialized;
	}
	async installPollux(agent, signal) {
		if (this.store.read(agent.session) !== null) return;
		await this.ctx.agentTeams.setEnabled(agent, true, signal);
		await this.store.withTeamLock(agent.id, (tx) => tx.update(agent.session, () => ({
			schemaVersion: 1,
			revision: 1,
			rootSessionId: agent.id,
			sessionId: agent.id,
			role: "pollux",
			activeTask: false,
			waitingUser: false
		})));
	}
	rootSnapshot(root) {
		const current = this.store.read(root.session);
		if (current?.role !== "pollux") throw new Error(`Session ${root.id}: missing Pollux state`);
		return current;
	}
	async initialize(root, signal) {
		if (this.ctx.subagents.rootOf(root) !== root) throw new Error(`Session ${root.id}: gemini-team requires the live Pollux root`);
		if (this.store.read(root.session) === null) await this.installPollux(root, signal);
		const state = this.rootSnapshot(root);
		if (state.castor?.messageId !== void 0) {
			await this.verifyCastor(root, {
				childId: state.castor.childId,
				messageId: state.castor.messageId
			}, signal);
			return;
		}
		await this.ensureCastor(root, signal);
	}
	async ensureCastor(root, signal) {
		const existing = this.rootSnapshot(root).castor;
		if (existing?.messageId !== void 0) {
			await this.verifyCastor(root, {
				childId: existing.childId,
				messageId: existing.messageId
			}, signal);
			return;
		}
		const childId = SessionId(existing?.childId ?? `session-${randomUUID()}`);
		if (existing === void 0) await this.saveCastor(root, { childId });
		const matching = await this.findCastor(root, childId, signal);
		if (matching !== (await this.ctx.sessionPersistence.stat(childId, { signal }) !== void 0)) throw new Error(`Session ${root.id}: incomplete Castor catalog and Session for ${childId}`);
		let messageId;
		let bindingSaved = false;
		if (matching) {
			using observation = await this.ctx.sessionQuery.observeSession(childId, { signal });
			const found = observation.events.map((event) => castorInitializationMessageIdOf(event, root.id)).find((id) => id !== void 0);
			if (found === void 0) throw new Error(`Session ${childId}: missing Castor initialization input`);
			messageId = found;
		} else {
			this.starting.set(childId, {
				rootId: root.id,
				parentId: root.id
			});
			try {
				const activation = await this.ctx.subagents.startActivation({
					provider: "spawn",
					childId,
					name: "castor",
					label: "castor",
					agentPreset: presetId("castor"),
					parent: root,
					agentOptions: agentOptionsOf(root),
					delivery: "caller",
					prompt: [{
						type: "text",
						text: readyMessage
					}],
					signal
				});
				messageId = activation.messageId;
				await this.saveCastor(root, {
					childId,
					messageId
				});
				bindingSaved = true;
				const result = await activation.result;
				if (result.stopReason !== "completed") throw new Error(`Session ${childId}: Castor initialization stopped: ${result.stopReason}`);
			} finally {
				this.starting.delete(childId);
			}
			if (!await this.ctx.sessions.flush(root.session)) throw new Error(`Session ${root.id}: Castor durability unavailable`);
		}
		const castor = {
			childId,
			messageId
		};
		await this.verifyCastor(root, castor, signal);
		if (!bindingSaved) await this.saveCastor(root, castor);
	}
	async findCastor(root, childId, signal) {
		const matches = (await this.ctx.subagents.listDescendants(root.id, signal)).filter((row) => row.id === childId || row.parentId === root.id && row.path === "castor");
		if (matches.length === 0) return false;
		const [candidate] = matches;
		if (matches.length !== 1 || candidate?.kind !== "child" || candidate.mode !== "continuable" || candidate.parentId !== root.id || candidate.id !== childId || candidate.name !== "castor") throw new Error(`Session ${root.id}: inconsistent Castor ${childId}`);
		return true;
	}
	async verifyCastor(root, castor, signal) {
		const childId = SessionId(castor.childId);
		if (!await this.findCastor(root, childId, signal)) throw new Error(`Session ${root.id}: missing Castor catalog entry ${childId}`);
		const stored = await this.store.readStored(childId);
		using observation = await this.ctx.sessionQuery.observeSession(childId, { signal });
		if (stored?.rootSessionId !== root.id || stored.role !== "castor" || observation.header.parentSession !== root.id || observation.projections?.values.agentPreset !== presetId("castor") || !observation.events.some((event) => event.type === "agent/inbox/spliced" && event.data.inserted.some((message) => message.id === castor.messageId))) throw new Error(`Session ${childId}: could not confirm persisted Castor identity and initialization`);
	}
	async saveCastor(root, castor) {
		await this.store.withTeamLock(root.id, (tx) => tx.update(root.session, (previous) => {
			if (previous?.role !== "pollux") throw new Error(`Session ${root.id}: missing Pollux state`);
			return {
				...previous,
				revision: previous.revision + 1,
				castor: {
					childId: castor.childId,
					...castor.messageId === void 0 ? {} : { messageId: castor.messageId }
				}
			};
		}));
	}
};
function agentOptionsOf(agent) {
	const selected = agent.model.current();
	const provider = selected?.provider ?? agent.session.requestHeader()?.config.provider ?? agent.options.provider;
	const model = selected?.model ?? agent.session.requestHeader()?.config.model ?? agent.options.model;
	if (provider === void 0 || model === void 0) throw new Error(`Session ${agent.id}: Pollux has no model route`);
	const effort = selected?.reasoningEffort ?? agent.session.requestHeader()?.config.reasoningEffort ?? agent.options.reasoningEffort;
	return {
		provider,
		model,
		...effort === void 0 ? {} : { reasoningEffort: ReasoningEffortId(effort) }
	};
}
// src/task-list.ts
const activeTrueMarker = /\bactive["']?\s*:\s*true\b/gi;
/** Count the explicit active markers in the pollux's natural-language task list. */
function activeTaskCount(content) {
	return content.match(activeTrueMarker)?.length ?? 0;
}
function activeTaskRule(content) {
	const count = activeTaskCount(content);
	return count === 1 ? "ok" : count === 0 ? "missing" : "multiple";
}
// src/waiting-user.ts
const deferredSources = /* @__PURE__ */ new Set([
	"agent-message",
	"gemini-team-notify",
	"subagent-settled",
	"gemini-team-supervisor"
]);
/** Whether the current Pollux turn was started by user input or a team notification. */
function polluxTurnSource(messages) {
	if (messages.some((message) => message.source.kind === "user")) return "user";
	return messages.some((message) => message.source.kind === "gemini-team-notify") ? "notification" : "other";
}
/** Whether Supervisor may start a normal pollux turn for this team snapshot. */
function polluxWakeAllowed(state) {
	return state.activeTask === true && state.waitingUser !== true;
}
/** Separate a waking batch into real user input, held team traffic, and ordinary runtime context. */
function partitionWaitingInput(messages, ignoredSettlementSenders = /* @__PURE__ */ new Set()) {
	const user = [];
	const deferred = [];
	const ignored = [];
	const immediate = [];
	for (const message of messages) if (message.source.kind === "user") user.push(message);
	else if (message.source.kind === "subagent-settled" && message.source.senderSessionId !== void 0 && ignoredSettlementSenders.has(message.source.senderSessionId)) ignored.push(message);
	else if (deferredSources.has(message.source.kind)) deferred.push(message);
	else immediate.push(message);
	return {
		user,
		deferred,
		ignored,
		immediate
	};
}
/** Drop ignored lifecycle settlements from the final model-visible step batch. */
function filterIgnoredSettlements(messages, ignored) {
	const held = new Set(ignored);
	return messages.filter((message) => !held.has(message));
}
/** Runtime snapshots alone do not justify spending a model step. */
function hasBusinessInput(messages) {
	return messages.some((message) => message.source.kind !== "runtime-context" && message.source.kind !== "working-directory");
}
/**
* Record real Pollux user input only after the host's `next()` and CacheGuard
* have both admitted the batch. A rejected guard (stop, manual compaction, or
* deferred compaction) leaves the messages uncharged; successful requeue and
* re-admission record the same batch once. Non-Pollux roles are never charged.
*/
async function admitPreStepUserInput(input) {
	const guarded = input.modelSelection === void 0 ? input.requested : await input.guard(input.requested);
	if (guarded.kind === "enter" && input.role === "pollux" && input.userInputCount > 0) await input.recordAccepted();
	return guarded;
}
// src/interactions.ts
var TeamError = class extends Error {
	code;
	constructor(message, code) {
		super(message);
		this.code = code;
		this.name = "TeamError";
	}
};
function requireContent(content, kind) {
	const value = content.trim();
	if (value === "") throw new TeamError(`终止动作 ${kind} 缺少内容。`, "GEMINI_TERMINAL_RESPONSE");
	return value;
}
var Interactions = class {
	ctx;
	store;
	teams;
	ledger;
	stopTeam;
	waiting = /* @__PURE__ */ new Set();
	polluxTurns = /* @__PURE__ */ new WeakMap();
	terminalDisplayPending = /* @__PURE__ */ new Map();
	disposed = false;
	constructor(ctx, store, teams, ledger, stopTeam) {
		this.ctx = ctx;
		this.store = store;
		this.teams = teams;
		this.ledger = ledger;
		this.stopTeam = stopTeam;
		ctx.on("tools/result", (exec, result) => {
			const pending = this.terminalDisplayPending.get(exec);
			if (pending === void 0) return;
			this.terminalDisplayPending.delete(exec);
			if (result.isError || exec.agent !== pending.agent) return;
			appendUserDisplay(pending.agent, pending.turn, pending.text);
		});
	}
	async handoff(exec, input) {
		if (!exec.agent) throw new TeamError("Tool call has no Agent", "GEMINI_BAD_CALL");
		const team = await this.teams.contextOf(exec.agent);
		if (team.role === "pollux") {
			if (this.waiting.has(team.rootId) || team.root.waitingUser === true) throw new TeamError("当前正在等待用户回答。收到真实用户回复后再继续团队交互。", "GEMINI_WAITING_USER");
			if (![
				"work",
				"ask",
				"reply"
			].includes(input.kind)) throw new TeamError(`Pollux cannot send ${input.kind}`, "GEMINI_ROLE_MISMATCH");
			return this.polluxHandoff(team, exec.agent, input.kind, input.content, exec.signal);
		}
		if (!["ask", "reply"].includes(input.kind)) throw new TeamError(`Castor cannot send ${input.kind}`, "GEMINI_ROLE_MISMATCH");
		this.assertActive(team);
		const channel = this.handoffChannel(team.rootId, "castor", "pollux", "castor", input.kind);
		await this.ledger.preflight(team.rootId, "castor", "pollux", channel, input.kind === "ask" ? { body: input.content } : void 0);
		await this.sendText(exec.agent, SessionId(team.rootId), `Team ${input.kind}\n\n${input.content}`, exec.signal);
		try {
			await this.ledger.record(team.rootId, "castor", "pollux", channel, input.kind === "ask" ? { body: input.content } : void 0);
		} catch (error) {
			throw this.deliveryBookkeepingError(input.kind, error);
		}
		return { accepted: true };
	}
	async notifyPollux(exec, input) {
		const team = await this.castorTeam(exec);
		const goal = input.goal.trim();
		const status = input.status.trim();
		if (goal === "" || status === "") throw new TeamError("notify_pollux 需要非空的 goal 和 status。", "GEMINI_BAD_CALL");
		const target = SessionId(team.rootId);
		const targetAgent = this.ctx.agents.get(target);
		if (targetAgent === void 0) throw new TeamError(`Session ${target}: Pollux is unavailable`, "GEMINI_AGENT_UNAVAILABLE");
		exec.signal.throwIfAborted();
		this.enqueueNotification(targetAgent, exec.agent, {
			goal,
			status
		}, this.polluxTurns.get(targetAgent)?.source === "notification", team.root.waitingUser === true);
	}
	async correctCastor(exec, input) {
		const team = await this.polluxTeam(exec);
		const content = input.content;
		if (content.trim() === "") throw new TeamError("correct_castor 需要非空的 content。", "GEMINI_BAD_CALL");
		const castor = team.root.castor;
		if (castor === void 0) throw new TeamError("Castor 尚未就绪。", "GEMINI_STATE_MISSING");
		this.assertActive(team);
		if (this.ledger.balance(team.rootId, "pollux", "castor", "work") === 0) throw new TeamError("当前没有开放的 work，无法向 Castor 发送要求或纠正。", "GEMINI_LEDGER_NO_DEBT");
		exec.signal.throwIfAborted();
		await (this.ledger.preflightCorrect?.(team.rootId, "work", "pollux", "castor", {
			by: "pollux",
			content
		}) ?? Promise.resolve());
		await this.ctx.subagents.sendMessage(exec.agent, SessionId(castor.childId), [{
			type: "text",
			text: `Pollux instruction\n\n${content}`
		}], { signal: exec.signal });
		try {
			await this.ledger.correct(team.rootId, "work", "pollux", "castor", {
				by: "pollux",
				content
			});
		} catch (error) {
			throw this.deliveryBookkeepingError("correct", error);
		}
	}
	async reportPolluxResult(exec, input) {
		const team = await this.castorTeam(exec);
		this.assertActive(team);
		this.assertOpenPolluxWork(team);
		await this.ledger.preflight(team.rootId, "castor", "pollux", "work");
		await this.sendText(exec.agent, SessionId(team.rootId), `Castor report-close (result)\n\n${input.content}`, exec.signal);
		try {
			await this.ledger.record(team.rootId, "castor", "pollux", "work");
		} catch (error) {
			throw this.deliveryBookkeepingError("report", error);
		}
	}
	async reportPolluxFailure(exec, input) {
		const team = await this.castorTeam(exec);
		this.assertActive(team);
		this.assertOpenPolluxWork(team);
		await this.ledger.preflight(team.rootId, "castor", "pollux", "work");
		await this.sendText(exec.agent, SessionId(team.rootId), `Castor report-close (failure)\n\n${input.content}`, exec.signal);
		try {
			await this.ledger.record(team.rootId, "castor", "pollux", "work");
		} catch (error) {
			throw this.deliveryBookkeepingError("report", error);
		}
	}
	async polluxTool(exec, action, display) {
		if (!exec.agent) throw new TeamError("Tool call has no Agent", "GEMINI_BAD_CALL");
		const team = await this.teams.contextOf(exec.agent);
		if (team.role !== "pollux") throw new TeamError(`Operation unavailable to ${team.role}`, "GEMINI_ROLE_MISMATCH");
		const turn = this.ctx.agents.turnBoundaryOf(exec.agent.session).lastTurn;
		if (turn <= 0) throw new TeamError(`Session ${exec.agent.id}: terminal tool ran outside a turn`, "GEMINI_TERMINAL_TURN");
		if (terminalIntentFor(exec.agent, turn)) throw new TeamError(`Session ${exec.agent.id}: turn ${turn} already has a terminal intent`, "GEMINI_TERMINAL_DUPLICATE");
		await this.applyPolluxAction(exec.agent, team, action, exec.signal);
		const text = display?.trim() || "";
		recordTerminalIntent(exec.agent, turn, action.kind, text || void 0);
		if (text !== "") this.terminalDisplayPending.set(exec, {
			agent: exec.agent,
			turn,
			text
		});
		exec.concludeTurn();
		return {
			accepted: true,
			display: text
		};
	}
	async reconcileTerminal(agent, turn, signal) {
		if (turn <= 0) throw new TeamError(`Session ${agent.id}: terminal check ran outside a turn`, "GEMINI_TERMINAL_TURN");
		if (terminalIntentFor(agent, turn)) return;
		const team = await this.teams.contextOf(agent);
		if (team.role !== "pollux") throw new Error(`Session ${agent.id}: terminal recovery requires Pollux`);
		const options = terminalOptions(this.terminalAvailability(team));
		const existingDisplay = lastAssistantVisibleText(agent, turn);
		const decision = parseRecoveryDecision(await this.requestTerminalDecision(agent, turn, existingDisplay, options, signal), options.map((option) => option.kind), existingDisplay);
		if (decision.kind === "unknown") throw new TeamError(`Pollux 终止意图无法确定：${decision.reason ?? "未提供原因"}`, "GEMINI_TERMINAL_UNKNOWN");
		const action = this.recoveryAction(decision, existingDisplay);
		await this.applyPolluxAction(agent, team, action, signal);
		recordTerminalIntent(agent, turn, decision.kind, visibleDisplay(decision, existingDisplay) || void 0);
		appendUserDisplay(agent, turn, visibleDisplay(decision, existingDisplay));
	}
	async status(exec) {
		if (!exec.agent) throw new TeamError("Tool call has no Agent", "GEMINI_BAD_CALL");
		const team = await this.teams.contextOf(exec.agent);
		this.ledger.assertValid(team.rootId);
		const ledger = this.ledger.read(team.rootId);
		return {
			role: team.role,
			activeTask: team.root.activeTask === true,
			waitingUser: team.root.waitingUser === true,
			total: this.ledger.total(team.rootId),
			entries: this.ledger.entries(team.rootId),
			personalLedger: renderPersonalLedger({
				role: team.role,
				ledger
			})
		};
	}
	async readTaskList(exec) {
		return { content: (await this.polluxTeam(exec)).root.taskList ?? "" };
	}
	async updateTaskList(exec, input) {
		const team = await this.polluxTeam(exec);
		const content = input.content.trim();
		const active = activeTaskCount(content);
		if (active > 1) throw new TeamError(`任务清单包含 ${String(active)} 个 active: true。请只保留一个当前推进中的任务。`, "GEMINI_TASK_LIST_MULTIPLE_ACTIVE");
		await this.store.withTeamLock(team.rootId, (tx) => tx.update(team.rootId, (current) => {
			if (current?.role !== "pollux") throw new TeamError(`Missing Pollux state ${team.rootId}`, "GEMINI_STATE_MISSING");
			return {
				...current,
				revision: current.revision + 1,
				taskList: content
			};
		}));
		return { content };
	}
	async clearWaitingUser(agent) {
		const state = this.store.read(agent.session);
		if (state?.role !== "pollux" || state.waitingUser !== true) return;
		this.waiting.delete(SessionId(state.rootSessionId));
		await this.setWaitingUser(SessionId(state.rootSessionId), false);
	}
	async recordUserInput(agent, count) {
		if (count <= 0) return;
		const state = this.store.read(agent.session);
		if (state?.role !== "pollux") throw new TeamError(`Session ${agent.id}: user input belongs to Pollux`, "GEMINI_ROLE_MISMATCH");
		for (let index = 0; index < count; index += 1) await this.ledger.record(SessionId(state.rootSessionId), "user", "pollux", "user");
		const turn = this.ctx.agents.turnBoundaryOf(agent.session).lastTurn;
		if (turn > 0) this.polluxTurns.set(agent, {
			turn,
			source: "user"
		});
	}
	classifyPolluxTurn(agent, turn, messages) {
		const source = polluxTurnSource(messages);
		const current = this.polluxTurns.get(agent);
		if (current?.turn === turn && current.source === "user") return;
		if (current?.turn === turn && source === "other") return;
		this.polluxTurns.set(agent, {
			turn,
			source
		});
	}
	async recordUserReply(agent, turn) {
		const state = this.store.read(agent.session);
		if (state?.role !== "pollux") throw new TeamError(`Session ${agent.id}: user reply belongs to Pollux`, "GEMINI_ROLE_MISMATCH");
		const rootId = SessionId(state.rootSessionId);
		if (!this.ledger.hasCredit(rootId, "pollux", "user", "user")) return;
		if (terminalIntentFor(agent, turn)) {
			await this.ledger.record(rootId, "pollux", "user", "user");
			return;
		}
		if (!agent.session.snapshotEvents().filter((event) => event.type === "assistant/message" && event.data.turn === turn && event.data.message.content.some((block) => block.type === "text" && block.text.trim().length > 0) && !event.data.message.content.some((block) => block.type === "tool-call")).at(-1)) return;
		await this.ledger.record(rootId, "pollux", "user", "user");
	}
	dispose() {
		this.disposed = true;
		this.waiting.clear();
		this.terminalDisplayPending.clear();
	}
	async polluxTeam(exec) {
		if (!exec.agent) throw new TeamError("Tool call has no Agent", "GEMINI_BAD_CALL");
		const team = await this.teams.contextOf(exec.agent);
		if (team.role !== "pollux") throw new TeamError(`Operation unavailable to ${team.role}`, "GEMINI_ROLE_MISMATCH");
		return team;
	}
	async castorTeam(exec) {
		if (!exec.agent) throw new TeamError("Tool call has no Agent", "GEMINI_BAD_CALL");
		const team = await this.teams.contextOf(exec.agent);
		if (team.role !== "castor") throw new TeamError(`Operation unavailable to ${team.role}`, "GEMINI_ROLE_MISMATCH");
		return team;
	}
	async setActiveTask(rootId, active) {
		await this.store.withTeamLock(rootId, (tx) => tx.update(rootId, (current) => {
			if (current?.role !== "pollux") throw new TeamError(`Missing Pollux state ${rootId}`, "GEMINI_STATE_MISSING");
			return {
				...current,
				revision: current.revision + 1,
				activeTask: active,
				waitingUser: active ? current.waitingUser : false
			};
		}));
	}
	async setWaitingUser(rootId, waiting) {
		await this.store.withTeamLock(rootId, (tx) => tx.update(rootId, (current) => {
			if (current?.role !== "pollux") throw new TeamError(`Missing Pollux state ${rootId}`, "GEMINI_STATE_MISSING");
			return {
				...current,
				revision: current.revision + 1,
				waitingUser: waiting
			};
		}));
	}
	async setWaitingRoot(rootId) {
		this.waiting.add(rootId);
		try {
			await this.setWaitingUser(rootId, true);
		} catch (error) {
			this.waiting.delete(rootId);
			throw error;
		}
	}
	assertActive(team) {
		if (team.root.activeTask !== true) throw new TeamError("当前没有进行中的团队工作，无法执行此操作。需要开始一项工作时，请调用 start_work。", "GEMINI_WORK_NOT_FOUND");
	}
	assertOpenPolluxWork(team) {
		if (!this.ledger.hasCredit(team.rootId, "castor", "pollux", "work")) throw new TeamError("当前没有开放的 work 可以交付。", "GEMINI_LEDGER_NO_DEBT");
	}
	terminalAvailability(team) {
		const teamEntries = this.ledger.entries(team.rootId).filter((entry) => entry.channel !== "user");
		return {
			teamReady: team.root.castor?.messageId !== void 0,
			activeTask: team.root.activeTask === true,
			taskListActive: activeTaskCount(team.root.taskList ?? ""),
			openWork: this.ledger.balance(team.rootId, "pollux", "castor", "work") !== 0,
			openQuestion: this.ledger.hasCredit(team.rootId, "pollux", "castor", "question"),
			openTeamInteraction: teamEntries.some((entry) => entry.balance !== 0),
			teamSettled: teamEntries.every((entry) => entry.balance === 0)
		};
	}
	async requestTerminalDecision(agent, turn, existingDisplay, options, signal) {
		const assembler = new BlockAssembler();
		const request = terminalRecoveryRequest({
			header: agent.session.requestHeader(),
			messages: agent.session.deriveMessages(),
			toolHistory: agent.session.toolHistory(),
			recovery: recoveryMessage({
				turn,
				existingDisplay,
				options
			}),
			sessionId: agent.id,
			signal
		});
		for await (const chunk of this.ctx.llm.stream(request)) {
			signal.throwIfAborted();
			assembler.push(chunk);
		}
		signal.throwIfAborted();
		this.assertFinish(assembler.finish);
		const raw = assembler.blocks().filter((block) => block.type === "text").map((block) => block.text).join("");
		if (raw.trim() === "") throw new TeamError("终止意图恢复没有返回文本。", "GEMINI_TERMINAL_RESPONSE");
		return raw;
	}
	assertFinish(finish) {
		if (finish.kind === "error" || finish.kind === "aborted") throw LlmError.fromFailure(finish.failure);
		if (finish.kind === "max-tokens") throw new TeamError("终止意图恢复输出达到 token 上限。", "GEMINI_TERMINAL_RESPONSE");
	}
	recoveryAction(decision, existingDisplay) {
		const content = actionContent(decision, existingDisplay);
		switch (decision.kind) {
			case "reply_user": return {
				kind: decision.kind,
				content: content || visibleDisplay(decision, existingDisplay)
			};
			case "waiting_user": return {
				kind: decision.kind,
				question: requireContent(content, decision.kind)
			};
			case "wait_team": return { kind: decision.kind };
			case "start_work": return {
				kind: decision.kind,
				content: requireContent(content, decision.kind)
			};
			case "ask_castor": return {
				kind: decision.kind,
				content: requireContent(content, decision.kind)
			};
			case "reply_castor": return {
				kind: decision.kind,
				content: requireContent(content, decision.kind)
			};
			case "team_finish": return { kind: decision.kind };
			case "team_stop": return {
				kind: decision.kind,
				reason: requireContent(content, decision.kind)
			};
			case "unknown": throw new TeamError("unknown terminal recovery action reached execution", "GEMINI_TERMINAL_UNKNOWN");
		}
	}
	async applyPolluxAction(agent, team, action, signal) {
		if (team.root.waitingUser === true && action.kind !== "waiting_user" && action.kind !== "reply_user") throw new TeamError("当前正在等待用户回答。收到真实用户回复后再继续团队交互。", "GEMINI_WAITING_USER");
		if (this.ledger.hasCredit(team.rootId, "pollux", "castor", "question") && action.kind !== "reply_castor" && action.kind !== "reply_user" && action.kind !== "waiting_user" && action.kind !== "team_stop") throw new TeamError("Castor 当前有等待回答的问题。先用 reply_castor 回答它，或等待用户输入。", "GEMINI_QUESTION_OPEN");
		switch (action.kind) {
			case "reply_user": return;
			case "waiting_user":
				if (team.root.waitingUser !== true) await this.setWaitingRoot(team.rootId);
				return;
			case "wait_team":
				this.assertActive(team);
				if (!this.ledger.entries(team.rootId).some((entry) => entry.channel !== "user" && entry.balance !== 0)) throw new TeamError("wait_team 被拒绝：当前没有等待中的团队交互。", "GEMINI_LEDGER_NO_DEBT");
				return;
			case "start_work":
			case "ask_castor":
			case "reply_castor": {
				const kind = action.kind === "start_work" ? "work" : action.kind === "ask_castor" ? "ask" : "reply";
				await this.polluxHandoff(team, agent, kind, action.content, signal);
				return;
			}
			case "team_finish":
				await this.finishPollux(team);
				return;
			case "team_stop":
				await this.stopPollux(team, action.reason);
				return;
		}
	}
	async polluxHandoff(team, agent, kind, content, signal) {
		if (content.trim() === "") throw new TeamError(`${kind} 需要正文内容。`, "GEMINI_BAD_CALL");
		if (kind === "work") this.assertActiveTaskList(team);
		const castor = team.root.castor;
		if (castor === void 0) throw new TeamError("Castor 尚未就绪。", "GEMINI_STATE_MISSING");
		const target = SessionId(castor.childId);
		if (kind === "work") {
			if (this.ledger.balance(team.rootId, "pollux", "castor", "work") !== 0) throw new TeamError("当前已有进行中的 work。追加要求或纠正方向请使用 correct_castor；发起新的 work 前需等待当前 work 收口。", "GEMINI_LEDGER_OPEN");
		} else this.assertActive(team);
		const channel = this.handoffChannel(team.rootId, "pollux", "castor", "pollux", kind);
		await this.ledger.preflight(team.rootId, "pollux", "castor", channel, kind === "reply" ? void 0 : { body: content });
		await this.sendText(agent, target, `Team ${kind}\n\n${content}`, signal);
		try {
			await this.ledger.record(team.rootId, "pollux", "castor", channel, kind === "reply" ? void 0 : { body: content });
		} catch (error) {
			throw this.deliveryBookkeepingError(kind, error);
		}
		if (kind === "work") await this.setActiveTask(team.rootId, true);
	}
	assertActiveTaskList(team) {
		const content = team.root.taskList ?? "";
		const rule = activeTaskRule(content);
		if (rule === "missing") throw new TeamError("任务清单中没有 active: true。请先调用 update_task_list。", "GEMINI_TASK_LIST_ACTIVE_REQUIRED");
		if (rule === "multiple") throw new TeamError(`任务清单包含 ${String(activeTaskCount(content))} 个 active: true。请只保留一个。`, "GEMINI_TASK_LIST_MULTIPLE_ACTIVE");
	}
	async finishPollux(team) {
		if (this.waiting.has(team.rootId) || team.root.waitingUser === true) throw new TeamError("当前正在等待用户回答，不能结束团队工作。", "GEMINI_WAITING_USER");
		if (team.root.activeTask !== true) throw new TeamError("当前没有可结束的团队工作。", "GEMINI_WORK_NOT_FOUND");
		this.ledger.assertTeamSettled(team.rootId);
		await this.setActiveTask(team.rootId, false);
	}
	async stopPollux(team, _reason) {
		if (this.waiting.has(team.rootId) || team.root.waitingUser === true) throw new TeamError("当前正在等待用户回答，不能停止团队工作。", "GEMINI_WAITING_USER");
		if (team.root.activeTask !== true) throw new TeamError("当前没有可停止的团队工作。", "GEMINI_WORK_NOT_FOUND");
		await this.setActiveTask(team.rootId, false);
		await this.stopTeam(team.rootId);
		await this.ledger.settleTeam(team.rootId);
	}
	/** Delivery already happened when the post-send bookkeeping fails; state stays explicitly uncertain. */
	deliveryBookkeepingError(kind, cause) {
		return new TeamError(`消息已投递，但账本记录失败（${kind}）：${cause instanceof Error ? cause.message : String(cause)}。投递与账本现在可能不一致；不要自动重试发送，请先核对账本和对话后再按显式恢复流程处理。`, "GEMINI_DELIVERY_UNACCOUNTED");
	}
	async sendText(agent, target, text, signal) {
		if (this.disposed) throw new TeamError("Team interactions stopped", "GEMINI_STOPPED");
		const targetState = this.store.read(target);
		if (targetState?.role === "pollux" && targetState.waitingUser === true) {
			const targetAgent = this.ctx.agents.get(target);
			if (targetAgent === void 0) throw new TeamError(`Session ${target}: Pollux is unavailable while waiting for the user`, "GEMINI_AGENT_UNAVAILABLE");
			targetAgent.send(this.relayMessage(agent, text), "next-step", false);
			return;
		}
		await this.ctx.subagents.sendMessage(agent, target, [{
			type: "text",
			text
		}], { signal });
	}
	enqueueNotification(target, sender, notification, activeNotificationTurn, waitingUser) {
		const steer = activeNotificationTurn || waitingUser;
		const tail = (steer ? target.inbox.nextStep : target.inbox.nextTurn).at(-1);
		const pendingBatch = tail !== void 0 && tail.source.kind === "gemini-team-notify" && tail.source.senderSessionId === sender.id ? {
			id: tail.id,
			notifications: tail.source.notifications
		} : void 0;
		if (pendingBatch !== void 0) {
			const combined = this.notificationMessage(sender, [...pendingBatch.notifications, notification]);
			if (target.inbox.replace(pendingBatch.id, combined)) return;
		}
		const message = this.notificationMessage(sender, [notification]);
		if (steer) {
			target.steer(message);
			return;
		}
		target.followup(message);
	}
	notificationMessage(sender, notifications) {
		const body = [
			`Castor Agent → Pollux · notify_pollux 阶段通知（${notifications.length} 条）`,
			"来源：Castor Agent",
			"",
			...notifications.flatMap((notification, index) => [
				`[${index + 1}/${notifications.length}]`,
				`目标：${notification.goal}`,
				`实现情况：${notification.status}`,
				...index + 1 === notifications.length ? [] : [""]
			])
		].join("\n");
		return createUserMessage({
			content: [{
				type: "text",
				text: body
			}],
			source: {
				kind: "gemini-team-notify",
				form: "relay",
				senderSessionId: sender.id,
				notifications: notifications.map((notification) => ({
					goal: notification.goal,
					status: notification.status
				}))
			}
		});
	}
	relayMessage(agent, text) {
		const senderRole = this.store.read(agent.session)?.role ?? agent.id;
		return createUserMessage({
			content: [{
				type: "text",
				text: `Agent ${senderRole} sent a message: `
			}, {
				type: "text",
				text
			}],
			source: {
				kind: "agent-message",
				form: "relay",
				senderSessionId: agent.id
			}
		});
	}
	handoffChannel(rootId, from, to, role, kind) {
		if (kind === "ask") return "question";
		if (kind === "work") {
			if (role !== "pollux") throw new TeamError(`${role} cannot account ${kind}`, "GEMINI_ROLE_MISMATCH");
			return "work";
		}
		if (kind === "reply") {
			if (this.ledger.balance(rootId, from, to, "question") <= 0) throw new TeamError("当前没有需要回复的问题。", "GEMINI_LEDGER_NO_DEBT");
			return "question";
		}
		throw new TeamError(`${role} cannot account ${kind}`, "GEMINI_ROLE_MISMATCH");
	}
};
// src/tools.ts
const text = { type: "string" };
const json = (value) => [{
	type: "text",
	text: JSON.stringify(value)
}];
const accepted = {
	type: "object",
	additionalProperties: false,
	properties: { accepted: { type: "boolean" } }
};
const notifyOutput = {
	type: "object",
	additionalProperties: false,
	properties: { interrupted: {
		type: "array",
		required: true,
		items: {
			type: "object",
			additionalProperties: false,
			properties: {
				name: {
					...text,
					required: true
				},
				arguments: {
					...text,
					required: true
				}
			}
		}
	} }
};
const notifyRender = (_args, value) => [{
	type: "text",
	text: value.interrupted.length === 0 ? "已通知 Pollux。" : [
		"已通知 Pollux。",
		"继续执行被拦截的工具调用：",
		...value.interrupted.map((call) => `${call.name}(${call.arguments})`)
	].join("\n")
}];
const terminalOutput = {
	type: "object",
	additionalProperties: false,
	properties: {
		accepted: { type: "boolean" },
		display: { type: "string" }
	}
};
const terminalRender = (_args, value) => [{
	type: "text",
	text: value.display || "已结束当前 turn。"
}];
const taskListOutput = {
	type: "object",
	additionalProperties: false,
	properties: { content: text }
};
const taskListRender = (_args, value) => [{
	type: "text",
	text: value.content || "任务列表为空。"
}];
function installTeamTools(agent, role, interactions, checkpoint) {
	const tools = [];
	if (role === "pollux") tools.push(defineTool({
		name: "read_task_list",
		description: "读取 Pollux 当前维护的任务清单。清单只包含尚未完成或放弃的任务。",
		parameters: {},
		output: {
			schema: taskListOutput,
			render: taskListRender
		},
		execute: (_args, exec) => interactions.readTaskList(exec)
	}), defineTool({
		name: "update_task_list",
		description: "用 content 整体替换当前任务清单。每项写 title、note、active；active: true 最多一个。",
		parameters: { content: {
			...text,
			required: true
		} },
		output: {
			schema: taskListOutput,
			render: taskListRender
		},
		execute: ({ content }, exec) => interactions.updateTaskList(exec, { content })
	}), defineTool({
		name: "correct_castor",
		description: "在存在正文的当前开放 work 内向 Castor 追加要求或纠正执行方向；旧格式无正文的开放 work 需先走既有显式恢复流程。内容会直接插入 Castor 的下一步，并作为纠正记录显示在 personalLedger；不结清 work，也不改变余额进展版本或重置 Supervisor 提醒。调用后用 wait_team 结束本轮。",
		parameters: { content: {
			...text,
			required: true,
			description: "写清要追加的要求，或 Castor 当前具体哪里偏离了目标以及应该修正到的方向。"
		} },
		output: {
			schema: accepted,
			render: (_args, value) => json(value)
		},
		async execute({ content }, exec) {
			await interactions.correctCastor(exec, { content });
			return { accepted: true };
		}
	}), defineTool({
		name: "reply_user",
		description: "回复用户并结束当前 turn。content 是用户会看到的正文。",
		parameters: { content: {
			...text,
			required: true
		} },
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ content }, exec) => interactions.polluxTool(exec, {
			kind: "reply_user",
			content
		}, content)
	}), defineTool({
		name: "waiting_user",
		description: "向用户提出需要回答的问题，登记等待真实用户输入，并结束当前 turn。",
		parameters: {
			question: {
				...text,
				required: true
			},
			display: text
		},
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ question, display }, exec) => interactions.polluxTool(exec, {
			kind: "waiting_user",
			question
		}, display ?? question)
	}), defineTool({
		name: "wait_team",
		description: "处理完当前消息并等待 Castor 后续回报时使用，调用后结束当前 turn。",
		parameters: { display: text },
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ display }, exec) => interactions.polluxTool(exec, { kind: "wait_team" }, display)
	}), defineTool({
		name: "start_work",
		description: "把一项工作交给 Castor 并结束当前 turn。任务清单必须恰有一个 active: true。",
		parameters: {
			content: {
				...text,
				required: true
			},
			display: text
		},
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ content, display }, exec) => interactions.polluxTool(exec, {
			kind: "start_work",
			content
		}, display)
	}), defineTool({
		name: "ask_castor",
		description: "向 Castor 提出需要它回答的问题并结束当前 turn。提问正文会记入当前已打开的 question；Castor 通过配对的 team_handoff(reply) 回答成功后关闭该 question 并清理其正文。",
		parameters: {
			content: {
				...text,
				required: true
			},
			display: text
		},
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ content, display }, exec) => interactions.polluxTool(exec, {
			kind: "ask_castor",
			content
		}, display)
	}), defineTool({
		name: "reply_castor",
		description: "回答 Castor 当前等待的问题并结束当前 turn。回答正文会记入当前已打开的 question，成功后关闭该 question 并清理其正文。",
		parameters: {
			content: {
				...text,
				required: true
			},
			display: text
		},
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ content, display }, exec) => interactions.polluxTool(exec, {
			kind: "reply_castor",
			content
		}, display)
	}), defineTool({
		name: "team_finish",
		description: "当前团队交互已经全部结清并正常完成时使用，调用后结束当前 turn。",
		parameters: { display: text },
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ display }, exec) => interactions.polluxTool(exec, { kind: "team_finish" }, display)
	}), defineTool({
		name: "team_stop",
		description: "停止当前团队任务并结束当前 turn。",
		parameters: {
			reason: {
				...text,
				required: true
			},
			display: text
		},
		output: {
			schema: terminalOutput,
			render: terminalRender
		},
		execute: ({ reason, display }, exec) => interactions.polluxTool(exec, {
			kind: "team_stop",
			reason
		}, display)
	}));
	if (role === "castor") tools.push(defineTool({
		name: "team_handoff",
		description: "向 Pollux 提问或回答它的问题。content 是跨 Agent 交付的唯一载体。ask 的提问正文会记入当前已打开的 question；reply 的回答正文会记入该 question，成功后关闭该 question 并清理其正文。",
		parameters: {
			kind: {
				...text,
				enum: castorHandoffKinds,
				required: true
			},
			content: {
				...text,
				required: true
			}
		},
		output: {
			schema: accepted,
			render: (_args, value) => json(value)
		},
		async execute(args, exec) {
			await interactions.handoff(exec, args);
			return { accepted: true };
		}
	}), defineTool({
		name: "notify_pollux",
		description: "向 Pollux 发送中间的阶段汇报，不结清当前 work，也不改变任务状态。",
		parameters: {
			goal: {
				...text,
				required: true,
				description: "自最近一次 notify_pollux 工具结果之后，这段时间原本要完成什么。"
			},
			status: {
				...text,
				required: true,
				description: "这段时间实际完成了什么、还剩什么，以及仍存在的限制。"
			}
		},
		output: {
			schema: notifyOutput,
			render: notifyRender
		},
		async execute(args, exec) {
			const interrupted = checkpoint.interruptedOf(exec.agent).map((call) => ({
				name: call.name,
				arguments: JSON.stringify(call.arguments) ?? String(call.arguments)
			}));
			await interactions.notifyPollux(exec, args);
			checkpoint.consume(exec.agent);
			return { interrupted };
		}
	}), defineTool({
		name: "report_pollux_result",
		description: "向 Pollux 提交最终结果并结清当前 work，清理对应的 work 正文和纠正记录。每次 work 调用一次。",
		parameters: { content: {
			...text,
			required: true
		} },
		output: {
			schema: accepted,
			render: (_args, value) => json(value)
		},
		async execute(args, exec) {
			await interactions.reportPolluxResult(exec, args);
			return { accepted: true };
		}
	}), defineTool({
		name: "report_pollux_failure",
		description: "向 Pollux 提交无法继续的最终结论并结清当前 work，清理对应的 work 正文和纠正记录。每次 work 调用一次。",
		parameters: { content: {
			...text,
			required: true
		} },
		output: {
			schema: accepted,
			render: (_args, value) => json(value)
		},
		async execute(args, exec) {
			await interactions.reportPolluxFailure(exec, args);
			return { accepted: true };
		}
	}), defineTool({
		name: "run_checks",
		description: "在只读沙箱中运行本次交付的构建、测试或验证命令。",
		parameters: { command: {
			...text,
			required: true
		} },
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					exitCode: { type: "integer" },
					stdout: text,
					stderr: text,
					truncated: { type: "boolean" }
				}
			},
			render: (_args, value) => json(value)
		},
		async execute({ command }, exec) {
			const shell = agent.ctx.get("shell");
			const workspaceRoot = agent.session.header.cwd;
			if (exec.agent !== agent || !shell?.sandboxMode || !workspaceRoot) throw new HarnessError("Checks require a sandboxed workspace shell", "GEMINI_CHECKS_UNAVAILABLE");
			if (!command.trim()) throw new HarnessError("Check command is empty", "GEMINI_BAD_CALL");
			const result = await (await shell.execute(shell.resolve({
				command,
				workdir: workspaceRoot,
				signal: exec.signal,
				sandboxPolicy: {
					mode: "read-only",
					workspaceRoot,
					sessionId: agent.id
				}
			}))).result();
			if (result.sandbox?.mode !== "read-only" || result.sandbox.enforcement !== "full" || result.sandbox.runnerFailed || result.sandbox.denied || result.timedOut || result.aborted || result.exitCode === null) throw new HarnessError(`Check did not complete under the read-only workspace policy: ${result.stderr.text}`, "GEMINI_CHECK_FAILED");
			return {
				exitCode: result.exitCode,
				stdout: result.stdout.text,
				stderr: result.stderr.text,
				truncated: result.stdout.truncated || result.stderr.truncated
			};
		}
	}));
	tools.push(defineTool({
		name: "team_status",
		description: "读取当前角色、团队状态及账本。返回 role、activeTask、waitingUser、total、entries 和 personalLedger。personalLedger 以当前角色为中心，说明团队账目中谁在等谁、余额方向、work/question 的开放原文、创建时间、纠正记录和对应结清工具；user 只显示余额、不保存正文且不计入团队净额。",
		parameters: {},
		output: {
			schema: {
				type: "object",
				additionalProperties: true,
				properties: {}
			},
			render: (_args, value) => json(value)
		},
		execute: (_args, exec) => interactions.status(exec)
	}));
	const disposers = tools.map((tool) => agent.ctx.tools.register(tool));
	return () => {
		for (const dispose of disposers.reverse()) dispose();
	};
}
// src/recall-log.ts
const LOG_FILE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})\.jsonl$/u;
function pad2(value) {
	return String(value).padStart(2, "0");
}
function dayKeyOf(year, month, day) {
	return `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;
}
/** Local calendar day used for file names, e.g. 2026-12-23. */
function recallLogDateKey(date) {
	return dayKeyOf(date.getFullYear(), date.getMonth() + 1, date.getDate());
}
/** File path for one local calendar day inside the recall log directory. */
function recallLogFilePath(directory, date) {
	return join(directory, `${recallLogDateKey(date)}.jsonl`);
}
/** Same DSH_HOME convention as the Pollux memory database. */
function defaultRecallLogDirectory() {
	const root = process.env.DSH_HOME ?? join(homedir(), ".dsh");
	return join(root, "storages", "gemini_team", "recall_logs");
}
function localDayOffset(date, offsetDays) {
	return recallLogDateKey(new Date(date.getFullYear(), date.getMonth(), date.getDate() + offsetDays, 12));
}
/** Strictly validate YYYY-MM-DD.jsonl as a real calendar day; anything else is not ours to touch. */
function validLogDay(name) {
	const match = LOG_FILE_PATTERN.exec(name);
	if (match === null) return null;
	const year = Number(match[1]);
	const month = Number(match[2]);
	const day = Number(match[3]);
	const probe = /* @__PURE__ */ new Date(0);
	probe.setUTCHours(12, 0, 0, 0);
	probe.setUTCFullYear(year, month - 1, day);
	if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
	return `${match[1]}-${match[2]}-${match[3]}`;
}
function ensureLogDirectory(directory) {
	mkdirSync(directory, {
		recursive: true,
		mode: 448
	});
	const stats = lstatSync(directory);
	if (stats.isSymbolicLink() || !stats.isDirectory()) throw new Error("recall log directory is not a regular directory");
	if (process.platform !== "win32") chmodSync(directory, 448);
}
function appendLine(path, line) {
	let existing = null;
	try {
		existing = lstatSync(path);
	} catch (error) {
		if (error.code !== "ENOENT") throw error;
	}
	if (existing !== null && (existing.isSymbolicLink() || !existing.isFile())) throw new Error("recall log target is not a regular file");
	const flags = constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | (constants.O_NOFOLLOW ?? 0);
	const fd = openSync(path, flags, 384);
	try {
		if (process.platform !== "win32") fchmodSync(fd, 384);
		const buffer = Buffer.from(line, "utf8");
		let offset = 0;
		while (offset < buffer.length) {
			const written = writeSync(fd, buffer, offset, buffer.length - offset, null);
			if (written <= 0) throw new Error("recall log write made no progress");
			offset += written;
		}
	} finally {
		closeSync(fd);
	}
}
function pruneExpired(directory, date) {
	const cutoff = localDayOffset(date, -29);
	let names;
	try {
		names = readdirSync(directory);
	} catch {
		return;
	}
	for (const name of names) {
		const day = validLogDay(name);
		if (day === null || day >= cutoff) continue;
		const path = join(directory, name);
		try {
			const stats = lstatSync(path);
			if (stats.isSymbolicLink() || !stats.isFile()) continue;
			unlinkSync(path);
		} catch {}
	}
}
function serializeRecord(record, timestamp) {
	const extraction = {
		role: "castor",
		...record.extraction.provider === void 0 ? {} : { provider: record.extraction.provider },
		...record.extraction.model === void 0 ? {} : { model: record.extraction.model },
		calls: record.extraction.calls
	};
	const base = {
		timestamp,
		sessionId: record.sessionId,
		callId: record.callId,
		...record.rootCallId === void 0 || record.rootCallId === "" ? {} : { rootCallId: record.rootCallId },
		question: record.question,
		memories: record.memories.map(({ ref, content }) => ({
			ref,
			content
		})),
		durationMs: record.durationMs,
		success: record.success
	};
	const line = record.success ? {
		...base,
		result: {
			tokenCount: record.result.tokenCount,
			truncated: record.result.truncated,
			stopReason: record.result.stopReason,
			irrelevantRefs: [...record.result.irrelevantRefs],
			unprocessedRefs: [...record.result.unprocessedRefs]
		},
		extraction
	} : {
		...base,
		failure: {
			stage: record.failure.stage,
			code: record.failure.code
		},
		extraction
	};
	return `${JSON.stringify(line)}\n`;
}
/**
* Append one recall call record as a single JSON line, then prune expired day files.
* This is best-effort local logging: every filesystem failure is swallowed so the
* caller's recall result or original exception is never affected.
*/
function appendRecallLog(record, options = {}) {
	const directory = options.directory ?? defaultRecallLogDirectory();
	let at;
	let line;
	try {
		at = options.now?.() ?? /* @__PURE__ */ new Date();
		line = serializeRecord(record, at.toISOString());
	} catch {
		return;
	}
	try {
		ensureLogDirectory(directory);
	} catch {
		return;
	}
	try {
		pruneExpired(directory, at);
	} catch {}
	try {
		appendLine(recallLogFilePath(directory, at), line);
	} catch {}
}
// src/memory-recall.ts
const MEMORY_RECALL_MAX_TOKENS = 12288;
function beginStage(diagnostics, stage) {
	if (diagnostics === void 0) return;
	diagnostics.stage = stage;
	diagnostics.code = void 0;
}
function markFailure(diagnostics, stage, code) {
	if (diagnostics === void 0) return;
	diagnostics.stage = stage;
	diagnostics.code = code;
}
function estimateTokens(text) {
	return Math.ceil(text.length / 2);
}
function assertFinish(assembler, diagnostics) {
	const finish = assembler.finish;
	if (finish.kind === "error" || finish.kind === "aborted") {
		markFailure(diagnostics, "extract", "extraction_failed");
		throw LlmError.fromFailure(finish.failure);
	}
	if (finish.kind === "max-tokens") {
		markFailure(diagnostics, "extract", "extraction_max_tokens");
		throw new Error("memory extraction output reached max tokens");
	}
}
async function callExtraction(llm, agent, prompt, signal, diagnostics) {
	const options = {
		provider: llm.provider,
		model: llm.model,
		messages: [createUserMessage({
			content: [{
				type: "text",
				text: prompt
			}],
			source: { kind: "user" }
		})],
		maxTokens: MEMORY_RECALL_MAX_TOKENS,
		reasoningEffort: ReasoningEffortId("off"),
		...agent === void 0 ? {} : { sessionId: agent.session.id },
		purpose: "compaction",
		signal
	};
	const assembler = new BlockAssembler();
	for await (const chunk of llm.stream(options)) {
		signal.throwIfAborted();
		assembler.push(chunk);
	}
	signal.throwIfAborted();
	assertFinish(assembler, diagnostics);
	const raw = assembler.blocks().filter((block) => block.type === "text").map((block) => block.text).join("");
	if (raw.trim() === "") {
		markFailure(diagnostics, "extract", "extraction_empty_output");
		throw new Error("memory extraction model returned no text");
	}
	return raw;
}
function groupedSlices(refs) {
	const grouped = /* @__PURE__ */ new Map();
	for (const ref of refs) {
		const group = grouped.get(ref.sliceNumber) ?? [];
		group.push(ref);
		grouped.set(ref.sliceNumber, group);
	}
	return [...grouped.entries()].sort(([left], [right]) => left - right).map(([, group]) => group);
}
function formatSegments(segments) {
	return segments.map((segment) => {
		return [
			`[原文]`,
			segment.fromSeq === segment.throughSeq ? `seq ${segment.fromSeq}` : `seq ${segment.fromSeq}–${segment.throughSeq}`,
			segment.text,
			...segment.refs.map((ref) => `[对应记忆] ${ref}`)
		].join("\n");
	}).join("\n\n");
}
function sourceMetadata(source) {
	const metadata = { ...source };
	delete metadata.replayState;
	delete metadata.notifications;
	return metadata;
}
function sourceRecord(event) {
	if (event.type === "tool/call") return {
		seq: Number(event.seq),
		type: event.type,
		callId: event.data.callId,
		name: event.data.name,
		arguments: event.data.arguments
	};
	if (event.type !== "user/message" && event.type !== "assistant/message" && event.type !== "tool/result") return null;
	const message = deriveEventMessage(event);
	if (message === null) return null;
	const content = message.content.filter((block) => block.type !== "reasoning" && block.type !== "tool-call");
	if (content.length === 0) return null;
	return {
		seq: Number(event.seq),
		type: event.type,
		role: message.role,
		source: sourceMetadata(message.source),
		content,
		...message.role === "tool" ? {
			toolCallId: message.toolCallId,
			isError: message.isError
		} : {}
	};
}
function sliceSourceText(events, startSeq, endSeq) {
	const records = [];
	for (const event of events) {
		if (Number(event.seq) < startSeq || Number(event.seq) > endSeq) continue;
		const record = sourceRecord(event);
		if (record !== null) records.push(JSON.stringify(record));
	}
	return records.join("\n");
}
function materialExcerpt(sourceMaterial, fromSeq, throughSeq) {
	const records = sourceMaterial.split("\n").filter((line) => line.trim() !== "").filter((line) => {
		const record = JSON.parse(line);
		if (record === null || typeof record !== "object" || Array.isArray(record) || typeof record.seq !== "number") throw new Error("memory recall source record is malformed");
		const seq = record.seq;
		return seq >= fromSeq && seq <= throughSeq;
	});
	if (records.length === 0) throw new Error(`memory recall range seq ${fromSeq}–${throughSeq} contains no source records`);
	return records.join("\n");
}
var MemoryRecall = class {
	ctx;
	databasePath;
	stores = /* @__PURE__ */ new Map();
	constructor(ctx, databasePath = defaultDatabasePath) {
		this.ctx = ctx;
		this.databasePath = databasePath;
	}
	async recall(session, input, llm, signal, diagnostics) {
		beginStage(diagnostics, "validate");
		if (input.question.trim() === "") {
			markFailure(diagnostics, "validate", "invalid_input");
			throw new Error("memory recall question is empty");
		}
		const memoryByRef = /* @__PURE__ */ new Map();
		for (const item of input.memories) {
			const ref = item.ref.trim();
			const content = item.content.trim();
			if (ref === "") {
				markFailure(diagnostics, "validate", "invalid_input");
				throw new Error("memory recall ref is empty");
			}
			if (content === "") {
				markFailure(diagnostics, "validate", "invalid_input");
				throw new Error(`memory recall content for ${ref} is empty`);
			}
			const previous = memoryByRef.get(ref);
			if (previous !== void 0 && previous.content !== content) {
				markFailure(diagnostics, "validate", "invalid_input");
				throw new Error(`memory recall content for ${ref} is duplicated with different text`);
			}
			memoryByRef.set(ref, {
				ref,
				content
			});
		}
		const uniqueRefs = [...memoryByRef.keys()];
		if (uniqueRefs.length === 0) {
			markFailure(diagnostics, "validate", "invalid_input");
			throw new Error("memory recall is empty");
		}
		beginStage(diagnostics, "read");
		let store;
		try {
			store = this.store(session.sessionId);
		} catch (error) {
			markFailure(diagnostics, "read", "memory_reference_unavailable");
			throw error;
		}
		let resolved;
		try {
			resolved = store.resolveMemoryRefs(uniqueRefs);
		} catch (error) {
			markFailure(diagnostics, "read", "memory_reference_unavailable");
			throw error;
		}
		beginStage(diagnostics, "validate");
		for (const item of resolved) {
			const suppliedText = memoryByRef.get(item.ref)?.content.trim();
			const expected = item.memory.statement.trim();
			if ((suppliedText?.startsWith(`${item.ref} `) ? suppliedText.slice(item.ref.length + 1).trim() : suppliedText) === expected) continue;
			markFailure(diagnostics, "validate", "memory_content_mismatch");
			throw new Error(`召回工具实现有问题：记忆编号 ${item.ref} 对应的数据库记忆内容与传入内容不一致。请通知用户修改工具；继续重试会持续失败。\n数据库中的记忆正文：${expected}`);
		}
		const requestedRefs = resolved.map((ref) => ref.ref);
		const groups = groupedSlices(resolved);
		const segments = [];
		const irrelevantRefs = /* @__PURE__ */ new Set();
		const processedSlices = [];
		for (const group of groups) {
			signal.throwIfAborted();
			const sliceNumber = group[0].sliceNumber;
			beginStage(diagnostics, "read");
			let range;
			try {
				range = store.compactionSegmentForSlice(sliceNumber);
			} catch (error) {
				markFailure(diagnostics, "read", "memory_slice_unavailable");
				throw error;
			}
			let sourceText;
			try {
				sourceText = await this.sliceSource(session.sessionId, range.startSeq, range.endSeq, signal);
			} catch (error) {
				markFailure(diagnostics, "read", "source_unavailable");
				throw error;
			}
			const prompt = memoryExtractionPrompt({
				question: input.question,
				sliceNumber,
				selectedRefs: group.map((ref) => ref.ref),
				memoryText: group.map((ref) => `- ${ref.ref} ${memoryByRef.get(ref.ref).content}`).join("\n"),
				sourceText
			});
			beginStage(diagnostics, "extract");
			let raw;
			try {
				raw = await callExtraction(llm, session.agent, prompt, signal, diagnostics);
			} catch (error) {
				if (diagnostics !== void 0 && (diagnostics.stage !== "extract" || diagnostics.code === void 0)) markFailure(diagnostics, "extract", "extraction_failed");
				throw error;
			}
			beginStage(diagnostics, "parse");
			let parsed;
			try {
				parsed = parseMemoryExtraction(raw, sliceNumber, group.map((ref) => ref.ref));
			} catch (error) {
				markFailure(diagnostics, "parse", error instanceof Error && error.message.startsWith("memory extraction did not handle refs:") ? "unhandled_references" : "invalid_extraction_output");
				throw error;
			}
			for (const ref of parsed.irrelevantRefs) irrelevantRefs.add(ref);
			for (const candidate of parsed.segments) {
				beginStage(diagnostics, "read");
				let excerpt;
				try {
					excerpt = materialExcerpt(sourceText, candidate.fromSeq, candidate.throughSeq);
				} catch (error) {
					markFailure(diagnostics, "read", "source_unavailable");
					throw error;
				}
				const segment = {
					...candidate,
					sliceNumber,
					text: excerpt
				};
				if (estimateTokens(formatSegments([...segments, segment])) > 12288) {
					const clipped = {
						...segment,
						text: segment.text.slice(0, MEMORY_RECALL_MAX_TOKENS * 2)
					};
					const included = [...segments, clipped];
					const finalText = formatSegments(included);
					const handledRefs = /* @__PURE__ */ new Set([...included.flatMap((item) => item.refs), ...irrelevantRefs]);
					return {
						text: finalText,
						tokenCount: estimateTokens(finalText),
						truncated: true,
						stopReason: "limit",
						irrelevantRefs: [...irrelevantRefs],
						unprocessedRefs: requestedRefs.filter((ref) => !handledRefs.has(ref)),
						omittedAfter: {
							ref: segment.refs.at(-1) ?? `S${sliceNumber}M1`,
							sliceNumber
						},
						slices: processedSlices
					};
				}
				segments.push(segment);
			}
			processedSlices.push({
				sliceNumber,
				refs: group.map((ref) => ref.ref)
			});
		}
		const text = formatSegments(segments);
		return {
			text,
			tokenCount: estimateTokens(text),
			truncated: false,
			stopReason: "complete",
			irrelevantRefs: [...irrelevantRefs],
			unprocessedRefs: [],
			slices: processedSlices
		};
	}
	store(sessionId) {
		const existing = this.stores.get(sessionId);
		if (existing !== void 0) return existing;
		const store = new PolluxMemoryStore(sessionId, this.databasePath(sessionId));
		this.stores.set(sessionId, store);
		return store;
	}
	async sliceSource(sessionId, startSeq, endSeq, signal) {
		using observation = await this.ctx.sessionQuery.observeSession(SessionId(sessionId), { signal });
		return sliceSourceText(observation.events, startSeq, endSeq);
	}
};
function commanderLlmTarget(agent) {
	const selected = agent.model.current();
	const provider = selected?.provider ?? agent.session.requestHeader()?.config.provider ?? agent.options.provider;
	const model = selected?.model ?? agent.session.requestHeader()?.config.model ?? agent.options.model;
	if (!provider || !model) throw new Error(`Session ${agent.id}: commander has no model route`);
	return {
		provider,
		model
	};
}
async function castorLlmTarget(ctx, castorId) {
	const live = ctx.agents.get(castorId);
	if (live !== void 0) return commanderLlmTarget(live);
	using observation = await ctx.sessionQuery.observeSession(castorId, { projectionMode: "all" });
	const projected = projectedModelSelection(observation.projections?.values);
	if (projected === void 0) throw new Error(`Session ${castorId}: Castor has no persisted model selection`);
	return {
		provider: projected.provider,
		model: projected.model
	};
}
function recallToolDefinition() {
	return {
		name: "recall_memory",
		description: [
			"主动回忆过去的交流中与当前问题相关的历史原文。",
			"当你在理解用户意图、思考问题、做出判断或安排工作时联想到相关记忆，且需要确认当时的具体内容、决策依据或执行细节，就根据自己想回忆的问题，从 <pollux-memory> 中选择一条或多条相关记忆调用本工具；不要没有明确目的地大量召回。",
			"memories 的每一项对应 <pollux-memory> 中的一条记忆：例如记忆行是 `- S1M2 用户与 Pollux 讨论并确定了记忆压缩方案。`，ref 填 `S1M2`，content 填去掉列表符号和编号后的完整正文 `用户与 Pollux 讨论并确定了记忆压缩方案。`，原样复制，不要改写、概括或省略。",
			"程序按记忆所属的片提取与问题直接相关的历史原文，而不是重写摘要；单次最多返回约 12K tokens。",
			"返回字段：text 是相关的结构化历史原文（含事件序号 seq、事件类型 type 等及对应的记忆编号）；irrelevantRefs 是在对应历史记录中未找到与本次问题直接相关依据的记忆编号；unprocessedRefs 是本次尚未处理的记忆编号；truncated 表示结果是否因达到上限被截断；stopReason 为 complete 表示所选记忆都已处理完成，为 limit 表示达到上限；tokenCount 是 text 的估算 token 数。",
			"如果 truncated 为 true 且还需要更多内容，可以只针对 unprocessedRefs 中的编号继续召回，或者缩小问题范围后再次召回。没有找到相关原文不代表事情一定没发生。"
		].join(""),
		parameters: {
			question: {
				type: "string",
				description: "你希望通过本次回忆搞清楚的具体问题，根据当前工作的需要自行组织，明确希望找回哪些内容，不必照搬用户原话；若要具体方法、规则、步骤、结构、数据或原文，请指明要这些细节，而不仅是讨论和结论。",
				required: true
			},
			memories: {
				type: "array",
				description: "从 <pollux-memory> 选取与本次目的相关的记忆，可一次多条。",
				required: true,
				items: {
					type: "object",
					additionalProperties: false,
					properties: {
						ref: {
							type: "string",
							description: "实际存在的记忆编号，如 S1M2。",
							required: true
						},
						content: {
							type: "string",
							description: "该编号对应的完整记忆正文，原样复制，不包含列表符号和编号前缀，不要改写、概括或省略。",
							required: true
						}
					}
				}
			}
		}
	};
}
function installPolluxRecallTool(ctx, agent, store, databasePath, logOptions) {
	const recall = new MemoryRecall(ctx, databasePath);
	return agent.ctx.tools.register(defineTool({
		...recallToolDefinition(),
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					text: {
						type: "string",
						required: true
					},
					tokenCount: {
						type: "integer",
						required: true
					},
					truncated: {
						type: "boolean",
						required: true
					},
					stopReason: {
						type: "string",
						required: true
					},
					irrelevantRefs: {
						type: "array",
						required: true,
						items: { type: "string" }
					},
					unprocessedRefs: {
						type: "array",
						required: true,
						items: { type: "string" }
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: JSON.stringify(value)
			}]
		},
		async execute({ question, memories }, exec) {
			const startedAt = performance.now();
			const diagnostics = { stage: "state" };
			let target;
			let extractionCalls = 0;
			const logQuestion = question;
			const logMemories = memories.map(({ ref, content }) => ({
				ref,
				content
			}));
			const writeLog = (outcome) => {
				try {
					const extraction = {
						role: "castor",
						...target === void 0 ? {} : {
							provider: target.provider,
							model: target.model
						},
						calls: extractionCalls
					};
					const base = {
						sessionId: String(agent.id),
						callId: String(exec.callId),
						...exec.rootCallId === void 0 ? {} : { rootCallId: String(exec.rootCallId) },
						question: logQuestion,
						memories: logMemories,
						durationMs: Math.max(0, Math.round(performance.now() - startedAt)),
						extraction
					};
					appendRecallLog(outcome.success ? {
						...base,
						success: true,
						result: outcome.result
					} : {
						...base,
						success: false,
						failure: outcome.failure
					}, logOptions);
				} catch {}
			};
			try {
				if (exec.agent !== agent) {
					markFailure(diagnostics, "state", "agent_mismatch");
					throw new Error(`Session ${agent.id}: recall_memory must be called by its Pollux Agent`);
				}
				const state = store.read(agent.session);
				if (state?.role !== "pollux" || state.castor?.childId === void 0) {
					markFailure(diagnostics, "state", "state_unavailable");
					throw new Error(`Session ${agent.id}: Pollux has no bound Castor for memory recall`);
				}
				const castorId = SessionId(state.castor.childId);
				beginStage(diagnostics, "model");
				let resolvedTarget;
				try {
					resolvedTarget = await castorLlmTarget(ctx, castorId);
					target = resolvedTarget;
				} catch (error) {
					markFailure(diagnostics, "model", "model_unavailable");
					throw error;
				}
				const llm = {
					...resolvedTarget,
					stream: (options) => {
						extractionCalls += 1;
						return ctx.llm.stream(options);
					}
				};
				const result = await recall.recall({
					sessionId: agent.id,
					agent
				}, {
					question,
					memories
				}, llm, exec.signal, diagnostics);
				const value = {
					text: result.text,
					tokenCount: result.tokenCount,
					truncated: result.truncated,
					stopReason: result.stopReason,
					irrelevantRefs: [...result.irrelevantRefs],
					unprocessedRefs: [...result.unprocessedRefs]
				};
				writeLog({
					success: true,
					result: {
						tokenCount: result.tokenCount,
						truncated: result.truncated,
						stopReason: result.stopReason,
						irrelevantRefs: [...result.irrelevantRefs],
						unprocessedRefs: [...result.unprocessedRefs]
					}
				});
				return value;
			} catch (error) {
				writeLog({
					success: false,
					failure: exec.signal.aborted || error instanceof Error && error.name === "AbortError" ? {
						stage: "cancel",
						code: "cancelled"
					} : {
						stage: diagnostics.stage,
						code: diagnostics.code ?? "unknown"
					}
				});
				throw error;
			}
		}
	}));
}
// src/pollux-tools.ts
/**
* The complete, fixed set of Gemini tools Pollux may see or call.
*
* This list is intentionally static: never derive it from the current visible
* tools, because MCP/other session-wide registrations must stay hidden from
* Pollux even when they arrive late.
*/
const POLLUX_ALLOWED_TOOL_NAMES = [
	"read_task_list",
	"update_task_list",
	"correct_castor",
	"reply_user",
	"waiting_user",
	"wait_team",
	"start_work",
	"ask_castor",
	"reply_castor",
	"team_finish",
	"team_stop",
	"team_status",
	"recall_memory"
];
const POLLUX_ALLOWED = new Set(POLLUX_ALLOWED_TOOL_NAMES);
/**
* Agent-scope root with a fixed Pollux allowlist.
*
* get() and getAll() filter the same live NativeToolRegistry registration
* view, so prompt declarations, ToolStep capture, and execution validation
* agree. `disable()` leaves the root mounted as a pass-through for an Agent
* whose role changes away from Pollux; `enable()` restores the allowlist.
* `dispose()` unloads this scope's root.
*/
var PolluxToolFilter = class {
	agent;
	native = new NativeToolRegistry("pollux-allowlist-tool-root");
	active = true;
	disposed = false;
	disposeRoot;
	constructor(agent) {
		this.agent = agent;
		const root = {
			register: (tool) => this.native.register(tool),
			include: (registry) => this.native.include(registry),
			get: (name, scope) => !this.active || POLLUX_ALLOWED.has(name) ? this.native.get(name, scope) : void 0,
			getAll: (scope) => {
				const tools = this.native.getAll(scope);
				return this.active ? tools.filter((tool) => POLLUX_ALLOWED.has(tool.name)) : tools;
			}
		};
		try {
			this.disposeRoot = agent.ctx.tools.setRoot(root);
		} catch (error) {
			throw new Error(`Session ${agent.id}: failed to install Pollux's fixed tool whitelist root: ${error instanceof Error ? error.message : String(error)}`, { cause: error });
		}
	}
	/** Whether this root currently enforces the Pollux allowlist. */
	get enabled() {
		return this.active && !this.disposed;
	}
	/** Enable the fixed Pollux allowlist. */
	enable() {
		if (this.disposed) throw new Error(`Session ${this.agent.id}: cannot enable a disposed Pollux tool whitelist root`);
		this.active = true;
	}
	/** Turn off filtering while keeping this scope's root available for role changes away from Pollux. */
	disable() {
		if (this.disposed) return;
		this.active = false;
	}
	/** Unload this scope's root. Repeated calls are safe. */
	dispose() {
		if (this.disposed) return;
		this.disposed = true;
		this.active = false;
		this.disposeRoot();
	}
};
/** Install the fixed Pollux root in the Agent's own scope. */
function installPolluxToolFilter(agent) {
	return new PolluxToolFilter(agent);
}
/**
* Verify that the Agent's root currently reports exactly the fixed Pollux
* whitelist. Missing or extra tools mean installation or isolation failed.
*/
function assertPolluxToolFilter(agent) {
	const visible = agent.ctx.tools.getAll(agent).map((tool) => tool.name);
	const visibleSet = new Set(visible);
	const allowedSet = new Set(POLLUX_ALLOWED_TOOL_NAMES);
	const missing = POLLUX_ALLOWED_TOOL_NAMES.filter((name) => !visibleSet.has(name));
	const unexpected = [...new Set(visible)].filter((name) => !allowedSet.has(name));
	const wrongOrder = missing.length === 0 && unexpected.length === 0 && (visible.length !== POLLUX_ALLOWED_TOOL_NAMES.length || visible.some((name, index) => name !== POLLUX_ALLOWED_TOOL_NAMES[index]));
	if (missing.length > 0 || unexpected.length > 0 || visible.length !== visibleSet.size || wrongOrder) {
		const details = [
			...missing.length > 0 ? [`missing ${missing.join(", ")}`] : [],
			...unexpected.length > 0 ? [`unexpected ${unexpected.join(", ")}`] : [],
			...visible.length !== visibleSet.size ? ["duplicate tool names"] : [],
			...wrongOrder ? [`unexpected order ${visible.join(", ")}`] : []
		].join("; ");
		throw new Error(`Session ${agent.id}: Pollux tool whitelist is invalid: ${details}`);
	}
}
// src/supervisor.ts
const wakeRoles = ["pollux", "castor"];
const wakeChannels = ["work", "question"];
const noticeOrigin = "这是插件注入的提醒，不是用户的输入。";
const maxConsecutiveReminders = 3;
var Supervisor = class {
	ctx;
	store;
	ledger;
	teams;
	queued = false;
	running = false;
	disposed = false;
	timer;
	abort = new AbortController();
	resumed = /* @__PURE__ */ new Map();
	resuming = /* @__PURE__ */ new Map();
	reminders = /* @__PURE__ */ new Map();
	constructor(ctx, store, ledger, teams) {
		this.ctx = ctx;
		this.store = store;
		this.ledger = ledger;
		this.teams = teams;
	}
	start(intervalMs = 1e3) {
		if (this.timer) return;
		this.timer = setInterval(() => this.request(), intervalMs);
		this.timer.unref();
	}
	async stop() {
		if (this.disposed) return;
		this.disposed = true;
		this.queued = false;
		this.abort.abort();
		if (this.timer) clearInterval(this.timer);
		this.timer = void 0;
		const handles = [...this.resumed.values()];
		this.resumed.clear();
		const failures = (await Promise.allSettled(handles.map((handle) => handle.dispose()))).flatMap((result) => result.status === "rejected" ? [result.reason] : []);
		if (failures.length > 0) throw new AggregateError(failures, "gemini-team supervisor failed to dispose resumed roots");
	}
	async stopSession(sessionId) {
		const state = this.store.read(sessionId);
		const rootId = state ? SessionId(state.rootSessionId) : sessionId;
		await this.markStopped(rootId);
		await this.stopTeam(rootId, true);
	}
	async forceReset(sessionId) {
		const state = this.store.read(sessionId);
		if (!state) throw new Error(`Session ${sessionId}: gemini-team state is unavailable`);
		const rootId = SessionId(state.rootSessionId);
		if (this.store.read(rootId)?.role !== "pollux") throw new Error(`Session ${rootId}: team root is not Pollux`);
		await this.markStopped(rootId);
		await this.stopAllLoops(rootId);
		await this.ledger.reset(rootId);
		await this.store.withTeamLock(rootId, (tx) => tx.update(rootId, (current) => {
			if (current?.role !== "pollux") throw new Error(`Team ${rootId}: missing Pollux state`);
			return {
				...current,
				revision: current.revision + 1,
				activeTask: false,
				waitingUser: false
			};
		}));
		this.reminders.delete(rootId);
	}
	async stopTeam(rootId, disposeRoot = false) {
		const state = this.store.read(rootId);
		const agents = [];
		const root = this.ctx.agents.get(rootId);
		if (disposeRoot && root) agents.push(root);
		if (state?.role === "pollux" && state.castor !== void 0) {
			const castor = this.ctx.agents.get(SessionId(state.castor.childId));
			if (castor) agents.push(castor);
		}
		for (const agent of agents) if (agent.status === "running") agent.cancel({ kind: "parent" });
		const failures = (await Promise.allSettled(agents.map((agent) => agent.whenIdle()))).flatMap((result) => result.status === "rejected" ? [result.reason] : []);
		if (failures.length > 0) throw new AggregateError(failures, `Team ${rootId}: failed to stop agents`);
		if (!disposeRoot) return;
		const handle = this.resumed.get(rootId);
		if (!handle) return;
		this.resumed.delete(rootId);
		await handle.dispose();
	}
	request() {
		if (this.disposed) return;
		this.queued = true;
		if (this.running) return;
		queueMicrotask(() => {
			this.drain();
		});
	}
	async drain() {
		if (this.running || this.disposed) return;
		this.running = true;
		try {
			while (this.queued && !this.disposed) {
				this.queued = false;
				try {
					await this.patrol();
				} catch (error) {
					this.ctx.logger.error(`gemini-team supervisor patrol failed: ${String(error)}`);
				}
			}
		} finally {
			this.running = false;
		}
	}
	async patrol() {
		const archived = new Set(this.ctx.workspaceRegistry.archivedSessionIds);
		for (const [id, state] of this.store.entries()) {
			if (this.disposed) return;
			if (archived.has(id)) continue;
			if (state.role !== "pollux" || state.activeTask !== true || state.castor?.messageId === void 0) continue;
			try {
				const rootId = SessionId(id);
				this.observeLedger(rootId);
				this.ledger.assertValid(rootId);
				await this.inspectTeam(rootId, state);
			} catch (error) {
				if (error instanceof LedgerError) {
					this.ctx.logger.error(`gemini-team supervisor stopped for invalid ledger ${id}: ${error.message}`);
					await this.stopCorruptTeam(SessionId(id), error);
					continue;
				}
				this.ctx.logger.error(`gemini-team supervisor inspection failed for ${id}: ${String(error)}`);
			}
		}
	}
	async inspectTeam(rootId, state) {
		this.ledger.assertValid(rootId);
		if (state.activeTask !== true || !this.hasTeamCredits(rootId)) return;
		const root = await this.ensureRoot(rootId);
		await this.teams.ensureTeam(root, this.abort.signal);
		for (const role of wakeRoles) {
			const sessionId = role === "pollux" ? rootId : state.castor === void 0 ? void 0 : SessionId(state.castor.childId);
			if (sessionId === void 0) continue;
			const agent = this.ctx.agents.get(sessionId);
			if (agent?.status === "running") continue;
			if (this.credits(rootId, role).length === 0) continue;
			await this.wake(agent, root, rootId, role);
		}
	}
	async ensureRoot(rootId) {
		const live = this.ctx.agents.get(rootId);
		if (live) return live;
		if (this.ctx.workspaceRegistry.archivedSessionIds.includes(rootId)) throw new Error(`Team ${rootId}: supervisor cannot resume an archived root`);
		const running = this.resuming.get(rootId);
		if (running) return running;
		const resume = this.ctx.agents.resume({
			resumeSessionId: rootId,
			signal: this.abort.signal
		}).then(async (handle) => {
			if (this.disposed || this.ctx.workspaceRegistry.archivedSessionIds.includes(rootId)) {
				await handle.dispose();
				throw new Error(`Team ${rootId}: supervisor stopped while resuming the root`);
			}
			this.resumed.set(rootId, handle);
			return handle.agent;
		}).catch((error) => {
			const current = this.ctx.agents.get(rootId);
			if (current) return current;
			throw error;
		}).finally(() => {
			this.resuming.delete(rootId);
		});
		this.resuming.set(rootId, resume);
		return resume;
	}
	async wake(agent, root, rootId, role) {
		const state = this.store.read(rootId);
		if (state?.role !== "pollux" || state.activeTask !== true || state.castor?.messageId === void 0) return;
		if (this.ctx.workspaceRegistry.archivedSessionIds.includes(rootId)) return;
		this.ledger.assertValid(rootId);
		const revision = this.ledger.read(rootId)?.balanceRevision ?? 0;
		const current = this.credits(rootId, role);
		if (current.length === 0) return;
		const reminder = this.reminders.get(rootId);
		if (reminder?.revision === revision && reminder.exhausted.has(role)) {
			if (role === "castor" && agent?.status === "running") return;
			await this.stopReminderExhaustedTeam(rootId, role);
			return;
		}
		const text = this.notice(rootId, role, current, (this.reminders.get(rootId)?.counts.get(role) ?? 0) + 1);
		if (role === "pollux") {
			if (!polluxWakeAllowed(state)) return;
			if (root.status !== "idle") return;
			if (root.inbox.nextTurn.length > 0 || root.inbox.nextStep.length > 0) return;
			root.steer(createUserMessage({
				content: [{
					type: "text",
					text
				}],
				source: {
					kind: "gemini-team-supervisor",
					form: "notice",
					summary: "Open team interaction notice",
					rootSessionId: rootId
				}
			}));
			this.recordReminder(rootId, role, revision);
			this.ctx.logger.info(`gemini-team supervisor woke Pollux ${root.id} for team ${rootId}`);
			return;
		}
		if (state.castor === void 0) return;
		const sessionId = SessionId(state.castor.childId);
		if (agent?.status === "running") return;
		let messageId;
		try {
			messageId = await this.ctx.subagents.sendMessage(root, sessionId, [{
				type: "text",
				text
			}], { signal: this.abort.signal });
		} catch (error) {
			if (this.abort.signal.aborted || this.disposed) throw error;
			await this.stopRuntimeFailedTeam(rootId, role, sessionId, error);
			return;
		}
		this.recordReminder(rootId, role, revision);
		this.ctx.logger.info(`gemini-team supervisor restored and woke Castor ${sessionId} for team ${rootId}: ${messageId}`);
	}
	async stopCorruptTeam(rootId, error) {
		this.ctx.logger.error(`gemini-team corrupt ledger for ${rootId}: ${JSON.stringify(this.ledger.read(rootId))}`);
		await this.terminateTeam(rootId, [
			"Supervisor 提醒",
			"",
			noticeOrigin,
			"",
			"团队账本完整性校验失败，本次团队工作已经终止。",
			`原因：${error.message}`,
			"账本已经恢复为空白状态，旧任务不会重放。",
			"",
			"请向用户说明已经确认的进度、无法确认的部分，以及本次工作已经停止。"
		].join("\n"), "Team ledger integrity failure");
	}
	async stopRuntimeFailedTeam(rootId, role, sessionId, error) {
		const detail = error instanceof Error ? error.message : String(error);
		this.ctx.logger.error(`gemini-team runtime recovery failed for ${role} ${sessionId} in ${rootId}: ${detail}`);
		await this.terminateTeam(rootId, [
			noticeOrigin,
			`${role} 的运行时无法恢复，本次团队工作已经停止。`,
			`原因：${detail}`,
			"团队交互已经结清，本次不会自动重试。",
			"",
			"请向用户说明当前进度并询问下一步。"
		].join("\n"), "Team runtime recovery failure");
	}
	async stopReminderExhaustedTeam(rootId, role) {
		this.ctx.logger.error(`gemini-team reminder limit reached for ${role} in ${rootId}`);
		await this.terminateTeam(rootId, [
			noticeOrigin,
			`${role} 的连续提醒已经达到 ${maxConsecutiveReminders} 次，团队账本余额仍没有变化，本次工作已经停止。`,
			"团队交互已经结清，本次不会自动重试。",
			"",
			"请向用户说明当前进度并询问下一步。"
		].join("\n"), "Team supervisor reminder limit reached");
	}
	async terminateTeam(rootId, text, summary) {
		await this.markStopped(rootId);
		await this.stopAllLoops(rootId);
		try {
			await this.ledger.settleTeam(rootId);
		} finally {
			this.reminders.delete(rootId);
		}
		await this.notifyPollux(rootId, text, summary);
	}
	async notifyPollux(rootId, text, summary) {
		let root = this.ctx.agents.get(rootId);
		if (!root) try {
			root = await this.ensureRoot(rootId);
		} catch (error) {
			this.ctx.logger.error(`gemini-team supervisor could not notify ${rootId}: ${String(error)}`);
			return;
		}
		root.steer(createUserMessage({
			content: [{
				type: "text",
				text
			}],
			source: {
				kind: "gemini-team-supervisor",
				form: "notice",
				summary,
				rootSessionId: rootId
			}
		}));
	}
	async stopAllLoops(rootId) {
		const state = this.store.read(rootId);
		if (state?.role !== "pollux") return;
		const agents = [];
		const root = this.ctx.agents.get(rootId);
		if (root) agents.push(root);
		if (state.castor !== void 0) {
			const castor = this.ctx.agents.get(SessionId(state.castor.childId));
			if (castor) agents.push(castor);
		}
		for (const agent of agents) agent.cancel({
			kind: "hook",
			reason: "gemini-team generation stop"
		});
		const failures = (await Promise.allSettled(agents.map((agent) => agent.whenIdle()))).flatMap((result) => result.status === "rejected" ? [result.reason] : []);
		if (failures.length > 0) throw new AggregateError(failures, `Team ${rootId}: failed to stop active loops`);
	}
	async markStopped(rootId) {
		const state = this.store.read(rootId);
		if (state?.role !== "pollux" || state.activeTask !== true) return;
		await this.store.withTeamLock(rootId, (tx) => tx.update(rootId, (current) => {
			if (current?.role !== "pollux") throw new Error(`Team ${rootId}: missing Pollux state`);
			return {
				...current,
				revision: current.revision + 1,
				activeTask: false,
				waitingUser: false
			};
		}));
	}
	observeLedger(rootId) {
		const revision = this.ledger.read(rootId)?.balanceRevision ?? 0;
		if (this.reminders.get(rootId)?.revision === revision) return;
		this.reminders.delete(rootId);
	}
	recordReminder(rootId, role, revision) {
		if ((this.ledger.read(rootId)?.balanceRevision ?? 0) !== revision) return false;
		let state = this.reminders.get(rootId);
		if (state?.revision !== revision) {
			state = {
				revision,
				counts: /* @__PURE__ */ new Map(),
				exhausted: /* @__PURE__ */ new Set()
			};
			this.reminders.set(rootId, state);
		}
		const count = (state.counts.get(role) ?? 0) + 1;
		state.counts.set(role, count);
		if (count < maxConsecutiveReminders || state.exhausted.has(role)) return false;
		state.exhausted.add(role);
		this.ctx.logger.error(`gemini-team reminder limit reached for ${role} in ${rootId}: ${count} consecutive reminders without a ledger balance revision change`);
		return true;
	}
	notice(rootId, role, credits, attempt) {
		const tone = attempt <= 1 ? "第 1/3 次提醒：进入当前余额版本后再次核对下方个人账本中的开放交互，检查是否遗漏了应执行的工具、是否尚未完成应答；按账本与工具结果继续处理。" : attempt === 2 ? "第 2/3 次提醒：在同一余额版本内，前一次提醒后团队账目的相关余额没有进展，可能是遗漏了操作、用错了工具，或调用被拒绝。请检查最近工具结果，不要重复无效动作，按个人账本选择正确的结清工具。" : "第 3/3 次提醒（最后一次）：在同一余额版本内，前两次提醒后团队账目的相关余额没有进展。请停下来仔细思考，不要急于做决定；重新梳理谁在等谁、问题与任务的依赖关系、以及你的工具调用是否真正成功。若之后该角色仍符合实际可唤醒条件且仍有待办，下一次有效巡检将停止整个团队。";
		const text = renderPersonalLedger({
			role,
			ledger: this.ledger.read(rootId)
		});
		return [
			"Supervisor 提醒",
			"",
			noticeOrigin,
			"",
			tone,
			"",
			...credits.map((entry) => `- peer=${entry.peer} channel=${entry.channel} balance=+${entry.balance}`),
			"",
			text
		].join("\n");
	}
	hasTeamCredits(rootId) {
		return this.ledger.entries(rootId).some((entry) => entry.balance > 0 && wakeChannels.includes(entry.channel));
	}
	credits(rootId, role) {
		return this.ledger.entries(rootId).filter((entry) => entry.node === role && wakeChannels.includes(entry.channel) && entry.balance > 0);
	}
};
// src/index.ts
const name = "gemini-team";
const inject = [
	"agents",
	"agentPresets",
	"agentTeams",
	"commands",
	"llm",
	"sessionPersistence",
	"sessionProjections",
	"sessionQuery",
	"sessions",
	"storageDomain",
	"subagents",
	"systemPrompt",
	"tokenMeter",
	"tools",
	"userQuestions",
	"workspaceRegistry"
];
async function apply(ctx) {
	const { agentPresetProjectionDefinition } = await import("@deepseek-ai/dsh-agent-preset-registry");
	const presetProjection = await ctx.sessionProjections.register(agentPresetProjectionDefinition);
	const replayProjection = await ctx.sessionProjections.register(replayContextProjectionDefinition);
	const store = await StateStore.open(ctx);
	const team = new TeamService(ctx, store);
	const ledger = new LedgerService(store);
	const replayTokens = (session) => replayProjection.stateOf(session).totalTokens;
	const checkpoint = new ContextCheckpoint(ctx, store, replayTokens);
	const boundary = new CastorBoundary(ctx, checkpoint);
	ctx.effect(() => checkpoint.installGuard(), "gemini-team: context checkpoint guard");
	watchSubagentCompact(ctx, store);
	watchCastorModel(ctx, store);
	watchRolePrompt(ctx, store);
	const supervisor = new Supervisor(ctx, store, ledger, team);
	const interactions = new Interactions(ctx, store, team, ledger, (rootId) => supervisor.stopTeam(rootId));
	const silentModes = new SilentModeStore();
	watchSilentMode(ctx, silentModes);
	const cacheGuard = new CacheGuard(ctx, replayTokens, (sessionId) => silentModes.isEnabled(sessionId));
	watchLedgerState(ctx, store, ledger, (sessionId) => supervisor.forceReset(SessionId(sessionId)));
	supervisor.start();
	const disposers = /* @__PURE__ */ new Map();
	const polluxFilters = /* @__PURE__ */ new Map();
	const selectedPresets = /* @__PURE__ */ new WeakMap();
	const observedPresets = /* @__PURE__ */ new WeakMap();
	function updateObservedPreset(agent) {
		const value = presetProjection.stateOf(agent.session);
		observedPresets.set(agent, value);
		return value;
	}
	function declaredPreset(agent, composed = ctx.agentPresets.composedPreset(agent.ctx)) {
		return selectedPresets.get(agent) ?? observedPresets.get(agent) ?? updateObservedPreset(agent) ?? composed;
	}
	async function alignComposition(agent) {
		const declared = declaredPreset(agent);
		const composed = ctx.agentPresets.composedPreset(agent.ctx);
		if (declared !== null && declared !== void 0 && declared !== composed) await ctx.agentPresets.recompose(agent.ctx, declared);
		return declared ?? composed ?? null;
	}
	function disposeAgentResources(agent) {
		const dispose = disposers.get(agent);
		disposers.delete(agent);
		dispose?.();
	}
	function disposeAgentFilter(agent) {
		const filter = polluxFilters.get(agent);
		polluxFilters.delete(agent);
		filter?.dispose();
	}
	function configure(agent) {
		const role = roleForPreset(declaredPreset(agent));
		if (role && disposers.has(agent)) {
			if (role === "pollux") {
				const filter = polluxFilters.get(agent);
				if (filter === void 0) throw new Error(`Session ${agent.id}: Pollux tool whitelist root is not installed`);
				if (!filter.enabled) filter.enable();
				assertPolluxToolFilter(agent);
			}
			return role;
		}
		disposeAgentResources(agent);
		if (role !== "pollux") polluxFilters.get(agent)?.disable();
		if (role) {
			let removeRole;
			let removeTools;
			let removeRecall;
			let removeBoundary;
			let installedFilter;
			try {
				removeRole = installRole(agent, role, () => roleInstructionFor(store.rolePromptOverrides(), role));
				removeTools = installTeamTools(agent, role, interactions, checkpoint);
				removeRecall = role === "pollux" ? installPolluxRecallTool(ctx, agent, store) : void 0;
				removeBoundary = role === "castor" ? boundary.install(agent) : void 0;
				if (role === "pollux") {
					const existing = polluxFilters.get(agent);
					if (existing !== void 0 && !existing.enabled) existing.enable();
					else if (existing === void 0) {
						installedFilter = installPolluxToolFilter(agent);
						polluxFilters.set(agent, installedFilter);
					}
					assertPolluxToolFilter(agent);
				}
			} catch (error) {
				removeBoundary?.();
				removeRecall?.();
				removeTools?.();
				removeRole?.();
				if (installedFilter !== void 0) {
					polluxFilters.delete(agent);
					installedFilter.dispose();
				} else if (role === "castor") polluxFilters.get(agent)?.disable();
				throw error;
			}
			disposers.set(agent, () => {
				removeBoundary?.();
				removeRecall?.();
				removeTools?.();
				removeRole?.();
			});
		}
		return role;
	}
	function assertConfigured(agent, role) {
		const required = role === "pollux" ? "reply_user" : "team_status";
		if (!disposers.has(agent) || agent.ctx.tools.get(required, agent) === void 0) throw new Error(`Session ${agent.id}: ${role} role tools are not installed in its Agent scope`);
		if (role === "pollux") assertPolluxToolFilter(agent);
	}
	ctx.on("agent/created", async ({ agent }) => {
		const role = configure(agent);
		if (role) assertConfigured(agent, role);
		if (role === "castor") await team.bindCreatedCastor(agent);
	});
	ctx.on("agent/disposed", ({ agent }) => {
		disposeAgentResources(agent);
		disposeAgentFilter(agent);
	});
	ctx.on("agent/status", ({ status }) => {
		if (status === "idle") supervisor.request();
	});
	ctx.on("workspace/session-stop", ({ sessionId }) => supervisor.stopSession(SessionId(sessionId)));
	ctx.on("agent-preset/selected", (sessionId, preset) => {
		const agent = ctx.agents.get(sessionId);
		if (!agent) return;
		selectedPresets.set(agent, preset);
		observedPresets.set(agent, preset);
		configure(agent);
	});
	ctx.on("agent/pre-step", async ({ agent, messages, step }, next) => {
		if (step === 1 && team.isInitializingCastor(agent.id)) {
			const inputs = messages.filter((message) => String(message.source.kind) !== "working-directory");
			const message = inputs[0];
			const rootId = agent.session.header.parentSession;
			if (inputs.length === 1 && message !== void 0 && rootId !== void 0 && isCastorInitializationMessage(message, rootId)) return {
				kind: "enter",
				messages: []
			};
		}
		return next();
	}, { prepend: true });
	ctx.on("agent/pre-step", async ({ agent, messages, signal, step, turn }, next) => {
		const firstTurn = ctx.agents.turnBoundaryOf(agent.session).lastTurn === 0;
		await alignComposition(agent);
		const role = configure(agent);
		if (role === "pollux") interactions.classifyPolluxTurn(agent, turn, messages);
		if (role === "castor") checkpoint.observe(agent, turn, step);
		const modelSelection = agent.model.current();
		if (messages.length > 0) ctx.logger.info(`gemini-team pre-step: Session ${agent.id}, declared=${String(declaredPreset(agent))}, composed=${String(ctx.agentPresets.composedPreset(agent.ctx))}, role=${String(role)}, installed=${String(disposers.has(agent))}, tools=${ctx.tools.getAll(agent).map((tool) => tool.name).filter((name) => name.startsWith("team_") || name.startsWith("report_") || name.startsWith("ask_") || name.startsWith("reply_") || name === "notify_pollux" || name === "correct_castor").join(",")}`);
		if (role) assertConfigured(agent, role);
		if (role) {
			if (modelSelection === void 0) throw new Error(`Session ${agent.id}: role ${role} has no model selection`);
			if (!ctx.tools.getAll(agent).map((tool) => tool.name).includes("team_status")) throw new Error(`Session ${agent.id}: role ${role} is installed but the tool set is missing team_status`);
			if (role === "pollux") assertPolluxToolFilter(agent);
		}
		const composed = ctx.agentPresets.composedPreset(agent.ctx);
		if (firstTurn && composed !== null && composed !== void 0 && composed !== declaredPreset(agent)) throw new Error(`Session ${agent.id}: declared preset ${String(declaredPreset(agent))} is not composed (${composed})`);
		if (role === "pollux") {
			const terminalDecision = terminalPreStepDecision(agent, turn, messages);
			if (terminalDecision !== null) {
				await interactions.recordUserReply(agent, turn);
				ctx.logger.info(`gemini-team terminal intent already recorded for turn ${turn}; deferred ${messages.length} claimed messages to next turn`);
				return terminalDecision;
			}
		}
		const actorState = role === void 0 ? null : store.read(agent.session);
		const rootState = actorState?.role === "pollux" ? actorState : actorState === null ? null : store.read(SessionId(actorState.rootSessionId));
		const ignoredSettlementSenders = /* @__PURE__ */ new Set();
		if (role === "pollux" && rootState?.role === "pollux" && rootState.castor !== void 0) ignoredSettlementSenders.add(rootState.castor.childId);
		const stored = rootState?.role === "pollux" ? rootState : null;
		const waiting = role === "pollux" && stored?.waitingUser === true;
		const partition = partitionWaitingInput(messages, ignoredSettlementSenders);
		for (const message of partition.ignored) {
			if (message.source.kind !== "subagent-settled") continue;
			ctx.logger.info(`gemini-team ignored subagent settlement: session=${agent.id} sender=${message.source.senderSessionId ?? "unknown"} stopReason=${message.source.stopReason ?? "unknown"} summary=${message.source.summary}`);
		}
		let deferred = [];
		if (role === "pollux" && step === 1 && waiting) {
			if (partition.user.length === 0) {
				for (const message of [...partition.deferred, ...partition.immediate]) agent.inject(message);
				return { kind: "reject" };
			}
			await interactions.clearWaitingUser(agent);
			for (const message of partition.deferred) agent.steer(message);
			deferred = partition.deferred;
		}
		const userInputs = partition.user.filter((message) => message.content.some((block) => block.type === "text" && block.text.trim().length > 0));
		const decision = await next();
		if (decision.kind !== "enter") return decision;
		const filtered = filterIgnoredSettlements(filterIgnoredSettlements(decision.messages, deferred), partition.ignored);
		const requested = {
			...decision,
			messages: partition.ignored.length > 0 && !hasBusinessInput(filtered) ? [] : filtered
		};
		return admitPreStepUserInput({
			role,
			userInputCount: userInputs.length,
			modelSelection,
			requested,
			guard: (decision) => cacheGuard.guard({
				agent,
				role,
				step,
				messages,
				selection: modelSelection,
				decision,
				signal
			}),
			recordAccepted: async () => {
				await team.installPollux(agent, signal);
				await team.ensureTeam(agent, signal);
				await interactions.recordUserInput(agent, userInputs.length);
			}
		});
	});
	ctx.on("agent/turn-stopping", async ({ agent, turn, signal }) => {
		if (roleForPreset(declaredPreset(agent)) !== "pollux") return;
		await interactions.reconcileTerminal(agent, turn, signal);
		await interactions.recordUserReply(agent, turn);
	});
	ctx.effect(() => async () => {
		await supervisor.stop();
		interactions.dispose();
		await store.close();
		for (const agent of [...disposers.keys()]) disposeAgentResources(agent);
		for (const agent of [...polluxFilters.keys()]) disposeAgentFilter(agent);
	});
	for (const agent of ctx.agents.list()) configure(agent);
	supervisor.request();
	ctx.logger.info("geminiTeam storage domain opened");
}
export { apply, inject, name };
