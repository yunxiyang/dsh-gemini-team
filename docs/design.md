# dsh-gemini-team 设计

## 1. 总体结构

一个 Gemini Team 以一个 Pollux 根 Session 为中心：

```text
Pollux（根 Session）
└── Castor（continuable subagent Session）
```

插件不修改 DSH 宿主源码。角色工具、系统提示、压缩器、客户端页面和存储领域都通过 DSH 插件接口注册。

## 2. 角色与工具

### Pollux

Pollux 是用户唯一面对的 Agent。插件移除 Pollux 的通用执行工具，只安装：

- 任务清单：`read_task_list`、`update_task_list`
- 与用户交互：`reply_user`、`waiting_user`
- 与 Castor 交互：`start_work`、`ask_castor`、`reply_castor`、`correct_castor`
- 团队控制：`wait_team`、`team_finish`、`team_stop`
- 状态读取：`team_status`
- 记忆召回：`recall_memory`

Pollux 在自身 `agent.ctx` 安装 scope-local 工具根（`ctx.tools.setRoot`），使用固定显式 13 个名称的白名单（`read_task_list`、`update_task_list`、`correct_castor`、`reply_user`、`waiting_user`、`wait_team`、`start_work`、`ask_castor`、`reply_castor`、`team_finish`、`team_stop`、`team_status`、`recall_memory`）。根包装 `NativeToolRegistry` 的实时 registrations，`get` 和 `getAll` 使用同一白名单；因此外部注入的工具（包括 MCP、同 scope 直接注册、早到或迟到注册）既不会出现在模型工具声明，也不能按名调用。白名单是固定集合，不随实际可见工具动态扩大；正常步骤保持同一组工具声明，避免无关外部工具变更引起工具集变化。白名单安装失败或发现缺失/额外工具时直接报错，不静默退回完整工具集。该根仅安装在 Pollux 的 Agent scope，Castor 保持原工具与根选择；保留原有 inherited 工具 restrict。

Pollux 的用户交互、Castor 交接和团队控制工具同时承担终止意图：工具成功后调用 `concludeTurn()` 结束当前 turn。`read_task_list`、`update_task_list`、`correct_castor` 和 `team_status` 不结束 turn。

`update_task_list` 和发起工作的工具只检查 `active: true` 的数量，不判断任务内容。任务清单用于状态展示，不构成程序状态机。

### Castor

Castor 使用完整执行工具集，并额外安装：

- `team_handoff`：向 Pollux 提问或回答 Pollux 的问题
- `notify_pollux`：发送不结清当前 `work` 的中间通知
- `report_pollux_result`：提交最终结果并结清当前 `work`
- `report_pollux_failure`：提交失败结论并结清当前 `work`
- `run_checks`：在只读沙箱中执行构建、测试或验证命令
- `team_status`：读取当前团队账本

Castor 每次成功压缩后，会在首个实际模型请求前注入一对假的 `notify_pollux` 调用与结果，内容标明压缩成功。上下文的基准跨 turn 持续累计；增长达到 24K 时，全局 guard 拒绝除 `notify_pollux` 外的工具，要求总结最近一次 `notify_pollux` 工具结果之后的执行情况；首次通知以最近一次压缩成功后的边界作为起点。每次真实 `notify_pollux` 成功后重置锚点，下一次再增长 24K 会再次触发检查点。

被拦截的工具调用保存在检查点中，`notify_pollux` 成功后原样返回给 Castor，用于继续原调用。Pollux 正在处理由 `notify_pollux` 触发的 turn 时，新通知用 `next-step` 插入下一步，连续待处理的同源通知仍合并成同一批。用户输入触发的 turn 与空闲时收到的通知仍用 `next-turn`，收到真实用户输入后也回到 `next-turn`。`correct_castor` 通过 `next-step` 直接插入 Castor 的下一步。

## 3. 初始化与恢复

Pollux 首次收到真实用户输入时启用团队，并创建或恢复唯一的 Castor。Castor 绑定信息保存在 `gemini_team` 存储域中，包括：

- Castor Session ID
- 初始化消息 ID

初始化过程分阶段持久化。即使 Castor 在启动过程中被中断，下一次初始化也可以根据已保存的 Session、目录项和初始化消息恢复绑定。

Castor 的初始化消息不会进入模型上下文；插件在 `agent/pre-step` 中识别并移除它。

## 4. 终止意图

Pollux 每次结束 turn 都应带有一个明确目的。`agent/turn-stopping` 检查当前 turn 是否已经记录终止意图：

- 已有终止意图：直接放行。
- 缺少终止意图：基于当前上下文请求一次不挂工具的模型决策，从可用终止动作中选择一个，再由插件执行该动作。

可恢复动作包括：

- `reply_user`
- `waiting_user`
- `wait_team`
- `start_work`
- `ask_castor`
- `reply_castor`
- `team_finish`
- `team_stop`

不可用的动作不会出现在候选项中。恢复请求还会判断最后一个可见回复是否已经满足用户展示需要，避免重复生成相同内容。

## 5. 等待用户

`waiting_user` 写入 `waitingUser=true` 并结束当前 turn。等待期间，`agent/pre-step` 对输入进行分区：

- 真实用户输入：恢复 Pollux，并清除等待标记。
- Castor 和其他团队消息：保留，不触发 Pollux turn。
- 绑定 Castor 的 `subagent-settled`：丢弃，只保留业务报告。

恢复时，保留的 Castor 消息通过 steer 作为独立来源注入，保持消息类型和来源清晰。

## 6. 账本与 Supervisor

账本只记录三个通道：

- `work`：Pollux 与 Castor 的工作交接
- `question`：提问与回答
- `user`：用户与 Pollux 的对话

每条账本记录表示某一个方向上的未结清数量；新格式团队交互的开放正文、方向、创建时间与纠正记录同时严格保存。`user` 不保存正文且不参与团队净额。已有仅含余额的旧记录可读取，系统不猜测、不补写正文；旧开放团队条目没有正文，不能按新格式关账/结清，需先走既有显式恢复流程。`balanceRevision` 只在真实 work/question 余额变化时推进，纠正等 revision-only 写操作不会改变它。

Supervisor 每秒巡检一次，并在 Agent 进入 idle 时主动触发：

- 找到仍有正余额的 `work`/`question` 角色；`user` 不唤醒。
- Pollux 必须允许唤醒且没有活动输入时才注入提醒；Castor 离线时先恢复 Session，再投递提醒。
- 每次提醒携带以该角色为中心的 `personalLedger` 文本（正文、方向、等待关系、纠正与结清指引），并按第 1/3、2/3、3/3 次递进提示。
- 同一 `balanceRevision` 下的连续有效提醒累计，真实团队余额进展重置计数；三次用尽后下一次仍满足唤醒条件时按现有安全流程停止团队、结清团队交互并向 Pollux 写入最终说明。
- 账本损坏或运行时无法恢复时停止团队，向 Pollux 写入一次明确说明。

## 7. 上下文压缩

Pollux 使用独立压缩器 `PolluxCompactionEngine`：

1. 按 turn 和 token 估算切分源内容，目标片段为 48K～80K；单个 turn 超过上限时按 step 切分。
2. 每个片段先执行一次摘要调用，提炼候选记忆。
3. 每条候选记忆再执行一次合并调用，与最近 `dedupWindow` 个窗口内的历史记忆比较，执行新增、合并或替换。
4. 摘要和合并结果按阶段写入 SQLite；中断后重试只补未完成的阶段。
5. 最终快照写回 Session surface，同时保留完整事件、来源引用和被替换的旧描述。

默认配置：

- `dedupWindow: 3`
- `retainRatio: 0.5`
- `maxTokens: 16384`

Pollux 压缩使用独立 SQLite 数据库；Castor 使用 DSH 标准压缩组件。

缓存守卫在请求前缀发生变化时先触发 Pollux 压缩，压缩成功后再恢复原输入，避免直接发送会破坏前缀缓存的新 turn。

## 8. 客户端界面

客户端部分位于 `src/client/`，所有注册都使用 `gemini-team` 命名空间，避免与其他团队插件冲突。

- 右侧栏「双子网络」：显示 Pollux/Castor 树、运行状态、上下文占用和 Castor 模型选择；同一面板提供账本详情（个人视角、正文 Markdown、纠正与结清指引，兼容旧 state 余额字段）。
- 会话标题栏状态：显示并操作团队状态。
- 输入框右侧静默模式：仅 Pollux 会话显示独立开关；开启后缓存前缀变化且需要压缩时自动压缩并重排原输入，之后仍走同一重试、取消和错误提示路径。静默状态按 sessionId 只存于宿主插件内存，重载后重置，不写入会话或账本。
- 输入框右侧实际上下文：显示最近请求的实际输入估算。
- 顶部「提示词」页签：仅在当前会话的 preset 为 Pollux 或 Castor 时出现，可在默认、当前和自动保存的本地草稿之间切换，并把草稿保存为当前角色的全局系统提示词覆盖值。Pollux 与 Castor 分别保存，所有双子会话共享；草稿也按角色在所有双子会话间共享。
- 输入框右侧恢复入口：停止或恢复团队。
- 对话节点：渲染 Pollux 的用户展示文本和 Castor 报告。

Castor 模型可以独立于 Pollux 选择；选择结果持久化为 Castor Session 的 `model/selection` 事件。

## 9. 存储

DSH `storage-domain` 领域 `gemini_team` 保存：

- 全局值：Pollux/Castor 的系统提示词覆盖值
- `sessions`：Pollux/Castor 角色、根 Session、边界状态和 Castor 绑定
- `ledgers`：按根 Session 保存的交互账本

Pollux 压缩记忆保存在 `storages/gemini_team/pollux_memory/<sessionId>.sqlite`，其中包含快照、记忆事件、来源关联、合并记录和压缩运行记录。
