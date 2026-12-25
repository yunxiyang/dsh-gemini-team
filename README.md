# dsh-gemini-team

DeepSeek Harness 的双 Agent 团队插件。用户只与根 Agent **Pollux** 对话；**Castor** 是唯一的执行 Agent，负责调查、修改、测试和运行。

## 结构

```text
用户
└── Pollux（根 Session）
    └── Castor（continuable subagent Session）
```

- **Pollux**：面向用户，维护自然语言任务清单，判断是否直接回答或把工作交给 Castor。Pollux 的模型工具集固定为 13 个 Gemini 工具白名单（团队、任务清单、记忆召回与终止交互所需）；MCP 等任何额外注册的工具不会进入 Pollux 的模型声明或执行路径。
- **Castor**：拥有完整执行工具集，包括工作区读写、命令、测试、Skill、Job、Schedule 和 Web Fetch，并通过通知和最终报告工具向 Pollux 交付阶段检查点与最终结果。
- **团队账本**：记录 Pollux 与 Castor 之间的 `work`、`question` 和用户通道交互。Supervisor 定期检查未结清交互、恢复离线 Agent，并处理运行时或账本异常。
- **终止意图**：Pollux 每次结束 turn 都必须调用一个终止工具；缺失时通过 `agent/turn-stopping` 发起结构化恢复，避免 loop 静默结束。
- **等待用户**：`waiting_user` 结束当前 turn；等待期间 Castor 的消息会保留，收到真实用户输入后再恢复 Pollux。
- **上下文压缩**：Pollux 使用独立的两阶段压缩流程。先把 session log 按 48K～80K 分段并提炼候选记忆，再逐条与最近窗口内的历史记忆合并；记忆保存在 session 对应的 SQLite 中，`/compact` 和缓存前缀变化守卫共用这一流程。

> 特别说明：压缩耗时会比较长，可能超出 DSH 的硬上限。遇到中断后重新执行压缩即可；压缩按分片持久化，重新执行会从断点继续，不会重复压缩已经完成的内容。

完整设计见 [docs/design.md](docs/design.md)，概念说明见 [docs/cognition.md](docs/cognition.md)。

## 使用建议

- Pollux 建议使用能力较强的模型，例如 GPT Astra。
- Castor 建议优先使用速度很快的模型，例如官方 DeepSeek Flash。
- Pollux 有缓存预检；发现变动时会提示，按自己的习惯选择即可，没有副作用。
- 压缩的时间和成本都较高，fork 之前最好先压缩一次。

## 右侧栏与状态

插件在 DSH 中提供以下客户端界面：

- **双子网络**：显示 Pollux、Castor 的父子关系、运行状态、上下文占用和 Castor 模型选择。
- **会话状态**：在会话标题栏查看团队状态，并执行团队状态操作。
- **静默模式**：仅 Pollux 会话在输入框右侧显示独立开关。打开后，缓存前缀变化且有可压缩内容时自动先压缩并继续，不再弹出询问；不改变手动询问路径，也不持久化，插件重载后关闭。
- **实际上下文**：在输入框右侧显示最近一次请求的实际输入估算和上下文窗口占比。
- **提示词**：在 Pollux/Castor 会话的顶部页签查看和编辑角色提示词；支持在默认、当前和自动保存的草稿之间切换，保存后对所有双子会话全局生效。
- **恢复入口**：在输入框右侧提供团队停止/恢复操作。
- **Castor 报告**：将 Castor 的最终结果和失败报告渲染为对话节点。

## 召回调用日志

每次 `recall_memory` 调用结束时（成功、截断、失败或取消）都会在本地追加一行 JSONL 调用日志；不记录召回原文 `text`、切片/历史原文、提示词、模型原始响应或异常堆栈。

- **位置与保留**：`<DSH_HOME 或 ~/.dsh>/storages/gemini_team/recall_logs/YYYY-MM-DD.jsonl`，按本地自然日分文件，`timestamp` 为 UTC ISO 时间。目录默认 `0700`、文件 `0600`（在支持的平台）。日志是敏感本地数据，只保留在本机；每次写入时顺带清理过期文件，仅保留最近 30 个本地自然日（含当天），不删除其他文件、目录或软链接。
- **查找**：直接查看对应日期的 `.jsonl`，或用 `jq` 筛选，例如 `jq -c 'select(.success == false)' ~/.dsh/storages/gemini_team/recall_logs/*.jsonl`；若设置了 `DSH_HOME`，把 `~/.dsh` 替换成该目录。
- **字段**：公共字段为 `timestamp`、`sessionId`（Pollux 会话 ID）、`callId`（DSH 工具调用 ID，对应原会话的 `tool/call`、`tool/result`）、可选 `rootCallId`、`question`、`memories`（仅 `{ ref, content }`，保持传入值）、`durationMs`、`success`、`extraction`（`{ role: "castor", provider?, model?, calls }`：`role` 表示这是 Castor 的提取模型而非 Pollux，`calls` 是实际发起的提取调用次数）。成功时带 `result`（`tokenCount`、`truncated`、`stopReason`、`irrelevantRefs`、`unprocessedRefs`）；失败时带 `failure`（安全枚举 `stage` 与 `code`，如 `stage: "extract"` / `code: "extraction_failed"`、`stage: "parse"` / `code: "invalid_extraction_output"`、`stage: "cancel"` / `code: "cancelled"`），不写原始异常/堆栈。
- **记录时点与容错**：在调用结算时写入——成功返回前或失败原样抛出前；目录创建、写入或清理失败会被静默忽略，不改变召回结果、工具错误、提示词或压缩/状态语义。

## 要求

- Node.js `>= 24.9.0`
- pnpm `11.23.0`
- DSH `>= 0.3.0-rc.1 < 0.4.0`

## 开发

安装依赖并运行完整检查和构建：

```sh
pnpm install
pnpm test
pnpm typecheck
pnpm build
```

`pnpm check` 会依次运行类型检查和构建。构建产物位于 `lib/`，插件的 `package.json` 直接引用这些产物。

插件状态和 Pollux/Castor 全局提示词覆盖通过 DSH 的 `storage-domain` 保存，领域名为 `gemini_team`。Pollux 压缩记忆使用独立的 SQLite 文件，按 Session ID 存放在 DSH storage 目录中。

## 仓库范围

本仓库只用于维护和分发插件源码，不发布到 npm。

## 许可证

项目使用 Apache License 2.0。右侧「双子网络」的部分实现派生自 `dsh-context`，第三方说明见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)。
