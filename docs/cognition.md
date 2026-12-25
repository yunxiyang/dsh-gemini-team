# dsh-gemini-team

`dsh-gemini-team` 是运行在 DeepSeek Harness 上的双子 Agent 团队插件。用户只面对 Pollux；Castor 是 Pollux 的唯一执行 Agent。

## 角色

```text
用户
└── Pollux
    └── Castor
```

- **Pollux**：理解用户意图、判断授权、维护任务清单，并决定直接回答还是交给 Castor。Pollux 不直接执行工作区操作。
- **Castor**：使用完整工具集完成调查、修改、测试和运行。Castor 不向其他 Agent 转派工作，只向 Pollux 报告结果或请求决策。

## 交互

Pollux 与 Castor 之间只有三种交互：

- `work`：Pollux 发起工作，Castor 通过最终报告结清。
- `question`：一方提问，另一方回答。
- `user`：用户与 Pollux 的对话。

Castor 的 `notify_pollux` 用于发送可重复的中间通知，不改变账本；`report_pollux_result` 和 `report_pollux_failure` 用于结清当前 `work`。Pollux 的 `correct_castor` 用于向 Castor 发送方向纠正。账本新格式为开放的 `work`/`question` 保存正文、方向、创建时间与纠正记录；`personalLedger` 显示以当前角色为中心的开放正文、方向、等待关系、纠正与结清指引；`user` 不保存正文、不参与净额与唤醒。缺少正文的旧开放团队条目不可按新格式猜补或结清，必须先走既有显式恢复流程。

Pollux 每次结束 turn 都必须调用一个终止工具，明确结束目的。若 Pollux 忘记调用，插件通过结束时的检查恢复终止意图，并执行程序侧动作。

## 等待用户

`waiting_user` 表示 Pollux 正在等待真实用户回复。等待期间：

- Pollux 当前 turn 结束。
- Castor 的消息继续进入会话，但不会触发新的 Pollux turn。
- 真实用户消息到达后，插件恢复 Pollux，并把保留的 Castor 消息作为独立来源注入。

## 监督

Supervisor 只处理账本中仍然成立的未结清交互。它不判断业务内容，只负责：

- 在 Pollux 或 Castor 空闲且满足实际唤醒条件时提醒对应角色继续处理未结清交互；`user` 不唤醒。
- 恢复离线团队会话。
- 每个角色在同一 `balanceRevision` 内最多收到 3 次递进提醒；实际 `work`/`question` 余额变化重置计数；一次有效巡检发送第 3 次提醒后，下一次角色仍符合实际可唤醒条件且仍有待办时才停止团队，避免无进展循环。
- 在账本损坏或运行时无法恢复时停止团队，并把明确原因交回 Pollux。

## 记忆

Pollux 使用独立的两阶段压缩：

1. 将 session log 按 48K～80K 分成片段并提炼候选记忆。
2. 将每条候选记忆与最近 `dedupWindow` 个窗口内的历史记忆逐条比较，执行新增、合并或替换。

合并后的记忆写入 session 对应的 SQLite。上下文只保留当前有效的记忆快照；历史事件、合并来源和被替换的旧描述仍保存在数据库中，供后续追溯。
