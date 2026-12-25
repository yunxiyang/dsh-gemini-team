window.__ModuleLoader__.load({
	id: "dsh-gemini-team",
	factory: (require) => {
		var module = { exports: {} };
		var exports = module.exports;
		Object.defineProperty(exports, Symbol.toStringTag, { value: "Module" });
		let react = require("react");
		let _deepseek_ai_dsh_client_ui_primitives = require("@deepseek-ai/dsh-client-ui-primitives");
		let react_jsx_runtime = require("react/jsx-runtime");
		// src/client/agent-network/model.ts
		const CATEGORY_COLORS = {
			system: "var(--color-indigo-500)",
			tools: "var(--color-amber-500)",
			user: "var(--color-green-500)",
			inject: "var(--color-purple-500)",
			skill: "var(--color-orange-500)",
			assistant: "var(--color-blue-500)",
			tool: "var(--color-teal-500)"
		};
		const CATEGORY_KEYS = Object.keys(CATEGORY_COLORS);
		function recordOf$6(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function numberOf(value) {
			return typeof value === "number" && Number.isFinite(value) ? value : 0;
		}
		function textOf(value) {
			return typeof value === "string" && value.trim() !== "" ? value.trim() : void 0;
		}
		function projectionValuesOf(row) {
			return recordOf$6(row.projectionValues) ?? recordOf$6(row.projections) ?? {};
		}
		function timelineOf(value) {
			return recordOf$6(value);
		}
		function pressureOf(value) {
			return recordOf$6(value);
		}
		function breakdownOf(value) {
			return recordOf$6(value);
		}
		function usageOf(value) {
			return recordOf$6(value);
		}
		function timingOf(value) {
			return recordOf$6(value);
		}
		function subagentOf(value) {
			return recordOf$6(value);
		}
		function percentOf(tokens, window) {
			if (window <= 0 || tokens <= 0) return null;
			return Math.min(100, Math.round(tokens / window * 1e3) / 10);
		}
		function durationOf(value) {
			const timing = timingOf(value);
			if (timing === null) return 0;
			const settled = numberOf(timing.settledMs);
			const active = recordOf$6(timing.active);
			return settled + (active === null ? 0 : Math.max(0, numberOf(active.through) - numberOf(active.since)));
		}
		function partsOf(values) {
			const timeline = timelineOf(values.contextTimeline);
			const current = timeline === null ? null : recordOf$6(timeline.current);
			const breakdown = breakdownOf(values.contextBreakdown);
			const totals = {
				system: numberOf(breakdown?.systemTokens) || numberOf(current?.system),
				tools: numberOf(breakdown?.toolsTokens) || numberOf(current?.tools),
				user: numberOf(current?.user),
				inject: numberOf(current?.inject),
				skill: numberOf(current?.skill),
				assistant: numberOf(current?.assistant),
				tool: numberOf(current?.tool)
			};
			return CATEGORY_KEYS.map((key) => ({
				key,
				color: CATEGORY_COLORS[key],
				value: totals[key]
			})).filter((part) => part.value > 0);
		}
		function statsOf(values) {
			const timeline = timelineOf(values.contextTimeline);
			const pressure = pressureOf(values.contextPressure);
			const usage = usageOf(values.tokenUsage);
			const subagent = subagentOf(values.subagent);
			const timelineCurrent = timeline === null ? null : recordOf$6(timeline.current);
			const tokens = numberOf(pressure?.projectedTokens) || numberOf(pressure?.pressureTokens) || numberOf(timelineCurrent?.total) || 0;
			const window = numberOf(pressure?.contextWindow) || numberOf(timeline?.contextWindow) || 0;
			const requests = timeline === null || !Array.isArray(timeline.requests) ? [] : timeline.requests;
			const steps = numberOf((timeline === null ? null : recordOf$6(timeline.counts))?.steps) || requests.length;
			const billed = usage === null ? 0 : numberOf(usage.uncachedInputTokens) + numberOf(usage.outputTokens) + numberOf(usage.cacheReadTokens) + numberOf(usage.cacheWriteTokens);
			const mode = subagent?.mode === "one-shot" || subagent?.mode === "continuable" ? subagent.mode : void 0;
			return {
				tokens,
				...window > 0 ? { window } : {},
				percent: percentOf(tokens, window),
				parts: partsOf(values),
				billed,
				durationMs: durationOf(values.subagentTiming),
				steps,
				...mode === void 0 ? {} : { mode }
			};
		}
		function rowLabelOf(row, projections) {
			const preset = textOf(projections.agentPreset);
			if (preset === "pollux" || preset === "castor") return preset;
			return textOf(subagentOf(projections.subagent)?.label) ?? textOf(row.displayTitle) ?? textOf(row.title) ?? "Agent";
		}
		function catalogOrderOf(projections) {
			const catalog = projections.subagentCatalog;
			if (!Array.isArray(catalog)) return /* @__PURE__ */ new Map();
			const order = /* @__PURE__ */ new Map();
			for (const value of catalog) {
				const id = textOf(recordOf$6(value)?.id);
				if (id !== void 0 && !order.has(id)) order.set(id, order.size);
			}
			return order;
		}
		function agentNetworkFromSnapshot(snapshot, currentId) {
			if (currentId === void 0 || currentId === "") return null;
			const byId = recordOf$6(recordOf$6(snapshot)?.byId);
			if (byId === null) return null;
			const rows = /* @__PURE__ */ new Map();
			for (const [id, value] of Object.entries(byId)) {
				const row = recordOf$6(value);
				if (row !== null) rows.set(id, row);
			}
			if (!rows.has(currentId)) rows.set(currentId, {
				running: false,
				updatedAt: 0
			});
			const parentOf = (id) => {
				const row = rows.get(id);
				return row?.origin === "subagent" ? textOf(row.parentId) : void 0;
			};
			let rootId = currentId;
			const ancestors = /* @__PURE__ */ new Set([currentId]);
			while (true) {
				const parent = parentOf(rootId);
				if (parent === void 0 || ancestors.has(parent) || !rows.has(parent)) break;
				ancestors.add(parent);
				rootId = parent;
			}
			const children = /* @__PURE__ */ new Map();
			for (const id of rows.keys()) {
				const parent = parentOf(id);
				if (parent === void 0) continue;
				const list = children.get(parent) ?? [];
				list.push(id);
				children.set(parent, list);
			}
			for (const [id, list] of children) {
				const order = catalogOrderOf(projectionValuesOf(rows.get(id) ?? {}));
				list.sort((left, right) => {
					const leftOrder = order.get(left);
					const rightOrder = order.get(right);
					if (leftOrder !== void 0 || rightOrder !== void 0) {
						if (leftOrder === void 0) return 1;
						if (rightOrder === void 0) return -1;
						return leftOrder - rightOrder;
					}
					const leftRow = rows.get(left);
					const rightRow = rows.get(right);
					if (leftRow?.running === true !== (rightRow?.running === true)) return leftRow?.running === true ? -1 : 1;
					return numberOf(rightRow?.updatedAt) - numberOf(leftRow?.updatedAt);
				});
			}
			const nodes = [];
			const edges = [];
			const seen = /* @__PURE__ */ new Set();
			const visit = (id, parentId, depth, family) => {
				if (seen.has(id)) return;
				seen.add(id);
				const row = rows.get(id) ?? {
					running: false,
					updatedAt: 0
				};
				const projections = projectionValuesOf(row);
				const stats = statsOf(projections);
				const running = row.running === true;
				const completed = !running && (projections.subagentTiming !== void 0 || stats.steps > 0);
				const node = {
					...stats,
					id,
					label: rowLabelOf(row, projections),
					...parentId === void 0 ? {} : { parentId },
					depth,
					family,
					running,
					ledgerBalance: 0,
					completed,
					current: id === currentId,
					runtimeState: running ? "running" : "idle"
				};
				nodes.push(node);
				if (parentId !== void 0) edges.push({
					from: parentId,
					to: id,
					running
				});
				(children.get(id) ?? []).forEach((kid, index) => visit(kid, id, depth + 1, depth === 0 ? index : family));
			};
			visit(rootId, void 0, 0, -1);
			return {
				nodes,
				edges,
				activeTask: false,
				waitingUser: false
			};
		}
		function applyAgentNetworkState(forest, live) {
			if (forest === null || live === null) return forest;
			const roles = /* @__PURE__ */ new Map();
			const running = /* @__PURE__ */ new Map();
			for (const agent of Object.values(live.agents)) {
				roles.set(agent.sessionId, agent.role);
				running.set(agent.sessionId, agent.running);
			}
			return {
				...forest,
				activeTask: live.activeTask,
				waitingUser: live.waitingUser,
				taskList: (live.taskList ?? "").trim(),
				nodes: forest.nodes.map((node) => {
					const role = roles.get(node.id);
					const ledgerBalance = role === void 0 ? 0 : live.entries.filter((entry) => entry.node === role && entry.channel !== "user").reduce((sum, entry) => sum + entry.balance, 0);
					const isRunning = running.get(node.id) === true || node.running;
					const waiting = role !== void 0 && live.entries.some((entry) => entry.node === role && entry.balance < 0 && entry.channel !== "user");
					return {
						...node,
						label: role ?? node.label,
						ledgerBalance,
						running: isRunning,
						runtimeState: isRunning ? "running" : waiting ? "waiting" : "idle"
					};
				})
			};
		}
		function compactNumber(value) {
			if (value >= 1e6) return `${(value / 1e6).toFixed(1)}m`;
			if (value >= 1e3) return `${(value / 1e3).toFixed(1)}k`;
			return String(Math.round(value));
		}
		function compactDuration(value) {
			if (value <= 0) return "";
			const seconds = Math.max(1, Math.round(value / 1e3));
			if (seconds < 60) return `${seconds}s`;
			const minutes = Math.floor(seconds / 60);
			if (minutes < 60) return `${minutes}m${String(seconds % 60).padStart(2, "0")}s`;
			return `${Math.floor(minutes / 60)}h${String(minutes % 60).padStart(2, "0")}m`;
		}
		function initialsOf(value) {
			const upper = value.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
			if (upper === "") return "AG";
			const words = upper.split(/\s+/u);
			return words.length > 1 ? `${words[0]?.[0] ?? ""}${words[1]?.[0] ?? ""}`.toUpperCase() : upper.slice(0, 2).toUpperCase();
		}
		// src/client/agent-network/live-state.ts
		const STATE_ROUTE$2 = "api/dsh-gemini-team/state";
		function recordOf$5(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function liveStateOf(value) {
			const root = recordOf$5(value);
			const state = recordOf$5(root?.ok === true ? root.value : null);
			const agents = recordOf$5(state?.agents);
			if (state === null || agents === null || !Array.isArray(state.entries)) return null;
			const normalizedAgents = {};
			for (const [role, raw] of Object.entries(agents)) {
				const agent = recordOf$5(raw);
				if (agent === null || typeof agent.sessionId !== "string" || typeof agent.running !== "boolean") continue;
				normalizedAgents[role] = {
					sessionId: agent.sessionId,
					role: typeof agent.role === "string" ? agent.role : role,
					running: agent.running
				};
			}
			const entries = [];
			for (const raw of state.entries) {
				const entry = recordOf$5(raw);
				if (entry === null || typeof entry.node !== "string" || typeof entry.peer !== "string" || typeof entry.channel !== "string" || typeof entry.balance !== "number") continue;
				entries.push({
					node: entry.node,
					peer: entry.peer,
					channel: entry.channel,
					balance: entry.balance
				});
			}
			const model = recordOf$5(state.model);
			const ledger = recordOf$5(state.ledger);
			const personal = recordOf$5(ledger?.personal);
			const items = Array.isArray(ledger?.items) ? ledger.items : [];
			const personalEntries = Array.isArray(personal?.entries) ? personal.entries : [];
			const correctionsOf = (value) => Array.isArray(value) ? value.map((item) => recordOf$5(item)).filter((item) => item !== null && typeof item.at === "number" && typeof item.by === "string" && typeof item.content === "string").map((item) => ({
				at: item.at,
				by: item.by,
				content: item.content
			})) : [];
			const bodyOf = (value) => value === null ? null : typeof value === "string" ? value : void 0;
			const parsedLedger = ledger === null ? null : {
				initialized: ledger.initialized === true,
				items: items.flatMap((raw) => {
					const item = recordOf$5(raw);
					return item === null || typeof item.channel !== "string" || typeof item.from !== "string" || typeof item.to !== "string" ? [] : [{
						channel: item.channel,
						from: item.from,
						to: item.to,
						...typeof item.fromName === "string" ? { fromName: item.fromName } : {},
						...typeof item.toName === "string" ? { toName: item.toName } : {},
						...typeof item.balance === "number" ? { balance: item.balance } : {},
						body: bodyOf(item.body),
						createdAt: typeof item.createdAt === "number" ? item.createdAt : null,
						corrections: correctionsOf(item.corrections),
						...typeof item.guidance === "string" ? { guidance: item.guidance } : {}
					}];
				}),
				personal: personal === null ? null : {
					...typeof personal.role === "string" ? { role: personal.role } : {},
					...typeof personal.teamNet === "number" ? { teamNet: personal.teamNet } : {},
					...typeof personal.userBalance === "number" ? { userBalance: personal.userBalance } : {},
					entries: personalEntries.flatMap((raw) => {
						const entry = recordOf$5(raw);
						return entry === null || typeof entry.peer !== "string" || typeof entry.channel !== "string" || typeof entry.balance !== "number" ? [] : [{
							peer: entry.peer,
							...typeof entry.peerName === "string" ? { peerName: entry.peerName } : { peerName: null },
							channel: entry.channel,
							balance: entry.balance,
							body: bodyOf(entry.body),
							createdAt: typeof entry.createdAt === "number" ? entry.createdAt : null,
							corrections: correctionsOf(entry.corrections),
							...typeof entry.guidance === "string" ? { guidance: entry.guidance } : {}
						}];
					})
				},
				...typeof ledger.text === "string" ? { text: ledger.text } : {}
			};
			return {
				activeTask: state.activeTask === true,
				waitingUser: state.waitingUser === true,
				taskList: typeof state.taskList === "string" ? state.taskList : "",
				entries,
				agents: normalizedAgents,
				model: model === null ? null : typeof model.castor === "string" && typeof model.selection === "string" ? {
					castor: model.castor,
					selection: model.selection
				} : null,
				ledger: parsedLedger,
				personalLedger: typeof state.personalLedger === "string" ? state.personalLedger : null
			};
		}
		function useAgentNetworkLiveState(sessionId, enabled = true) {
			const [state, setState] = (0, react.useState)(null);
			(0, react.useEffect)(() => {
				setState(null);
				if (!enabled || sessionId === void 0 || sessionId === "") return void 0;
				let disposed = false;
				let timer;
				let controller;
				const poll = async () => {
					controller = new AbortController();
					try {
						const response = await fetch(STATE_ROUTE$2, {
							method: "POST",
							headers: { "content-type": "application/json" },
							body: JSON.stringify({ sessionId }),
							signal: controller.signal
						});
						if (response.ok) {
							const next = liveStateOf(await response.json());
							if (!disposed && next !== null) setState(next);
						}
					} catch (error) {
						if (!disposed && !(error instanceof DOMException && error.name === "AbortError")) {}
					} finally {
						if (!disposed) timer = setTimeout(() => {
							poll();
						}, 800);
					}
				};
				poll();
				return () => {
					disposed = true;
					controller?.abort();
					if (timer !== void 0) clearTimeout(timer);
				};
			}, [enabled, sessionId]);
			return state;
		}
		// src/client/agent-network/castor-model.tsx
		const MODELS_ROUTE = "api/dsh-gemini-team/castor-models";
		const MODEL_ROUTE = "api/dsh-gemini-team/castor-model";
		function recordOf$4(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function valueOf(value) {
			const root = recordOf$4(value);
			if (root?.ok === true) return root.value;
			if (root?.ok === false) {
				const failure = recordOf$4(root.error);
				throw new Error(typeof failure?.message === "string" ? failure.message : "model request failed");
			}
			return value;
		}
		function choicesOf(value) {
			const catalog = recordOf$4(valueOf(value));
			if (catalog === null || !Array.isArray(catalog.groups)) throw new Error("model catalog has no provider groups");
			const choices = [];
			for (const rawGroup of catalog.groups) {
				const group = recordOf$4(rawGroup);
				if (group === null || typeof group.id !== "string" || !Array.isArray(group.models)) continue;
				for (const rawModel of group.models) {
					const model = recordOf$4(rawModel);
					if (model === null || typeof model.id !== "string") continue;
					const reasoning = recordOf$4(model.reasoning);
					const reasoningEfforts = [];
					if (Array.isArray(reasoning?.efforts)) for (const rawEffort of reasoning.efforts) {
						const effort = recordOf$4(rawEffort);
						if (effort === null || typeof effort.id !== "string" || effort.id === "") continue;
						reasoningEfforts.push({
							id: effort.id,
							name: typeof effort.name === "string" ? effort.name : effort.id
						});
					}
					choices.push({
						id: `${group.id}/${model.id}`,
						label: typeof model.name === "string" ? model.name : model.id,
						provider: group.id,
						model: model.id,
						...typeof reasoning?.defaultEffort === "string" ? { defaultReasoningEffort: reasoning.defaultEffort } : {},
						reasoningEfforts
					});
				}
			}
			return choices;
		}
		function selectedOf(value) {
			if (value === void 0 || value === "") return null;
			const match = /^([^/]+)\/([^\s]+)(?:\s+·\s+(\S+))?$/.exec(value);
			if (match === null) return null;
			return {
				provider: match[1],
				model: match[2],
				...match[3] === void 0 ? {} : { reasoningEffort: match[3] }
			};
		}
		async function jsonPost$1(path, body) {
			const response = await fetch(path, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body)
			});
			const value = await response.json();
			if (!response.ok) {
				const failure = recordOf$4(recordOf$4(value)?.error);
				throw new Error(typeof failure?.message === "string" ? failure.message : `model request failed: ${response.status}`);
			}
			return value;
		}
		function errorText$2(reason) {
			if (reason instanceof Error) return reason.name === "TypeError" ? `模型路由不可用：${reason.message}` : reason.message;
			return String(reason);
		}
		function identityOf(model) {
			return model === null || model === void 0 ? null : {
				sessionId: model.castor,
				selection: model.selection
			};
		}
		function CastorModelPicker({ model, castorSessionId, currentSessionId }) {
			const [choices, setChoices] = (0, react.useState)(null);
			const [loadState, setLoadState] = (0, react.useState)("idle");
			const [failure, setFailure] = (0, react.useState)(null);
			const [busy, setBusy] = (0, react.useState)(false);
			const [pendingChoice, setPendingChoice] = (0, react.useState)(null);
			const [pendingEffort, setPendingEffort] = (0, react.useState)(void 0);
			(0, react.useEffect)(() => {
				setChoices(null);
				setLoadState("idle");
				setFailure(null);
				setPendingChoice(null);
				setPendingEffort(void 0);
			}, [model?.castor]);
			const castor = identityOf(model) ?? (castorSessionId === void 0 ? null : {
				sessionId: castorSessionId,
				selection: ""
			});
			const selected = selectedOf(castor?.selection);
			if (!(model !== null && model !== void 0 || currentSessionId === castorSessionId)) return null;
			const load = async () => {
				if (busy) return;
				if (castor === null) {
					setFailure("this team has no live castor");
					setLoadState("failed");
					return;
				}
				setFailure(null);
				setLoadState("loading");
				try {
					const value = await jsonPost$1(MODELS_ROUTE, { sessionId: castor.sessionId });
					setChoices(choicesOf(value));
					setLoadState("ready");
				} catch (reason) {
					setFailure(errorText$2(reason));
					setLoadState("failed");
				}
			};
			const select = (choice, reasoningEffort) => {
				if (busy) return;
				setBusy(true);
				setFailure(null);
				if (castor === null) {
					setFailure("this team has no live castor");
					return;
				}
				jsonPost$1(MODEL_ROUTE, {
					sessionId: castor.sessionId,
					provider: choice.provider,
					model: choice.model,
					...reasoningEffort === void 0 ? {} : { reasoningEffort }
				}).then(() => {
					setChoices(null);
					setPendingChoice(null);
					setPendingEffort(void 0);
				}, (reason) => {
					setFailure(errorText$2(reason));
				}).finally(() => setBusy(false));
			};
			const choose = (choice) => {
				const defaultEffort = (selected !== null && selected.provider === choice.provider && selected.model === choice.model ? selected.reasoningEffort : void 0) ?? choice.defaultReasoningEffort ?? choice.reasoningEfforts[0]?.id;
				if (choice.reasoningEfforts.length <= 1) {
					select(choice, defaultEffort);
					return;
				}
				setPendingChoice(choice);
				setPendingEffort(defaultEffort);
				setFailure(null);
			};
			if (loadState !== "ready" || choices === null) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-model-row",
				"data-castor-model": true,
				"data-castor-session": castor?.sessionId ?? "",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "gemini-model-caption",
						children: "Castor 模型"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "gemini-model-current",
						disabled: busy || loadState === "loading",
						onClick: () => {
							load();
						},
						children: loadState === "loading" ? "正在读取模型…" : busy ? "切换中…" : castor?.selection || "选择模型"
					}),
					failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "gemini-model-failure",
						role: "alert",
						children: failure
					})
				]
			});
			if (pendingChoice !== null) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-model-list",
				role: "group",
				"aria-label": "Castor 推理强度",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-model-list-title",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [pendingChoice.label, " · 推理强度"] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							disabled: busy,
							onClick: () => {
								setPendingChoice(null);
								setPendingEffort(void 0);
							},
							children: "返回"
						})]
					}),
					pendingChoice.reasoningEfforts.map((effort) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "gemini-model-option",
						disabled: busy,
						"data-selected": pendingEffort === effort.id,
						onClick: () => {
							setPendingEffort(effort.id);
							select(pendingChoice, effort.id);
						},
						children: effort.name
					}, effort.id)),
					failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "gemini-model-failure",
						role: "alert",
						children: failure
					})
				]
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-model-list",
				role: "group",
				"aria-label": "Castor 模型",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-model-list-title",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "Castor 模型" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
							type: "button",
							onClick: () => {
								setChoices(null);
								setLoadState("idle");
							},
							children: "关闭"
						})]
					}),
					choices.map((choice) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "gemini-model-option",
						disabled: busy,
						"data-selected": selected !== null && choice.provider === selected.provider && choice.model === selected.model,
						onClick: () => choose(choice),
						children: choice.label
					}, choice.id)),
					failure === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						className: "gemini-model-failure",
						role: "alert",
						children: failure
					})
				]
			});
		}
		// src/client/agent-network/task-list.ts
		function taskOf(value) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
			const valueRecord = value;
			if (typeof valueRecord.title !== "string" || valueRecord.title.trim() === "") return null;
			return {
				title: valueRecord.title.trim(),
				...typeof valueRecord.note === "string" && valueRecord.note.trim() !== "" ? { note: valueRecord.note.trim() } : {},
				active: valueRecord.active === true
			};
		}
		/** Render the prompt-defined task list without treating its titles as Markdown. */
		function parsePolluxTaskList(content) {
			const value = content?.trim();
			if (!value) return [];
			try {
				const parsed = JSON.parse(value.replace(/^```(?:json)?\s*\n?|\n?\s*```$/gi, "").trim());
				if (!Array.isArray(parsed)) return [];
				return parsed.map(taskOf).filter((task) => task !== null);
			} catch {
				const tasks = [];
				let current = null;
				const flush = () => {
					if (current === null) return;
					const title = current.title.replace(/^title:\s*/i, "").trim();
					if (title !== "") {
						const item = {
							title,
							active: current.active
						};
						tasks.push(current.note === void 0 ? item : {
							...item,
							note: current.note
						});
					}
					current = null;
				};
				for (const raw of value.split(/\r?\n/)) {
					const line = raw.trim().replace(/^[-*]\s+/, "");
					const match = /^(title|note|active)\s*:\s*(.*)$/i.exec(line);
					if (match === null) continue;
					const [, field, text] = match;
					if (field?.toLowerCase() === "title") {
						flush();
						current = {
							title: text ?? "",
							active: false
						};
					} else if (current !== null && field?.toLowerCase() === "note") {
						const note = (text ?? "").trim();
						if (note) current.note = note;
						else delete current.note;
					} else if (current !== null && field?.toLowerCase() === "active") current.active = (text ?? "").trim().toLowerCase() === "true";
				}
				flush();
				return tasks;
			}
		}
		// src/client/agent-network/ledger-panel.tsx
		const STATE_ROUTE$1 = "api/dsh-gemini-team/state";
		function recordOf$3(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function bodyOf(value) {
			return value === null ? null : typeof value === "string" ? value : void 0;
		}
		function correctionsOf(value) {
			if (!Array.isArray(value)) return [];
			return value.flatMap((raw) => {
				const item = recordOf$3(raw);
				return item === null || typeof item.at !== "number" || typeof item.by !== "string" || typeof item.content !== "string" ? [] : [{
					at: item.at,
					by: item.by,
					content: item.content
				}];
			});
		}
		function ledgerOf(rawState) {
			const root = recordOf$3(rawState);
			const ledger = recordOf$3(recordOf$3(root?.ok === true ? root.value : null)?.ledger);
			if (ledger === null) return null;
			const personal = recordOf$3(ledger.personal);
			const parseItems = (value) => Array.isArray(value) ? value.flatMap((raw) => {
				const item = recordOf$3(raw);
				return item === null || typeof item.channel !== "string" || typeof item.from !== "string" || typeof item.to !== "string" ? [] : [{
					channel: item.channel,
					from: item.from,
					to: item.to,
					...typeof item.fromName === "string" ? { fromName: item.fromName } : {},
					...typeof item.toName === "string" ? { toName: item.toName } : {},
					...typeof item.balance === "number" ? { balance: item.balance } : {},
					body: bodyOf(item.body),
					createdAt: typeof item.createdAt === "number" ? item.createdAt : null,
					corrections: correctionsOf(item.corrections) ?? [],
					...typeof item.guidance === "string" ? { guidance: item.guidance } : {}
				}];
			}) : [];
			const entries = Array.isArray(personal?.entries) ? personal.entries.flatMap((raw) => {
				const entry = recordOf$3(raw);
				return entry === null || typeof entry.peer !== "string" || typeof entry.channel !== "string" || typeof entry.balance !== "number" ? [] : [{
					peer: entry.peer,
					...typeof entry.peerName === "string" ? { peerName: entry.peerName } : { peerName: null },
					channel: entry.channel,
					balance: entry.balance,
					body: bodyOf(entry.body),
					createdAt: typeof entry.createdAt === "number" ? entry.createdAt : null,
					corrections: correctionsOf(entry.corrections) ?? [],
					...typeof entry.guidance === "string" ? { guidance: entry.guidance } : {}
				}];
			}) : [];
			return {
				initialized: ledger.initialized === true,
				items: parseItems(ledger.items),
				...personal === null ? { personal: null } : { personal: {
					...typeof personal.role === "string" ? { role: personal.role } : {},
					...typeof personal.teamNet === "number" ? { teamNet: personal.teamNet } : {},
					...typeof personal.userBalance === "number" ? { userBalance: personal.userBalance } : {},
					entries
				} },
				...typeof ledger.text === "string" ? { text: ledger.text } : {}
			};
		}
		function ledgerTime(value) {
			if (typeof value !== "number" || !Number.isFinite(value)) return "";
			return new Date(value).toLocaleString("zh-CN", {
				month: "2-digit",
				day: "2-digit",
				hour: "2-digit",
				minute: "2-digit"
			});
		}
		function LedgerTextBody({ body, labels }) {
			return body === void 0 || body === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-ledger-body gemini-ledger-missing",
				children: "旧账本未保存正文，不猜测、不自动迁移。"
			}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-ledger-body",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
					text: body,
					labels,
					omitHtml: true,
					textInteractionSource: true
				})
			});
		}
		function LedgerCorrectionList({ corrections, labels }) {
			if (!corrections || corrections.length === 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-ledger-corrections",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "gemini-ledger-corrections-title",
					children: [
						"纠正记录（",
						corrections.length,
						"）"
					]
				}), corrections.map((correction, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "gemini-ledger-correction",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-ledger-correction-meta",
						children: [
							ledgerTime(correction.at),
							" · ",
							correction.by
						]
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
						text: correction.content,
						labels,
						omitHtml: true,
						textInteractionSource: true
					})]
				}, `${correction.at}:${index}`))]
			});
		}
		function useLedgerLabels() {
			return (0, react.useMemo)(() => ({
				code: {
					copyLabel: "复制",
					copiedLabel: "已复制",
					toolbarLabels: {
						codeLabel: "代码",
						wrapLabel: "自动换行",
						unwrapLabel: "取消自动换行"
					}
				},
				footnotes: "脚注"
			}), []);
		}
		/** Shared read-only rendering for the dual-network summary and standalone ledger tab. */
		function LedgerDetailPanel({ ledger, fallbackText, role }) {
			const labels = useLedgerLabels();
			const allItems = ledger.items ?? [];
			const personal = ledger.personal;
			const personalEntries = personal?.entries ?? [];
			const visiblePersonalEntries = role === null ? [] : personalEntries;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "gemini-ledger-panel",
				"aria-label": "账本详情",
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-ledger-heading",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("h3", { children: "账本" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: personal ? `${personal.role ?? role ?? ""} · 团队净额 ${personal.teamNet ?? 0} · 用户余额 ${personal.userBalance ?? 0}` : "全队未结清交互" })]
					}),
					ledger.initialized === false ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "gemini-ledger-empty",
						children: "账本尚未初始化。"
					}) : null,
					role !== null && personal !== null && personal !== void 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-ledger-personal",
						children: [visiblePersonalEntries.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "gemini-ledger-empty",
							children: "当前角色没有未结清交互。"
						}) : null, visiblePersonalEntries.map((entry, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("article", {
							className: "gemini-ledger-card",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
								className: "gemini-ledger-card-head",
								children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: entry.channel === "work" ? "工作" : entry.channel === "question" ? "问答" : "用户" }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
									entry.peerName ?? entry.peer,
									" · 余额 ",
									entry.balance > 0 ? `+${entry.balance}` : entry.balance
								] })]
							}), entry.channel !== "user" ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "gemini-ledger-meta",
									children: [entry.balance > 0 ? "待你回应" : "你在等待", entry.createdAt ? ` · ${ledgerTime(entry.createdAt)}` : ""]
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerTextBody, {
									body: entry.body,
									labels
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerCorrectionList, {
									corrections: entry.corrections,
									labels
								}),
								entry.guidance ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "gemini-ledger-guidance",
									children: entry.guidance
								}) : null
							] }) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "gemini-ledger-guidance",
								children: "用户通道不保存正文，不计入团队净额。"
							})]
						}, `${entry.peer}:${entry.channel}:${index}`))]
					}) : null,
					ledger.text ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
						className: "gemini-ledger-text",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: "查看个人账本文本" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("pre", { children: ledger.text })]
					}) : fallbackText ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("details", {
						className: "gemini-ledger-text",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("summary", { children: "查看个人账本文本" }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("pre", { children: fallbackText })]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-ledger-all",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
								className: "gemini-ledger-all-title",
								children: [
									"全队未结清（",
									allItems.length,
									"）"
								]
							}),
							allItems.length === 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
								className: "gemini-ledger-empty",
								children: "全队当前没有未结清交互。"
							}) : null,
							allItems.map((item, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("article", {
								className: "gemini-ledger-card",
								children: [
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
										className: "gemini-ledger-card-head",
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: item.channel === "work" ? "工作" : "问答" }), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [
											item.fromName ?? item.from,
											" → ",
											item.toName ?? item.to
										] })]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
										className: "gemini-ledger-meta",
										children: [item.createdAt ? ledgerTime(item.createdAt) : "", item.balance !== void 0 ? ` · 余额 ${item.balance > 0 ? `+${item.balance}` : item.balance}` : ""]
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerTextBody, {
										body: item.body,
										labels
									}),
									/* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerCorrectionList, {
										corrections: item.corrections,
										labels
									}),
									item.guidance ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
										className: "gemini-ledger-guidance",
										children: item.guidance
									}) : null
								]
							}, `${item.channel}:${item.from}:${item.to}:${index}`))
						]
					})
				]
			});
		}
		async function readLedger(sessionId, role, signal) {
			const response = await fetch(STATE_ROUTE$1, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(role === null ? { sessionId } : {
					sessionId,
					personalRole: role
				}),
				signal
			});
			const raw = await response.json().catch(() => null);
			const root = recordOf$3(raw);
			if (!response.ok || root?.ok !== true) {
				const error = recordOf$3(root?.error);
				throw new Error(typeof error?.message === "string" ? error.message : "账本读取失败");
			}
			const ledger = ledgerOf(raw);
			if (ledger === null) throw new Error("账本响应格式无效");
			return ledger;
		}
		/** Standalone top-level ledger tab. Prefers its own polling state over the network summary. */
		function LedgerPanel({ sessionId }) {
			const [selectedRole, setSelectedRole] = (0, react.useState)(null);
			const [state, setState] = (0, react.useState)({
				key: "",
				ledger: null,
				error: null,
				refreshError: null
			});
			const [reloadToken, setReloadToken] = (0, react.useState)(0);
			const requestKey = `${sessionId}:${selectedRole ?? "all"}`;
			(0, react.useEffect)(() => {
				setSelectedRole(null);
			}, [sessionId]);
			(0, react.useEffect)(() => {
				let disposed = false;
				let timer;
				let controller;
				const request = async (background) => {
					controller?.abort();
					const own = new AbortController();
					controller = own;
					if (!background) setState((previous) => ({
						key: requestKey,
						ledger: previous.key === requestKey ? previous.ledger : null,
						error: null,
						refreshError: null
					}));
					try {
						const ledger = await readLedger(sessionId, selectedRole, own.signal);
						if (disposed || controller !== own) return;
						setState({
							key: requestKey,
							ledger,
							error: null,
							refreshError: null
						});
					} catch (reason) {
						if (disposed || controller !== own || reason instanceof DOMException && reason.name === "AbortError") return;
						const message = reason instanceof Error ? reason.message : "账本读取失败";
						setState((previous) => background && previous.key === requestKey && previous.ledger !== null ? {
							...previous,
							refreshError: message
						} : {
							key: requestKey,
							ledger: null,
							error: message,
							refreshError: null
						});
					} finally {
						if (!disposed && controller === own) timer = setTimeout(() => {
							request(true);
						}, 1200);
					}
				};
				request(false);
				return () => {
					disposed = true;
					controller?.abort();
					if (timer !== void 0) clearTimeout(timer);
				};
			}, [
				requestKey,
				reloadToken,
				selectedRole,
				sessionId
			]);
			const active = state.key === requestKey ? state : {
				key: requestKey,
				ledger: null,
				error: null,
				refreshError: null
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-ledger-view",
				"aria-label": "账本",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "gemini-ledger-tabs",
					role: "tablist",
					"aria-label": "账本视角",
					children: [
						[null, "全队"],
						["pollux", "Pollux 视角"],
						["castor", "Castor 视角"]
					].map(([role, label]) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						role: "tab",
						"aria-selected": selectedRole === role,
						disabled: selectedRole === role,
						onClick: () => setSelectedRole(role),
						children: label
					}, label))
				}), active.error !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "gemini-error",
					role: "alert",
					children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", { children: ["账本暂时无法读取：", active.error] }), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						onClick: () => setReloadToken((value) => value + 1),
						children: "重试"
					})]
				}) : active.ledger === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "gemini-ledger-empty",
					"aria-live": "polite",
					children: "正在读取账本…"
				}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [active.refreshError === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "gemini-error",
					role: "status",
					children: ["刷新失败，保留上次内容；点击重试", /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						onClick: () => setReloadToken((value) => value + 1),
						children: "重试"
					})]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerDetailPanel, {
					ledger: active.ledger,
					fallbackText: null,
					role: selectedRole
				})] })]
			});
		}
		// src/client/agent-network/card.tsx
		const CARD_H = 116;
		const COMPACT_H = 92;
		const LEVEL_GAP = 64;
		const NARROW = 620;
		const TASK_LIST_GAP = 10;
		const TASK_LIST_FALLBACK_HEIGHT = 220;
		const TASK_LIST_COMPACT_FALLBACK_HEIGHT = 170;
		function hasTaskList(content) {
			return parsePolluxTaskList(content).length > 0;
		}
		function PolluxTaskList({ content, compact = false, onHeightChange, onEmpty }) {
			const listRef = (0, react.useRef)(null);
			(0, react.useEffect)(() => {
				const list = listRef.current;
				if (list === null) {
					onEmpty();
					return;
				}
				const update = () => onHeightChange(list.getBoundingClientRect().height);
				update();
				if (typeof ResizeObserver !== "function") return void 0;
				const observer = new ResizeObserver(update);
				observer.observe(list);
				return () => observer.disconnect();
			}, [
				content,
				compact,
				onHeightChange,
				onEmpty
			]);
			const tasks = content?.trim();
			if (!tasks) return null;
			const items = parsePolluxTaskList(tasks);
			if (items.length === 0) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				ref: listRef,
				className: "gemini-pollux-tasks" + (compact ? " gemini-pollux-tasks-compact" : ""),
				"aria-label": "Pollux 任务列表",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
					className: "gemini-pollux-tasks-title",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconWorkspaceTreeOutlineRegular, { size: 13 }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: "Pollux 任务列表" }),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "gemini-pollux-tasks-count",
							children: items.length
						})
					]
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "gemini-pollux-tasks-body",
					children: items.map((task, index) => /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-pollux-task" + (task.active ? " gemini-pollux-task-active" : ""),
						"aria-current": task.active ? "true" : void 0,
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "gemini-pollux-task-title",
							children: task.title
						}), task.note === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "gemini-pollux-task-note",
							children: task.note
						})]
					}, `${index}:${task.title}`))
				})]
			});
		}
		function readableError(error) {
			return error instanceof Error ? error.message : String(error);
		}
		function useSessionsSnapshot(ctx) {
			const face = (0, react.useMemo)(() => {
				const sessions = ctx.get("sessions");
				if (sessions === null || typeof sessions !== "object") return null;
				const list = sessions.list;
				if (list === null || typeof list !== "object") return null;
				const candidate = list;
				return typeof candidate.getSnapshot === "function" && typeof candidate.subscribe === "function" ? candidate : null;
			}, [ctx]);
			const subscribe = (0, react.useMemo)(() => face === null ? () => () => void 0 : face.subscribe.bind(face), [face]);
			const getSnapshot = (0, react.useMemo)(() => face === null ? () => null : face.getSnapshot.bind(face), [face]);
			return {
				face,
				snapshot: (0, react.useSyncExternalStore)(subscribe, getSnapshot)
			};
		}
		function AgentNetworkPanel({ ctx, sessionId, compact = false }) {
			const { face, snapshot } = useSessionsSnapshot(ctx);
			const live = useAgentNetworkLiveState(sessionId);
			const result = (0, react.useMemo)(() => {
				try {
					return {
						forest: sessionId === void 0 ? null : agentNetworkFromSnapshot(snapshot, sessionId),
						error: null
					};
				} catch (reason) {
					return {
						forest: null,
						error: readableError(reason)
					};
				}
			}, [sessionId, snapshot]);
			const forest = (0, react.useMemo)(() => applyAgentNetworkState(result.forest, live), [live, result.forest]);
			(0, react.useEffect)(() => {
				if (face?.refreshSubagents === void 0 || sessionId === void 0 || sessionId === "") return;
				face.refreshSubagents(sessionId).catch(() => void 0);
			}, [face, sessionId]);
			if (result.error !== null) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-error",
				role: "alert",
				children: result.error
			});
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AgentNetworkCard, {
				forest,
				model: live?.model ?? null,
				castorSessionId: live?.agents.castor?.sessionId,
				sessionId,
				compact,
				framed: false,
				ledger: live?.ledger ?? null,
				personalLedger: live?.personalLedger ?? null,
				onOpen: (id) => openSession(ctx, id)
			});
		}
		function openSession(ctx, id) {
			const workspace = ctx.get("uiWorkspace");
			if (workspace !== null && typeof workspace === "object") {
				const open = workspace.openSession;
				if (typeof open === "function") open.call(workspace, id);
			}
		}
		function hueOf(node) {
			const palette = [
				"#5b7cfa",
				"#df6b78",
				"#e09a42",
				"#43a47a",
				"#9a6ad6",
				"#4ca3b8"
			];
			return palette[Math.max(0, node.family) % palette.length] ?? palette[0];
		}
		function stateColorOf(node) {
			switch (node.runtimeState) {
				case "running": return "#4f7cff";
				case "waiting": return "#8d68d8";
				default: return "#8790a3";
			}
		}
		function ledgerLabelOf(value) {
			return value > 0 ? `+${value}` : String(value);
		}
		function pathBetween(a, b) {
			const mid = (a.y + b.y) / 2;
			return `M ${a.x} ${a.y} C ${a.x} ${mid}, ${b.x} ${mid}, ${b.x} ${b.y}`;
		}
		function narrowPathBetween(from, to, points, width, cardW, cardH, edgeIndex) {
			const startY = from.y + cardH;
			const endY = to.y;
			if (!points.some((point) => {
				if (point.node.id === from.node.id || point.node.id === to.node.id) return false;
				const left = point.x - cardW / 2;
				const right = point.x + cardW / 2;
				return from.x >= left && from.x <= right && point.y < endY && point.y + cardH > startY;
			})) return `M ${from.x} ${startY} L ${to.x} ${endY}`;
			const right = edgeIndex % 2 === 0;
			const laneX = right ? width - 6 : 6;
			const direction = right ? 1 : -1;
			const fromAnchorX = from.x + direction * cardW / 2;
			const toAnchorX = to.x + direction * cardW / 2;
			const fromAnchorY = from.y + cardH * .6;
			const toAnchorY = to.y + cardH * .4;
			const radius = Math.max(1, Math.min(8, Math.abs(laneX - fromAnchorX) / 2, Math.abs(toAnchorY - fromAnchorY) / 2));
			const turnX = laneX - direction * radius;
			return [
				`M ${fromAnchorX} ${fromAnchorY}`,
				`H ${turnX}`,
				`Q ${laneX} ${fromAnchorY} ${laneX} ${fromAnchorY + radius}`,
				`V ${toAnchorY - radius}`,
				`Q ${laneX} ${toAnchorY} ${turnX} ${toAnchorY}`,
				`H ${toAnchorX}`
			].join(" ");
		}
		function layoutForest(forest, width, compact, taskBoxHeight = 0) {
			const cardH = compact ? COMPACT_H : CARD_H;
			const narrow = width < NARROW || forest.nodes.length > 7;
			const topOffset = taskBoxHeight > 0 ? 18 + taskBoxHeight + TASK_LIST_GAP : 18;
			if (narrow) {
				const cardW = Math.max(210, Math.min(330, width - 28));
				const points = forest.nodes.map((node, index) => ({
					node,
					x: width / 2,
					y: topOffset + index * (cardH + 22)
				}));
				return {
					points,
					height: Math.max(cardH + 36, topOffset + points.length * (cardH + 22)),
					cardW,
					cardH,
					narrow
				};
			}
			const groups = /* @__PURE__ */ new Map();
			for (const node of forest.nodes) {
				const group = groups.get(node.depth) ?? [];
				group.push(node);
				groups.set(node.depth, group);
			}
			const maxCount = Math.max(...[...groups.values()].map((group) => group.length), 1);
			const gap = 16;
			const cardW = Math.max(190, Math.min(270, (width - 32 - (maxCount - 1) * gap) / maxCount));
			const points = [];
			for (const [depth, group] of [...groups.entries()].sort(([left], [right]) => left - right)) group.forEach((node, index) => {
				const groupWidth = group.length * cardW + (group.length - 1) * gap;
				points.push({
					node,
					x: width / 2 - groupWidth / 2 + cardW / 2 + index * (cardW + gap),
					y: topOffset + depth * (cardH + LEVEL_GAP)
				});
			});
			return {
				points,
				height: Math.max(cardH + 36, topOffset + (groups.size - 1) * (cardH + LEVEL_GAP) + cardH),
				cardW,
				cardH,
				narrow
			};
		}
		function LedgerSection({ forest, ledger, fallbackText }) {
			const [selectedRole, setSelectedRole] = (0, react.useState)(null);
			const currentRoles = (0, react.useMemo)(() => forest.nodes.map((node) => ({
				id: node.id,
				role: node.label === "pollux" || node.label === "castor" ? node.label : null
			})).filter((item) => item.role !== null), [forest.nodes]);
			if (ledger === null || ledger === void 0) return null;
			const currentRole = currentRoles.find((item) => item.role === selectedRole)?.role ?? currentRoles[0]?.role ?? null;
			const roleLedger = currentRole !== null && ledger.personal !== null && ledger.personal !== void 0 && ledger.personal.role !== currentRole ? {
				...ledger,
				personal: {
					role: currentRole,
					teamNet: (ledger.items ?? []).reduce((sum, item) => {
						if (item.from !== currentRole && item.to !== currentRole) return sum;
						return sum + (item.to === currentRole ? 1 : -1);
					}, 0),
					userBalance: 0,
					entries: (ledger.items ?? []).filter((item) => item.from === currentRole || item.to === currentRole).map((item) => ({
						peer: item.from === currentRole ? item.to : item.from,
						peerName: item.from === currentRole ? item.toName ?? null : item.fromName ?? null,
						channel: item.channel,
						balance: item.to === currentRole ? 1 : -1,
						body: item.body ?? null,
						createdAt: item.createdAt ?? null,
						corrections: item.corrections ?? [],
						...item.guidance === void 0 ? {} : { guidance: item.guidance }
					}))
				}
			} : ledger;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-ledger-section",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "gemini-ledger-tabs",
					role: "tablist",
					"aria-label": "账本视角",
					children: currentRoles.map((item) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						role: "tab",
						"aria-selected": currentRole === item.role,
						disabled: currentRole === item.role,
						onClick: () => setSelectedRole(item.role),
						children: item.role === "pollux" ? "Pollux 视角" : "Castor 视角"
					}, item.id))
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerDetailPanel, {
					ledger: roleLedger,
					fallbackText,
					role: currentRole
				})]
			});
		}
		function AgentNetworkCard({ forest, model, castorSessionId, sessionId, selectedId, onOpen, compact = false, framed = true, showLegend = true, emptyText = "还没有子 Agent", ledger = null, personalLedger = null }) {
			const stageRef = (0, react.useRef)(null);
			const [width, setWidth] = (0, react.useState)(0);
			const [hovered, setHovered] = (0, react.useState)(null);
			const [expanded, setExpanded] = (0, react.useState)(false);
			const [taskListHeight, setTaskListHeight] = (0, react.useState)(0);
			(0, react.useEffect)(() => {
				const stage = stageRef.current;
				if (stage === null) return void 0;
				const update = () => setWidth(stage.clientWidth);
				update();
				if (typeof ResizeObserver !== "function") return void 0;
				const observer = new ResizeObserver(update);
				observer.observe(stage);
				return () => observer.disconnect();
			}, []);
			const updateTaskListHeight = (0, react.useMemo)(() => (height) => setTaskListHeight((previous) => previous === height ? previous : height), []);
			const clearTaskListHeight = (0, react.useMemo)(() => () => setTaskListHeight((previous) => previous === 0 ? previous : 0), []);
			const hasTasks = forest !== null && hasTaskList(forest.taskList);
			const reservedTaskHeight = hasTasks ? taskListHeight > 0 ? taskListHeight : compact ? TASK_LIST_COMPACT_FALLBACK_HEIGHT : TASK_LIST_FALLBACK_HEIGHT : 0;
			const layout = (0, react.useMemo)(() => forest === null || width <= 0 ? null : layoutForest(forest, width, compact, reservedTaskHeight), [
				compact,
				forest,
				reservedTaskHeight,
				width
			]);
			const rootPoint = layout?.points.find((point) => point.node.id === forest?.nodes[0]?.id);
			const rootWidth = rootPoint === void 0 || layout === null ? 0 : Math.max(layout.cardW, Math.min(width - 16, 330));
			const rootStyle = rootPoint === void 0 || layout === null || !hasTasks ? void 0 : {
				left: Math.max(8, Math.min(width - rootWidth - 8, rootPoint.x - rootWidth / 2)),
				top: Math.max(8, rootPoint.y - reservedTaskHeight - TASK_LIST_GAP),
				width: rootWidth
			};
			const focus = hovered ?? selectedId ?? null;
			(0, react.useMemo)(() => new Map((forest?.nodes ?? []).map((node) => [node.id, node])), [forest]);
			const linked = (0, react.useMemo)(() => {
				const ids = /* @__PURE__ */ new Set();
				if (focus === null) return ids;
				ids.add(focus);
				for (const edge of forest?.edges ?? []) {
					if (edge.from === focus) ids.add(edge.to);
					if (edge.to === focus) ids.add(edge.from);
				}
				return ids;
			}, [focus, forest]);
			const running = forest?.nodes.filter((node) => node.running).length ?? 0;
			const totalTokens = forest?.nodes.reduce((sum, node) => sum + node.tokens, 0) ?? 0;
			const networkState = running > 0 ? "running" : forest?.nodes.some((node) => node.runtimeState === "waiting") ? "waiting" : "idle";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "gemini-card gemini-network-" + networkState + (framed ? "" : " gemini-card-unframed"),
				"aria-label": "双子网络",
				"data-gemini-network-card": true,
				"data-gemini-agent-state": networkState,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-card-title",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "gemini-card-title-text",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconWorkspaceTreeOutlineRegular, { size: 14 }), "双子网络"]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
							className: "gemini-card-sub",
							children: "当前 Agent 与子 Agent 的实时上下文 · 点击节点打开会话"
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)(CastorModelPicker, {
						model: model ?? null,
						castorSessionId,
						currentSessionId: sessionId
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-chips",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "gemini-chip",
								children: [forest?.nodes.length ?? 0, " 个 Agent"]
							}),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "gemini-chip" + (running > 0 ? " gemini-chip-on" : ""),
								children: [running, " 个运行中"]
							}),
							totalTokens > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "gemini-chip",
								children: ["上下文合计 ", compactNumber(totalTokens)]
							}) : null,
							forest?.waitingUser === true ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "gemini-chip gemini-chip-waiting-user",
								children: "waiting user"
							}) : running > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "gemini-chip gemini-chip-working",
								children: "working"
							}) : null,
							forest !== null && forest.nodes.length > 7 ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
								type: "button",
								className: "gemini-chip gemini-toggle",
								"aria-expanded": expanded,
								onClick: () => setExpanded((value) => !value),
								children: expanded ? "收起" : "展开全部"
							}) : null
						]
					}),
					showLegend ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-legend",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-indigo-500)" } }), "系统提示词"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-amber-500)" } }), "工具定义"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-green-500)" } }), "用户消息"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-purple-500)" } }), "注入内容"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-orange-500)" } }), "技能注入"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-blue-500)" } }), "助手消息"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: { background: "var(--color-teal-500)" } }), "工具结果"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { className: "gemini-free" }), "空闲窗口"] }),
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { className: "gemini-edge" }), "运行中"] })
						]
					}) : null,
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						ref: stageRef,
						className: "gemini-stage" + (expanded ? " gemini-stage-all" : ""),
						children: forest === null || layout === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "gemini-empty",
							children: sessionId === void 0 ? "打开一个团队会话" : emptyText
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "gemini-canvas" + (focus !== null ? " gemini-focus" : ""),
							style: {
								width,
								height: layout.height
							},
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("svg", {
									className: "gemini-links",
									width,
									height: layout.height,
									viewBox: `0 0 ${width} ${layout.height}`,
									children: forest.edges.map((edge, edgeIndex) => {
										const from = layout.points.find((point) => point.node.id === edge.from);
										const to = layout.points.find((point) => point.node.id === edge.to);
										if (from === void 0 || to === void 0) return null;
										const on = focus !== null && (edge.from === focus || edge.to === focus);
										const path = layout.narrow ? narrowPathBetween(from, to, layout.points, width, layout.cardW, layout.cardH, edgeIndex) : pathBetween({
											...from,
											y: from.y + layout.cardH
										}, {
											...to,
											y: to.y
										});
										return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("g", {
											className: on ? "gemini-link-on" : void 0,
											children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("path", {
												d: path,
												className: "gemini-link" + (edge.running ? " gemini-link-live" : ""),
												stroke: hueOf(to.node)
											})
										}, `${edge.from}-${edge.to}`);
									})
								}),
								layout.points.map(({ node, x, y }) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AgentNodeCard, {
									node,
									x,
									y,
									width: layout.cardW,
									compact,
									hovered: hovered === node.id,
									connected: linked.has(node.id),
									onHover: setHovered,
									onOpen
								}, node.id)),
								rootStyle === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "gemini-pollux-tasks-anchor",
									style: rootStyle,
									children: hasTasks ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(PolluxTaskList, {
										content: forest.taskList,
										compact,
										onHeightChange: updateTaskListHeight,
										onEmpty: clearTaskListHeight
									}) : null
								})
							]
						})
					}),
					forest === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(LedgerSection, {
						forest,
						ledger,
						fallbackText: personalLedger
					})
				]
			});
		}
		function AgentNodeCard({ node, x, y, width, compact, hovered, connected, onHover, onOpen }) {
			const hue = hueOf(node);
			const stateColor = stateColorOf(node);
			const total = node.parts.reduce((sum, part) => sum + part.value, 0);
			const percent = node.percent ?? null;
			const meta = [compactDuration(node.durationMs), node.steps > 0 ? `${node.steps} 步` : ""].filter(Boolean).join(" · ");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: `gemini-node gemini-node-${node.runtimeState}` + (compact ? " gemini-node-compact" : "") + (node.current ? " gemini-node-current" : "") + (hovered ? " gemini-node-hover" : "") + (connected ? " gemini-node-connected" : ""),
				style: {
					left: x - width / 2,
					top: y,
					width,
					height: compact ? COMPACT_H : CARD_H,
					"--gemini-hue": hue,
					"--gemini-state-color": stateColor
				},
				role: "button",
				tabIndex: 0,
				"aria-label": `${node.label}${node.current ? "，当前会话" : ""}`,
				onClick: () => {
					if (!node.current) onOpen?.(node.id);
				},
				onKeyDown: (event) => {
					if ((event.key === "Enter" || event.key === " ") && !node.current) {
						event.preventDefault();
						onOpen?.(node.id);
					}
				},
				onMouseEnter: () => onHover(node.id),
				onMouseLeave: () => onHover(null),
				onFocus: () => onHover(node.id),
				onBlur: () => onHover(null),
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-node-head",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "gemini-avatar",
								style: {
									background: `color-mix(in srgb, ${hue} 16%, transparent)`,
									color: hue
								},
								children: initialsOf(node.label)
							}),
							node.running || node.completed ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.StateDot, {
								state: node.running ? "ongoing" : "done",
								size: 10
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "gemini-node-label",
								title: node.label,
								children: node.label
							}),
							node.current ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "gemini-self",
								children: "当前"
							}) : null
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-node-metric",
						children: [
							/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: node.tokens > 0 ? compactNumber(node.tokens) : "—" }),
							node.billed > 0 ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "gemini-node-billed",
								children: [compactNumber(node.billed), " billed"]
							}) : null,
							/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
								className: "gemini-node-ledger",
								children: ["账本 ", ledgerLabelOf(node.ledgerBalance)]
							})
						]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
						className: "gemini-bar",
						"aria-label": "上下文构成",
						children: total > 0 ? node.parts.map((part) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", { style: {
							background: part.color,
							width: `${percent === null ? 0 : part.value / total * percent}%`
						} }, part.key)) : percent !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("i", {
							className: "gemini-bar-fill",
							style: { width: `${percent}%` }
						}) : null
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-node-meta",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: meta || "尚无运行记录" }), percent !== null ? /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("strong", { children: [percent, "%"] }) : null]
					})
				]
			});
		}
		// src/client/agent-network/status.ts
		function sessionStatusOf(waitingUser, running) {
			if (waitingUser) return "waiting-user";
			return running ? "working" : "idle";
		}
		// src/client/agent-network/session-status.tsx
		function iconOf(status) {
			switch (status) {
				case "working": return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLoadingOutlineRegular, {
					size: 13,
					className: "gemini-session-status-spin"
				});
				case "waiting-user": return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconUserOutlineRegular, { size: 13 });
				default: return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconPauseOutlineRegular, { size: 12 });
			}
		}
		function labelOf(status) {
			switch (status) {
				case "working": return "working";
				case "waiting-user": return "waiting user";
				default: return "idle";
			}
		}
		function SessionStatusAction({ sessionId, enabled = true }) {
			const live = useAgentNetworkLiveState(sessionId, enabled);
			if (live === null) return null;
			const running = Object.values(live.agents).some((agent) => agent.running);
			const status = sessionStatusOf(live.waitingUser, running);
			const label = labelOf(status);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "gemini-session-status gemini-session-status-" + status,
				title: label,
				"aria-label": label,
				children: [iconOf(status), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", { children: label })]
			});
		}
		// src/client/agent-network/style.ts
		const AGENT_NETWORK_STYLE_ID = "dsh-gemini-team/agent-network.css";
		const agentNetworkStyles = String.raw`
.gemini-assistant-display {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  margin: 12px 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.gemini-castor-report {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  margin: 12px 0;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}
.gemini-castor-report-title {
  margin-bottom: 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 600;
}
.gemini-actual-context {
  display: inline-flex;
  align-items: center;
  gap: 3px;
  flex: none;
  height: 28px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-variant-numeric: tabular-nums;
  line-height: 1;
  white-space: nowrap;
}
.gemini-actual-context strong {
  color: var(--dsw-alias-label-primary);
  font-weight: 550;
}
.gemini-cache-guard-frame {
  box-sizing: border-box;
  display: flex;
  justify-content: center;
  padding: 6px calc(var(--dsh-composer-side-clearance) + 16px) 10px;
}
.gemini-cache-guard-card {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  width: 100%;
  max-width: var(--dsh-chat-content-width);
  min-width: 0;
  padding: 20px 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-xl);
  background: var(--dsw-specific-input-major, var(--dsw-alias-bg-layer-1));
  box-shadow: var(--dsw-elevation-panel);
  color: var(--dsw-alias-label-primary);
}
.gemini-cache-guard-header {
  display: flex;
  flex-direction: column;
  gap: 5px;
  padding: 0 24px;
}
.gemini-cache-guard-eyebrow {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
  line-height: 16px;
}
.gemini-cache-guard-title {
  margin: 0;
  font-size: 16px;
  font-weight: 550;
  line-height: 24px;
  overflow-wrap: anywhere;
}
.gemini-cache-guard-options {
  display: flex;
  flex-direction: column;
  gap: 2px;
  margin-top: 8px;
  padding: 4px 12px;
}
.gemini-cache-guard-option-row {
  border: 1px solid transparent;
  border-radius: var(--dsw-radius-md);
}
.gemini-cache-guard-option-row:hover,
.gemini-cache-guard-option-row[data-selected="true"] {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-cache-guard-option-row[data-selected="true"] {
  border-color: var(--dsw-alias-border-l2);
}
.gemini-cache-guard-option {
  box-sizing: border-box;
  display: flex;
  align-items: flex-start;
  gap: 8px;
  width: 100%;
  min-height: 40px;
  padding: 8px 12px 8px 8px;
  border: none;
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.gemini-cache-guard-option:disabled {
  cursor: default;
  opacity: .6;
}
.gemini-cache-guard-option-number {
  display: grid;
  place-items: center;
  flex: 0 0 20px;
  width: 20px;
  height: 20px;
  margin-top: 2px;
  border-radius: var(--dsw-radius-xs);
  background: var(--dsw-alias-bg-module-platform);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 500;
  line-height: 18px;
}
.gemini-cache-guard-option-copy {
  display: flex;
  flex: 1;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 2px 8px;
  min-width: 0;
}
.gemini-cache-guard-option-label {
  font-size: 14px;
  font-weight: 550;
  line-height: 24px;
}
.gemini-cache-guard-option-description {
  color: var(--dsw-alias-label-tertiary);
  font-size: 13px;
  line-height: 22px;
  overflow-wrap: anywhere;
}
.gemini-cache-guard-footer {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  margin-top: 12px;
  padding: 0 19px 0 19px;
}
.gemini-cache-guard-progress {
  flex: none;
  padding: 0 4px;
  color: var(--dsw-alias-label-secondary);
  font-size: 14px;
  font-weight: 500;
  line-height: 24px;
  white-space: nowrap;
}
.gemini-cache-guard-feedback {
  flex: 1;
  min-width: 0;
  min-height: 16px;
  color: var(--dsw-alias-state-error-primary, var(--color-red-500));
  font-size: 11px;
  line-height: 16px;
  text-align: right;
  overflow-wrap: anywhere;
}
.gemini-cache-guard-actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 12px;
}
.gemini-cache-guard-action {
  box-sizing: border-box;
  flex: none;
  width: auto;
  height: 32px;
  padding: 0 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 14px;
  white-space: nowrap;
  cursor: pointer;
}
.gemini-cache-guard-action:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-cache-guard-action:disabled {
  cursor: default;
  opacity: .45;
}
.gemini-cache-guard-action-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
  color: var(--dsw-alias-label-primary-foreground, #fff);
}
.gemini-cache-guard-action-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-label-primary));
  filter: brightness(1.06);
}
@media (width <= 720px) {
  .gemini-cache-guard-frame {
    padding: 6px 12px 10px;
  }
  .gemini-cache-guard-card {
    padding-top: 14px;
  }
  .gemini-cache-guard-header {
    padding: 0 16px;
  }
  .gemini-cache-guard-footer {
    align-items: flex-end;
    padding: 0 12px;
  }
}
.gemini-prompt-view {
  box-sizing: border-box;
  display: flex;
  flex: 1;
  flex-direction: column;
  gap: 12px;
  width: min(100%, 980px);
  min-height: 100%;
  margin: 0 auto;
  padding: 20px 24px 28px;
  color: var(--dsw-alias-label-primary);
}
.gemini-prompt-state {
  align-items: center;
  justify-content: center;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
}
.gemini-prompt-toolbar,
.gemini-prompt-title,
.gemini-prompt-footer {
  display: flex;
  align-items: center;
}
.gemini-prompt-toolbar {
  justify-content: space-between;
  gap: 12px;
}
.gemini-prompt-title {
  gap: 8px;
  min-width: 0;
}
.gemini-prompt-title strong {
  font-size: 14px;
  font-weight: 600;
}
.gemini-prompt-title span,
.gemini-prompt-count {
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.gemini-prompt-title span[data-customized="true"] {
  color: var(--dsw-alias-state-business-primary, var(--dsw-alias-brand-primary));
}
.gemini-prompt-editor {
  box-sizing: border-box;
  flex: 1;
  width: 100%;
  min-height: 360px;
  resize: vertical;
  padding: 14px 16px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  outline: none;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: 13px/1.65 ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace;
  tab-size: 2;
}
.gemini-prompt-editor:focus {
  border-color: var(--dsw-alias-brand-primary);
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-brand-primary) 16%, transparent);
}
.gemini-prompt-editor:disabled {
  opacity: .65;
}
.gemini-prompt-footer {
  gap: 8px;
  min-height: 30px;
}
.gemini-prompt-actions {
  display: flex;
  flex: none;
  align-items: center;
  justify-content: flex-end;
  gap: 8px;
}
.gemini-prompt-feedback {
  flex: 1;
  min-width: 0;
  min-height: 18px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}
.gemini-prompt-feedback[role="alert"] {
  color: var(--dsw-alias-state-error-primary, var(--color-red-500));
}
.gemini-prompt-button {
  box-sizing: border-box;
  flex: none;
  width: auto;
  height: 30px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  cursor: pointer;
}
.gemini-prompt-button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-prompt-button[aria-pressed="true"] {
  border-color: var(--dsw-alias-brand-primary);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary) 10%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-brand-primary);
}
.gemini-prompt-button:disabled {
  cursor: default;
  opacity: .45;
}
.gemini-prompt-button-primary {
  border-color: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  color: var(--dsw-alias-label-primary-foreground, #fff);
}
.gemini-prompt-button-primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary));
  filter: brightness(1.06);
}
.gemini-recovery-button {
  display: grid;
  place-items: center;
  flex: none;
  order: -1;
  width: 28px;
  height: 28px;
  padding: 0;
  border: none;
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  cursor: pointer;
}
.gemini-recovery-button:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}
.gemini-recovery-button:disabled {
  cursor: default;
  opacity: .55;
}
.gemini-recovery-spin {
  animation: gemini-session-status-spin 1.2s linear infinite;
}
.gemini-recovery-hint {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 13px;
  line-height: 1.55;
}
.gemini-recovery-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 13px;
  line-height: 1.55;
}
.gemini-session-status {
  display: inline-flex;
  align-items: center;
  gap: 5px;
  box-sizing: border-box;
  height: 24px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  font-weight: 550;
  line-height: 1;
  white-space: nowrap;
}
.gemini-session-status-working {
  color: #4f7cff;
  border-color: #4f7cff6b;
  background: #4f7cff12;
}
.gemini-session-status-waiting-user {
  color: #d48a14;
  border-color: #d48a146b;
  background: #d48a1412;
}
.gemini-session-status-idle {
  color: var(--dsw-alias-label-tertiary);
}
.gemini-session-status-spin {
  animation: gemini-session-status-spin 1.2s linear infinite;
}
@keyframes gemini-session-status-spin {
  to { transform: rotate(360deg); }
}
.gemini-ledger-section {
  margin-top: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--dsw-alias-border-l2);
}
.gemini-ledger-view { box-sizing: border-box; padding: 12px; min-width: 0; }
.gemini-ledger-view .gemini-ledger-panel { margin-top: 0; }
.gemini-ledger-tabs { display: flex; gap: 6px; margin-bottom: 8px; }
.gemini-ledger-tabs button {
  border: 1px solid var(--dsw-alias-border-l2); border-radius: 5px; padding: 3px 8px;
  background: transparent; color: inherit; font: inherit; font-size: 11px; cursor: pointer;
}
.gemini-ledger-tabs button[aria-selected="true"] { background: var(--dsw-alias-bg-layer-2); }
.gemini-ledger-tabs button:disabled { cursor: default; opacity: .7; }
.gemini-ledger-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.gemini-ledger-heading h3 { margin: 0; font-size: 12px; }
.gemini-ledger-heading span { color: var(--dsw-alias-label-secondary); font-size: 10px; }
.gemini-ledger-card { border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; padding: 8px; margin-top: 8px; }
.gemini-ledger-card-head { display: flex; justify-content: space-between; gap: 8px; font-size: 11px; }
.gemini-ledger-meta, .gemini-ledger-guidance, .gemini-ledger-empty, .gemini-ledger-missing {
  color: var(--dsw-alias-label-secondary); font-size: 10px; margin-top: 4px;
}
.gemini-ledger-body { margin-top: 6px; font-size: 11px; line-height: 1.45; overflow-wrap: anywhere; }
.gemini-ledger-body > pre, .gemini-ledger-body pre { white-space: pre-wrap; overflow-wrap: anywhere; }
.gemini-ledger-corrections { margin-top: 8px; padding-left: 8px; border-left: 2px solid var(--dsw-alias-border-l2); }
.gemini-ledger-corrections-title, .gemini-ledger-correction-meta { color: var(--dsw-alias-label-secondary); font-size: 10px; }
.gemini-ledger-correction { margin-top: 5px; font-size: 10px; overflow-wrap: anywhere; }
.gemini-ledger-text { margin-top: 8px; font-size: 10px; }
.gemini-ledger-text pre { white-space: pre-wrap; overflow-wrap: anywhere; max-height: 180px; overflow: auto; }
.gemini-ledger-all { margin-top: 10px; }
.gemini-ledger-all-title { font-size: 11px; font-weight: 600; }

@media (prefers-reduced-motion: reduce) {
  .gemini-session-status-spin {
    animation: none;
  }
}
.gemini-panel {
  box-sizing: border-box;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  padding: 8px;
  display: flex;
  flex-direction: column;
  overflow: hidden;
}
.gemini-card {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  padding: 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
}
.gemini-panel > .gemini-card {
  flex: 1 1 auto;
  min-height: 0;
}
.gemini-card-unframed {
  display: flex;
  flex-direction: column;
  min-height: 0;
  padding: 0;
  border: 0;
  border-radius: 0;
  background: transparent;
}
.gemini-card-unframed.gemini-network-running {
  background: linear-gradient(180deg, color-mix(in srgb, #4f7cff 9%, transparent), transparent 38%);
}
.gemini-card-unframed.gemini-network-waiting {
  background: linear-gradient(180deg, color-mix(in srgb, #8d68d8 8%, transparent), transparent 38%);
}
.gemini-pollux-tasks {
  box-sizing: border-box;
  flex: none;
  max-height: 280px;
  min-width: 0;
  margin: 0;
  padding: 10px 12px 11px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  line-height: 1.5;
  box-shadow: 0 3px 12px color-mix(in srgb, var(--color-neutral-500) 12%, transparent);
}
.gemini-pollux-tasks-compact {
  max-height: 218px;
  padding: 7px 10px 8px;
}
.gemini-pollux-tasks-anchor {
  position: absolute;
  box-sizing: border-box;
  z-index: 2;
  pointer-events: none;
}
.gemini-pollux-tasks-anchor > * {
  pointer-events: auto;
}
.gemini-pollux-tasks-title {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-bottom: 7px;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  font-weight: 700;
  letter-spacing: 0;
}
.gemini-pollux-tasks-count {
  margin-left: auto;
  padding: 2px 7px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-weight: 600;
  font-variant-numeric: tabular-nums;
}
.gemini-pollux-tasks-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  overflow-wrap: anywhere;
}
.gemini-pollux-task {
  min-width: 0;
  padding: 6px 9px;
  border-left: 2px solid var(--dsw-alias-border-l1);
  border-radius: 0 5px 5px 0;
  background: color-mix(in srgb, var(--dsw-alias-bg-layer-1) 90%, transparent);
  color: var(--dsw-alias-label-secondary);
}
.gemini-pollux-task-active {
  border-left-color: #4f7cff;
  background: color-mix(in srgb, #4f7cff 12%, var(--dsw-alias-bg-layer-1));
  color: var(--dsw-alias-label-primary);
}
.gemini-pollux-task-title {
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 650;
  line-height: 1.4;
}
.gemini-pollux-task-note {
  margin-top: 3px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.45;
  white-space: pre-wrap;
}
.gemini-pollux-task-active .gemini-pollux-task-title {
  color: #3167e8;
}
.gemini-pollux-task-active .gemini-pollux-task-note {
  color: color-mix(in srgb, var(--dsw-alias-label-primary) 80%, transparent);
}
.gemini-card-unframed .gemini-stage {
  flex: 1 1 auto;
  min-height: 0;
  max-height: none;
  overflow-x: hidden;
  overflow-y: auto;
}
.gemini-card-unframed .gemini-canvas {
  min-width: 0;
}
.gemini-card-title {
  display: flex;
  align-items: baseline;
  flex-wrap: wrap;
  gap: 6px 10px;
  min-width: 0;
  margin-bottom: 10px;
}
.gemini-card-title-text {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: none;
  font-size: 13px;
  font-weight: 650;
}
.gemini-card-sub {
  min-width: 0;
  flex: 1 1 160px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.4;
}
.gemini-model-row,
.gemini-model-list-title {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.gemini-model-row {
  flex-wrap: wrap;
  margin: -2px 0 10px;
}
.gemini-model-caption,
.gemini-model-list-title > span {
  flex: none;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
}
.gemini-model-current,
.gemini-model-list-title > button {
  min-width: 0;
  padding: 3px 7px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 6px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 11px;
  cursor: pointer;
}
.gemini-model-current {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gemini-model-current:disabled,
.gemini-model-option:disabled {
  opacity: .55;
  cursor: default;
}
.gemini-model-current:hover:not(:disabled),
.gemini-model-list-title > button:hover,
.gemini-model-option:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}
.gemini-model-list {
  max-height: 210px;
  margin: -2px 0 10px;
  overflow: auto;
  padding: 6px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1);
}
.gemini-model-list-title {
  justify-content: space-between;
  margin-bottom: 4px;
}
.gemini-model-option {
  display: block;
  width: 100%;
  padding: 6px 7px;
  overflow: hidden;
  border: 0;
  border-radius: 5px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  text-align: left;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: pointer;
}
.gemini-model-option[data-selected='true'] {
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4f7cff) 10%, transparent);
  color: var(--dsw-alias-brand-primary, #4f7cff);
}
.gemini-model-failure {
  flex-basis: 100%;
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  line-height: 1.45;
}
.gemini-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  margin-bottom: 8px;
}
.gemini-chip {
  display: inline-flex;
  align-items: center;
  min-height: 22px;
  padding: 2px 8px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  white-space: nowrap;
}
.gemini-chip-on {
  color: var(--dsw-alias-state-success-primary);
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent);
}
.gemini-chip.gemini-chip-working {
  color: #4f7cff;
  border-color: #4f7cff6b;
  background: #4f7cff12;
}
.gemini-chip.gemini-chip-waiting-user {
  color: #d48a14;
  border-color: #d48a146b;
  background: #d48a1412;
}
.gemini-toggle {
  cursor: pointer;
  font: inherit;
  color: var(--dsw-alias-brand-primary, var(--color-blue-500));
}
.gemini-toggle:hover {
  border-color: var(--dsw-alias-brand-primary, var(--color-blue-500));
}
.gemini-legend {
  display: flex;
  flex-wrap: wrap;
  gap: 5px 12px;
  margin: 0 0 10px;
  color: var(--dsw-alias-label-secondary);
  font-size: 10.5px;
}
.gemini-legend > span {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  white-space: nowrap;
}
.gemini-legend i {
  width: 8px;
  height: 8px;
  border-radius: 2px;
}
.gemini-legend .gemini-free {
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 18%, transparent);
}
.gemini-legend .gemini-edge {
  width: 14px;
  height: 0;
  border-radius: 0;
  border-top: 2px dashed var(--dsw-alias-label-secondary);
}
.gemini-stage {
  max-height: 560px;
  overflow: auto;
  overscroll-behavior-x: contain;
  overflow-x: hidden;
}
.gemini-stage-all {
  max-height: none;
}
.gemini-canvas {
  position: relative;
  min-height: 140px;
  margin: 0 auto;
}
.gemini-links {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.gemini-link {
  fill: none;
  stroke-linecap: round;
  stroke-linejoin: round;
  stroke-width: 1.5px;
  stroke-opacity: .42;
  transition: stroke-opacity .2s ease, filter .2s ease;
}
.gemini-link-live {
  stroke-width: 2px;
  stroke-opacity: .82;
  stroke-dasharray: 4 5;
  animation: gemini-dash 1.1s linear infinite;
}
.gemini-focus .gemini-link {
  stroke-opacity: .1;
}
.gemini-focus .gemini-link-on .gemini-link {
  stroke-opacity: .95;
}
.gemini-node {
  position: absolute;
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  padding: 7px 9px;
  border: 0.5px solid var(--dsw-alias-border-l3, var(--dsw-alias-border-l2));
  border-top: 2px solid var(--gemini-state-color);
  border-radius: 10px;
  background:
    linear-gradient(118deg,
      color-mix(in srgb, var(--gemini-state-color) 9%, transparent),
      transparent 52%,
      color-mix(in srgb, var(--gemini-state-color) 10%, transparent)),
    color-mix(in srgb, var(--dsw-alias-bg-layer-2) 65%, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 1px 2px color-mix(in srgb, var(--color-neutral-500) 10%, transparent);
  color: var(--dsw-alias-label-primary);
  outline: none;
  cursor: pointer;
  transition: opacity .2s ease, transform .2s ease, border-color .2s ease, box-shadow .2s ease, background .2s ease;
}
.gemini-node:hover, .gemini-node:focus-visible, .gemini-node-hover {
  border-color: color-mix(in srgb, var(--gemini-state-color) 28%, var(--dsw-alias-border-l2));
  border-top-color: var(--gemini-state-color);
  background:
    linear-gradient(118deg,
      color-mix(in srgb, var(--gemini-state-color) 12%, transparent),
      transparent 52%,
      color-mix(in srgb, var(--gemini-state-color) 13%, transparent)),
    color-mix(in srgb, var(--dsw-alias-bg-layer-2) 55%, var(--dsw-alias-bg-layer-1));
  box-shadow: 0 2px 10px color-mix(in srgb, var(--color-neutral-500) 18%, transparent);
  transform: translateY(-1px);
}
.gemini-node-compact {
  padding: 5px 7px;
  border-radius: 8px;
}
.gemini-node:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, var(--color-blue-500));
  outline-offset: 1px;
}
.gemini-focus .gemini-node:not(.gemini-node-connected) {
  opacity: .45;
}
.gemini-node-current {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, var(--color-blue-500)) 55%, var(--dsw-alias-border-l2));
  border-top-color: var(--gemini-state-color);
}
.gemini-node-head {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}
.gemini-avatar {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  flex: none;
  width: 22px;
  height: 22px;
  border-radius: 7px;
  font-size: 9px;
  font-weight: 700;
}
.gemini-node-label {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 11.5px;
  font-weight: 650;
  line-height: 1.35;
}
.gemini-self {
  flex: none;
  padding: 0 5px;
  border: 1px solid var(--dsw-alias-border-l1);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 9px;
  line-height: 1.6;
}
.gemini-node-metric {
  display: flex;
  align-items: baseline;
  gap: 6px;
  margin-top: 4px;
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}
.gemini-node-billed {
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
}
.gemini-node-ledger {
  margin-left: auto;
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}
.gemini-bar {
  display: flex;
  height: 6px;
  margin-top: 7px;
  overflow: hidden;
  border-radius: 4px;
  background: color-mix(in srgb, var(--dsw-alias-label-secondary) 16%, transparent);
}
.gemini-bar i {
  display: block;
  height: 100%;
  min-width: 1px;
}
.gemini-node-meta {
  display: flex;
  justify-content: space-between;
  align-items: baseline;
  gap: 6px;
  margin-top: auto;
  padding-top: 5px;
  color: var(--dsw-alias-label-secondary);
  font-size: 10px;
  font-variant-numeric: tabular-nums;
}
.gemini-node-meta span {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.gemini-empty, .gemini-error {
  padding: 18px 8px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 1.5;
  text-align: center;
}
.gemini-error {
  color: var(--dsw-alias-state-error-primary, var(--color-red-500));
}
@keyframes gemini-dash {
  to { stroke-dashoffset: -18; }
}
@media (prefers-reduced-motion: reduce) {
  .gemini-link-live {
    animation: none;
  }
  .gemini-node {
    transition: none;
  }
}
`;
		const CACHE_GUARD_LABEL_COMPACT = "先压缩";
		const CACHE_GUARD_LABEL_SKIP = "跳过";
		const RESTORE_MARKER = "<!-- dsh-gemini-team:cache-guard:";
		const RESTORE_SUFFIX = " -->";
		function parseCacheGuardDetail(detail) {
			if (detail === void 0 || detail === "") throw new Error("缓存检查提示缺少输入还原信息");
			const markerIndex = detail.indexOf(RESTORE_MARKER);
			if (markerIndex < 0) throw new Error("缓存检查提示缺少输入还原信息");
			const payloadStart = markerIndex + 33;
			const payloadEnd = detail.indexOf(RESTORE_SUFFIX, payloadStart);
			if (payloadEnd < 0) throw new Error("缓存检查提示的输入还原信息不完整");
			let payload;
			try {
				payload = JSON.parse(detail.slice(payloadStart, payloadEnd));
			} catch (error) {
				throw new Error("缓存检查提示的输入还原信息无法解析", { cause: error });
			}
			if (payload === null || typeof payload !== "object" || Array.isArray(payload)) throw new Error("缓存检查提示的输入还原信息格式无效");
			const restoreText = payload.restoreText;
			if (typeof restoreText !== "string") throw new Error("缓存检查提示缺少待还原的输入文字");
			return restoreText;
		}
		// src/client/cache-guard.tsx
		function recordOf$2(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function isCacheGuardPendingQuestion(value) {
			const pending = recordOf$2(value);
			if (pending === null || typeof pending.answer !== "function" || !Array.isArray(pending.questions)) return false;
			if (pending.questions.length !== 1) return false;
			const question = recordOf$2(pending.questions[0]);
			return question !== null && question.id === "pollux-cache-prefix" && typeof question.question === "string";
		}
		function cacheGuardQuestionOf(pending) {
			const question = pending.questions[0];
			if (question === void 0) throw new Error("缓存检查提示缺少问题内容");
			return question;
		}
		function errorText$1(reason) {
			return reason instanceof Error ? reason.message : String(reason);
		}
		async function skipCacheGuardQuestion(pending) {
			const question = cacheGuardQuestionOf(pending);
			await pending.answer({ answers: [{
				id: question.id,
				selected: []
			}] });
		}
		async function submitCacheGuardQuestion(pending, selected, inputActions) {
			const question = cacheGuardQuestionOf(pending);
			if (selected === "停止任务") {
				const restoreText = parseCacheGuardDetail(question.detail);
				if (restoreText !== "") inputActions.setDraft(restoreText);
			}
			await pending.answer({ answers: [{
				id: question.id,
				selected: [selected]
			}] });
		}
		function CacheGuardPromptPanel({ pending, inputActions }) {
			const [selected, setSelected] = (0, react.useState)(CACHE_GUARD_LABEL_COMPACT);
			const [busy, setBusy] = (0, react.useState)(null);
			const [error, setError] = (0, react.useState)(null);
			const question = cacheGuardQuestionOf(pending);
			const options = question.options ?? [];
			const skip = () => {
				if (busy !== null) return;
				setBusy("skip");
				setError(null);
				skipCacheGuardQuestion(pending).catch((reason) => {
					setBusy(null);
					setError(errorText$1(reason));
				});
			};
			const submit = () => {
				if (busy !== null || selected === null) return;
				setBusy("submit");
				setError(null);
				submitCacheGuardQuestion(pending, selected, inputActions).catch((reason) => {
					setBusy(null);
					setError(errorText$1(reason));
				});
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-cache-guard-frame",
				"data-cache-guard-key": pending.key ?? question.id,
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
					className: "gemini-cache-guard-card",
					"aria-label": question.header ?? "缓存可能失效",
					children: [
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("header", {
							className: "gemini-cache-guard-header",
							children: [question.header === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								className: "gemini-cache-guard-eyebrow",
								children: question.header
							}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("h2", {
								className: "gemini-cache-guard-title",
								children: question.question
							})]
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "gemini-cache-guard-options",
							role: "radiogroup",
							"aria-label": question.question,
							children: options.map((option, index) => {
								const checked = selected === option.label;
								return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "gemini-cache-guard-option-row",
									"data-selected": checked ? "true" : void 0,
									children: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("button", {
										type: "button",
										role: "radio",
										"aria-checked": checked,
										className: "gemini-cache-guard-option",
										disabled: busy !== null,
										onClick: () => {
											setSelected(option.label);
											setError(null);
										},
										children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
											className: "gemini-cache-guard-option-number",
											"aria-hidden": true,
											children: index + 1
										}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
											className: "gemini-cache-guard-option-copy",
											children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "gemini-cache-guard-option-label",
												children: option.label
											}), option.description === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
												className: "gemini-cache-guard-option-description",
												children: option.description
											})]
										})]
									})
								}, option.label);
							})
						}),
						/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("footer", {
							className: "gemini-cache-guard-footer",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
									className: "gemini-cache-guard-progress",
									children: "1 / 1"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
									className: "gemini-cache-guard-feedback",
									role: error === null ? "status" : "alert",
									"aria-live": "polite",
									children: error
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
									className: "gemini-cache-guard-actions",
									children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "gemini-cache-guard-action",
										disabled: busy !== null,
										onClick: skip,
										children: busy === "skip" ? "正在跳过…" : CACHE_GUARD_LABEL_SKIP
									}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
										type: "button",
										className: "gemini-cache-guard-action gemini-cache-guard-action-primary",
										disabled: busy !== null || selected === null,
										onClick: submit,
										children: busy === "submit" ? "提交中…" : "提交"
									})]
								})
							]
						})
					]
				})
			});
		}
		// src/client/agent-network/castor-report.ts
		const header = /\bCastor (report-msg|report-close(?: \((result|failure)\))?)\n\n/;
		function parseCastorReportText(content) {
			const match = header.exec(content);
			if (match === null || match.index === void 0) return null;
			const text = content.slice(match.index + match[0].length).trim();
			if (text === "") return null;
			if (match[1] === "report-msg") return {
				kind: "report-msg",
				text
			};
			return {
				kind: "report-close",
				outcome: match[2],
				text
			};
		}
		// src/client/team-recovery.tsx
		const STATE_ROUTE = "api/dsh-gemini-team/state";
		const RESET_ROUTE = "api/dsh-gemini-team/reset";
		function recordOf$1(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function failureOf(value) {
			const error = recordOf$1(recordOf$1(value)?.error);
			return typeof error?.message === "string" ? error.message : "强制停止失败";
		}
		function useTeamSession(sessionId, enabled) {
			const [available, setAvailable] = (0, react.useState)(false);
			(0, react.useEffect)(() => {
				setAvailable(false);
				if (!enabled || sessionId === void 0 || sessionId === "") return void 0;
				const controller = new AbortController();
				let disposed = false;
				fetch(STATE_ROUTE, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({ sessionId }),
					signal: controller.signal
				}).then(async (response) => {
					const body = await response.json();
					if (!disposed) setAvailable(response.ok && recordOf$1(body)?.ok === true);
				}).catch((error) => {
					if (!disposed && !(error instanceof DOMException && error.name === "AbortError")) setAvailable(false);
				});
				return () => {
					disposed = true;
					controller.abort();
				};
			}, [enabled, sessionId]);
			return available;
		}
		function TeamRecoveryAction({ sessionId, enabled = true }) {
			const available = useTeamSession(sessionId, enabled);
			const [open, setOpen] = (0, react.useState)(false);
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			const [toast, setToast] = (0, react.useState)(null);
			if (!available || sessionId === void 0) return null;
			const close = () => {
				if (busy) return;
				setOpen(false);
				setError(null);
			};
			const recover = async () => {
				setBusy(true);
				setError(null);
				try {
					const response = await fetch(RESET_ROUTE, {
						method: "POST",
						headers: { "content-type": "application/json" },
						body: JSON.stringify({ sessionId })
					});
					const body = await response.json();
					if (!response.ok || recordOf$1(body)?.ok !== true) throw new Error(failureOf(body));
					setOpen(false);
					setToast((previous) => ({
						text: "团队已停止",
						seq: (previous?.seq ?? 0) + 1
					}));
				} catch (reason) {
					setError(reason instanceof Error ? reason.message : String(reason));
				} finally {
					setBusy(false);
				}
			};
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Tooltip, {
					label: "强制停止",
					side: "top",
					portal: true,
					children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
						type: "button",
						className: "gemini-recovery-button",
						"aria-label": "强制停止",
						disabled: busy,
						onClick: () => {
							setError(null);
							setOpen(true);
						},
						children: busy ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconLoadingOutlineRegular, {
							size: 14,
							className: "gemini-recovery-spin"
						}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.IconRefreshOutlineRegular, { size: 14 })
					})
				}),
				/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Modal, {
					open,
					onClose: close,
					title: "强制停止",
					closeLabel: "关闭",
					tone: "warning",
					description: "这会停止 Pollux 和 Castor 的运行中任务，取消等待中的提问，并清空团队账本。会话和历史记录会保留。",
					footer: /* @__PURE__ */ (0, react_jsx_runtime.jsxs)(react_jsx_runtime.Fragment, { children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
						variant: "outline",
						disabled: busy,
						onClick: close,
						children: "取消"
					}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Button, {
						variant: "primary",
						disabled: busy,
						onClick: () => {
							recover();
						},
						children: busy ? "正在停止" : "强制停止"
					})] }),
					children: error === null ? /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "gemini-recovery-hint",
						children: "停止后可以从当前会话继续发起新的团队工作。"
					}) : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("p", {
						className: "gemini-recovery-error",
						role: "alert",
						children: error
					})
				}),
				toast === null ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.Toast, {
					text: toast.text,
					tone: "success",
					onDone: () => {
						setToast(null);
					}
				}, toast.seq)
			] });
		}
		// src/client/role-prompt.tsx
		const ROLE_PROMPT_ROUTE = "api/dsh-gemini-team/role-prompt";
		const ROLE_PROMPT_DRAFT_PREFIX = "dsh.gemini-team.role-prompt.draft.";
		const ROLE_PROMPT_VIEW_ID = "gemini-team-role-prompt";
		const LEDGER_VIEW_ID = "gemini-team-ledger";
		function recordOf(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
		}
		function rolePromptValueOf(value) {
			const root = recordOf(value);
			if (root?.ok !== true) {
				const error = recordOf(root?.error);
				throw new Error(typeof error?.message === "string" ? error.message : "提示词请求失败");
			}
			const payload = recordOf(root.value);
			if (payload?.role !== "pollux" && payload?.role !== "castor" || typeof payload.prompt !== "string" || typeof payload.defaultPrompt !== "string" || typeof payload.customized !== "boolean") throw new Error("提示词响应格式无效");
			return {
				role: payload.role,
				prompt: payload.prompt,
				defaultPrompt: payload.defaultPrompt,
				customized: payload.customized
			};
		}
		async function jsonPost(body) {
			const response = await fetch(ROLE_PROMPT_ROUTE, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify(body)
			});
			const value = await response.json();
			if (!response.ok) {
				const error = recordOf(recordOf(value)?.error);
				throw new Error(typeof error?.message === "string" ? error.message : `提示词请求失败：${response.status}`);
			}
			return value;
		}
		function errorText(reason) {
			return reason instanceof Error ? reason.message : String(reason);
		}
		function rolePromptDraftKey(role) {
			return `${ROLE_PROMPT_DRAFT_PREFIX}${role}`;
		}
		function readRolePromptDraft(role) {
			try {
				return typeof localStorage === "undefined" ? null : localStorage.getItem(rolePromptDraftKey(role));
			} catch {
				return null;
			}
		}
		function writeRolePromptDraft(role, text) {
			try {
				if (typeof localStorage === "undefined") return "草稿存储不可用";
				localStorage.setItem(rolePromptDraftKey(role), text);
				return null;
			} catch (reason) {
				return `草稿保存失败：${errorText(reason)}`;
			}
		}
		function clearRolePromptDraft(role) {
			try {
				if (typeof localStorage !== "undefined") localStorage.removeItem(rolePromptDraftKey(role));
			} catch {}
		}
		function RolePromptView({ sessionId }) {
			const [value, setValue] = (0, react.useState)(null);
			const [draft, setDraft] = (0, react.useState)("");
			const [mode, setMode] = (0, react.useState)("current");
			const [loading, setLoading] = (0, react.useState)(true);
			const [busy, setBusy] = (0, react.useState)(false);
			const [error, setError] = (0, react.useState)(null);
			const [notice, setNotice] = (0, react.useState)(null);
			const [reload, setReload] = (0, react.useState)(0);
			(0, react.useEffect)(() => {
				let active = true;
				setValue(null);
				setDraft("");
				setMode("current");
				setLoading(true);
				setBusy(false);
				setError(null);
				setNotice(null);
				jsonPost({ sessionId }).then((response) => {
					if (!active) return;
					const next = rolePromptValueOf(response);
					const stored = readRolePromptDraft(next.role);
					setValue(next);
					setDraft(stored ?? next.prompt);
					setMode(stored !== null && stored !== next.prompt ? "draft" : "current");
					setLoading(false);
				}, (reason) => {
					if (!active) return;
					setError(errorText(reason));
					setLoading(false);
				});
				return () => {
					active = false;
				};
			}, [sessionId, reload]);
			const save = (prompt) => {
				if (busy || value === null) return;
				setBusy(true);
				setError(null);
				setNotice(null);
				jsonPost({
					sessionId,
					prompt
				}).then((response) => {
					const next = rolePromptValueOf(response);
					setValue(next);
					setDraft(next.prompt);
					setMode("current");
					clearRolePromptDraft(next.role);
					setNotice("已保存，所有双子会话下一 turn 生效");
				}, (reason) => {
					setError(errorText(reason));
				}).finally(() => {
					setBusy(false);
				});
			};
			if (loading) return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-prompt-view gemini-prompt-state",
				children: "正在读取提示词…"
			});
			if (value === null) return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-prompt-view gemini-prompt-state",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "gemini-prompt-feedback",
					role: "alert",
					children: error ?? "提示词不可用"
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
					type: "button",
					className: "gemini-prompt-button",
					onClick: () => {
						setReload((value) => value + 1);
					},
					children: "重试"
				})]
			});
			const roleName = value.role === "pollux" ? "Pollux" : "Castor";
			const displayed = mode === "default" ? value.defaultPrompt : mode === "current" ? value.prompt : draft;
			const status = mode === "draft" ? void 0 : mode === "default" ? "默认" : value.customized ? "已自定义" : "默认";
			const feedback = error ?? notice ?? "";
			const canSave = !busy && displayed !== value.prompt;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("section", {
				className: "gemini-prompt-view",
				"aria-label": `${roleName} 提示词`,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-prompt-toolbar",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "gemini-prompt-title",
							children: [/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("strong", { children: [roleName, " 提示词"] }), status === void 0 ? null : /* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
								"data-customized": mode === "current" && value.customized,
								children: status
							})]
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
							className: "gemini-prompt-count",
							children: [displayed.length, " 字符"]
						})]
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("textarea", {
						className: "gemini-prompt-editor",
						"aria-label": `${roleName} 提示词正文`,
						value: displayed,
						disabled: busy,
						spellCheck: false,
						onChange: (event) => {
							const next = event.target.value;
							setMode("draft");
							setDraft(next);
							setNotice(null);
							setError(writeRolePromptDraft(value.role, next));
						}
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
						className: "gemini-prompt-footer",
						children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
							className: "gemini-prompt-feedback",
							role: error === null ? "status" : "alert",
							children: feedback
						}), /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
							className: "gemini-prompt-actions",
							role: "group",
							"aria-label": "提示词来源",
							children: [
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "gemini-prompt-button",
									"aria-pressed": mode === "default",
									disabled: busy,
									onClick: () => {
										setMode("default");
										setNotice(null);
									},
									children: "默认"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "gemini-prompt-button",
									"aria-pressed": mode === "current",
									disabled: busy,
									onClick: () => {
										setMode("current");
										setNotice(null);
									},
									children: "当前"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "gemini-prompt-button",
									"aria-pressed": mode === "draft",
									disabled: busy,
									onClick: () => {
										setMode("draft");
										setNotice(null);
									},
									children: "草稿"
								}),
								/* @__PURE__ */ (0, react_jsx_runtime.jsx)("button", {
									type: "button",
									className: "gemini-prompt-button gemini-prompt-button-primary",
									disabled: !canSave,
									onClick: () => {
										save(displayed === value.defaultPrompt ? null : displayed);
									},
									children: busy ? "保存中…" : "保存"
								})
							]
						})]
					})
				]
			});
		}
		function visiblePreset(value) {
			return value === "pollux" || value === "castor";
		}
		function installRolePromptView(ctx) {
			const current = ctx.uiSession.adapter.current;
			let disposeView;
			let disposeLedger;
			let stopProjection;
			let subscribedProjection;
			const sync = () => {
				const binding = current.getSnapshot();
				const projection = binding.keyedHooks.projection?.("agentPreset");
				if (projection !== subscribedProjection) {
					stopProjection?.();
					stopProjection = void 0;
					subscribedProjection = projection;
					stopProjection = projection?.subscribe(sync);
				}
				const preset = projection?.getSnapshot();
				const visible = binding.key !== void 0 && visiblePreset(preset);
				if (visible && disposeView === void 0) disposeView = ctx.slots.inject("conversation.view", () => ctx.slots.register({
					name: "conversation.view",
					id: ROLE_PROMPT_VIEW_ID,
					order: 40,
					label: "提示词"
				}, RolePromptView));
				else if (!visible && disposeView !== void 0) {
					disposeView();
					disposeView = void 0;
				}
				if (visible && disposeLedger === void 0) disposeLedger = ctx.slots.inject("conversation.view", () => ctx.slots.register({
					name: "conversation.view",
					id: LEDGER_VIEW_ID,
					order: 41,
					label: "账本"
				}, LedgerPanel));
				else if (!visible && disposeLedger !== void 0) {
					disposeLedger();
					disposeLedger = void 0;
				}
			};
			const stopCurrent = current.subscribe(sync);
			sync();
			return () => {
				stopCurrent();
				stopProjection?.();
				disposeView?.();
				disposeLedger?.();
			};
		}
		// src/client/index.tsx
		const TAB_ID = "gemini-team-agent-network";
		const TAB_KIND = "gemini-team-agent-network";
		function userDisplayEvent(event) {
			if (typeof event !== "object" || event === null) return void 0;
			return event.type === "plugin:dsh-gemini-team/user-display" ? event : void 0;
		}
		const name = "gemini-team-agent-network";
		const inject = [
			"sessions",
			"slots",
			"sidebarRightTabs",
			"uiConversation",
			"uiSession"
		];
		const terminalDisplayDefinition = {
			kind: "gemini-team-display",
			target: "chat",
			match: (event) => {
				const display = userDisplayEvent(event);
				return display === void 0 ? null : {
					id: String(display.seq),
					role: "start"
				};
			},
			start: (_context, match) => {
				const event = userDisplayEvent(match.event);
				if (event === void 0) throw new Error("gemini-team-display start requires plugin:dsh-gemini-team/user-display");
				return {
					seq: event.seq,
					time: event.time,
					turn: event.data.turn,
					step: event.data.step,
					text: event.data.text
				};
			},
			update: (context) => context.state,
			buildViewNode: (context) => context.state === void 0 ? null : {
				key: context.key,
				kind: "gemini-team-display",
				id: context.id,
				target: "chat",
				anchorSeq: context.state.seq,
				location: context.start?.location ?? { kind: "unresolved" },
				visibility: "visible",
				groupTree: "turn",
				data: {
					turn: context.state.turn,
					step: context.state.step,
					time: context.state.time,
					text: context.state.text
				}
			}
		};
		function useMarkdownLabels(t) {
			return (0, react.useMemo)(() => ({
				code: {
					copyLabel: t?.("copy") ?? "复制",
					copiedLabel: t?.("copied") ?? "已复制",
					toolbarLabels: {
						codeLabel: t?.("codeBlock.title") ?? "代码",
						wrapLabel: t?.("codeBlock.wrap") ?? "自动换行",
						unwrapLabel: t?.("codeBlock.unwrap") ?? "取消自动换行"
					}
				},
				footnotes: t?.("markdown.footnotes") ?? "脚注"
			}), [t]);
		}
		function TerminalDisplayView({ node, t }) {
			const labels = useMarkdownLabels(t);
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-assistant-display",
				role: "article",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
					text: node.data.text,
					labels
				})
			});
		}
		const castorReportDefinition = {
			kind: "castor-report",
			target: "chat",
			match: (event) => {
				if (event.type !== "user/message" || event.surfaceOp !== "append" || event.data.source.kind !== "agent-message") return null;
				return parseCastorReportText(event.data.content.filter((block) => block.type === "text").map((block) => block.text).join("")) === null ? null : {
					id: String(event.data.id),
					role: "start",
					exclusive: true
				};
			},
			start: (_context, match) => {
				const event = match.event;
				if (event.type !== "user/message") throw new Error("castor-report start requires user/message");
				const report = parseCastorReportText(event.data.content.filter((block) => block.type === "text").map((block) => block.text).join(""));
				if (report === null) throw new Error("castor-report start requires a team report header");
				return {
					seq: event.seq,
					time: event.time,
					...report
				};
			},
			update: (context) => context.state,
			buildViewNode: (context) => context.state === void 0 ? null : {
				key: context.key,
				kind: "castor-report",
				id: context.id,
				target: "chat",
				anchorSeq: context.state.seq,
				location: context.start?.location ?? { kind: "unresolved" },
				visibility: "visible",
				groupTree: context.start?.location.kind === "step" && context.start.location.step.step === 1 ? "exchange" : "input",
				data: context.state
			}
		};
		function CastorReportView({ node, t }) {
			const labels = useMarkdownLabels(t);
			const title = node.data.kind === "report-msg" ? "Castor中间报告" : node.data.outcome === "failure" ? "Castor最终报告 · 未完成" : "Castor最终报告";
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("div", {
				className: "gemini-castor-report",
				role: "article",
				children: [/* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
					className: "gemini-castor-report-title",
					children: title
				}), /* @__PURE__ */ (0, react_jsx_runtime.jsx)(_deepseek_ai_dsh_client_ui_primitives.MarkdownText, {
					text: node.data.text,
					labels
				})]
			});
		}
		function compactTokens(value) {
			if (value < 1e3) return String(value);
			if (value < 1e6) return `${Math.round(value / 100) / 10}K`;
			return `${Math.round(value / 1e5) / 10}M`;
		}
		function ActualContextMeter({ useProjection }) {
			const preset = useProjection("agentPreset");
			const pressure = useProjection("contextPressure");
			const replayTokens = useProjection("geminiReplayContext") ?? 0;
			const pressureTokens = pressure?.pressureTokens;
			const usedTokens = pressureTokens === void 0 ? void 0 : pressureTokens + replayTokens;
			const contextWindow = pressure?.contextWindow;
			if (preset !== "pollux" || usedTokens === void 0 || contextWindow === void 0 || contextWindow <= 0) return null;
			const percent = Math.min(100, Math.round(usedTokens / contextWindow * 100));
			const title = `最近请求实际输入 ${usedTokens.toLocaleString()} / 上下文窗口 ${contextWindow.toLocaleString()} tokens`;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsxs)("span", {
				className: "gemini-actual-context",
				title,
				"aria-label": title,
				children: [
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("strong", { children: compactTokens(usedTokens) }),
					/* @__PURE__ */ (0, react_jsx_runtime.jsx)("span", {
						"aria-hidden": true,
						children: "·"
					}),
					/* @__PURE__ */ (0, react_jsx_runtime.jsxs)("strong", { children: [percent, "%"] })
				]
			});
		}
		function isGeminiPreset(preset) {
			return preset === "pollux" || preset === "castor";
		}
		function GeminiNetworkTab({ ctx, sessionId, useProjection }) {
			if (!isGeminiPreset(useProjection("agentPreset"))) return null;
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)("div", {
				className: "gemini-panel",
				children: /* @__PURE__ */ (0, react_jsx_runtime.jsx)(AgentNetworkPanel, {
					ctx,
					sessionId,
					compact: true
				})
			});
		}
		function GeminiSessionStatus({ sessionId, useProjection }) {
			const preset = useProjection("agentPreset");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(SessionStatusAction, {
				sessionId,
				enabled: isGeminiPreset(preset)
			});
		}
		function GeminiTeamRecovery({ sessionId, useProjection }) {
			const preset = useProjection("agentPreset");
			return /* @__PURE__ */ (0, react_jsx_runtime.jsx)(TeamRecoveryAction, {
				sessionId,
				enabled: isGeminiPreset(preset)
			});
		}
		function installStyles() {
			if (typeof document === "undefined") return () => void 0;
			const existing = document.querySelector(`style[data-plugin-css="${AGENT_NETWORK_STYLE_ID}"]`);
			if (existing !== null) {
				existing.textContent = agentNetworkStyles;
				return () => existing.remove();
			}
			const style = document.createElement("style");
			style.dataset.plugin = "dsh-gemini-team";
			style.dataset.pluginCss = AGENT_NETWORK_STYLE_ID;
			style.textContent = agentNetworkStyles;
			document.head.appendChild(style);
			return () => style.remove();
		}
		function apply(raw) {
			const ctx = raw;
			ctx.effect(installStyles, "gemini-team-agent-network: styles");
			ctx.effect(() => installRolePromptView(ctx), "gemini-team-role-prompt: view");
			ctx.effect(() => ctx.uiConversation.events.register(terminalDisplayDefinition), "gemini-team-terminal-display: node");
			ctx.effect(() => ctx.uiConversation.events.register(castorReportDefinition), "castor-report: node");
			ctx.effect(() => ctx.sidebarRightTabs.register({
				id: TAB_ID,
				kind: TAB_KIND,
				title: () => "双子网络",
				guide: [{
					id: TAB_ID,
					order: 41,
					title: () => "双子网络",
					description: () => "在聊天右侧观察 Pollux、Castor、上下文和运行状态。"
				}]
			}), "gemini-team-agent-network: tab type");
			ctx.effect(() => ctx.slots.inject("sidebar.right.pane.tab", () => ctx.slots.register({
				name: "sidebar.right.pane.tab",
				key: TAB_ID
			}, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GeminiNetworkTab, {
				ctx,
				sessionId: props.sessionId,
				useProjection: props.useProjection
			}))), "gemini-team-agent-network: tab body");
			ctx.effect(() => ctx.slots.inject("conversation.session.header.actions", () => ctx.slots.register({
				name: "conversation.session.header.actions",
				id: "gemini-team-session-status",
				order: 15
			}, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GeminiSessionStatus, {
				sessionId: props.sessionId,
				useProjection: props.useProjection
			}))), "gemini-team-agent-network: session header status");
			ctx.effect(() => ctx.slots.inject("conversation.input.right", () => ctx.slots.register({
				name: "conversation.input.right",
				id: "gemini-team-actual-context",
				order: -10
			}, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(ActualContextMeter, { useProjection: props.useProjection }))), "gemini-team-agent-network: actual context");
			ctx.effect(() => ctx.slots.inject("conversation.input.right", () => ctx.slots.register({
				name: "conversation.input.right",
				id: "gemini-team-recovery",
				order: 15
			}, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(GeminiTeamRecovery, {
				sessionId: props.sessionId,
				useProjection: props.useProjection
			}))), "gemini-team-agent-network: input recovery");
			ctx.effect(() => ctx.slots.inject("conversation.composer", () => ctx.slots.register({
				name: "conversation.composer",
				priority: -10,
				select: ({ pendingInteraction }) => isCacheGuardPendingQuestion(pendingInteraction) ? pendingInteraction : null
			}, (props) => /* @__PURE__ */ (0, react_jsx_runtime.jsx)(CacheGuardPromptPanel, {
				pending: props.matched,
				inputActions: props.inputActions
			}))), "gemini-team-cache-guard: composer");
			ctx.effect(() => ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({
				name: "conversation.chat.node",
				key: "gemini-team-display"
			}, TerminalDisplayView)), "gemini-team-terminal-display: renderer");
			ctx.effect(() => ctx.slots.inject("conversation.chat.node", () => ctx.slots.register({
				name: "conversation.chat.node",
				key: "castor-report"
			}, CastorReportView)), "castor-report: renderer");
		}
		exports.AgentNetworkCard = AgentNetworkCard;
		exports.apply = apply;
		exports.inject = inject;
		exports.name = name;
		return module.exports;
	}
});
