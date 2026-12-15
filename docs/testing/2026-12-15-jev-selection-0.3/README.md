# 技能与 MCP 选择修复 / Skill and MCP selection on DSH 0.3

## 结论

用户反馈“skill 和 MCP 的 Jev 选择没有生效”。在运行中的 DSH 0.3.0-rc.2 桌面 profile 上核对后，两项各有独立原因，版本 0.1.2 分别修复：

1. **技能选择在上下文压缩后失效。** 根会话里技能选择本身正常（Jev 账本最近 400 条 `skill-selection` 均成功，Jev 目录替换了原生目录），但压缩把已发布的 Jev 目录和直接用户消息一起折进 checkpoint 后，宿主会重新发布完整原生目录；此时 `taskContext` 为空，钩子直接返回宿主决定，完整目录（16 个技能）重新进入模型上下文。实例：一个根会话在第 1 轮第 207 步压缩后出现原生 `skill-catalog`，此前只有 Jev 目录。
2. **MCP 选择在 DSH 0.3 上被主动停用。** 0.1.1 检测到 `ctx.tools.schemas()` 已移除就不注册任何钩子，功能页只显示“不可用”。同期会话的请求头仍带 93–367 个 MCP 工具定义。

上游 `luobosibing2/dsh-jev-plugin` 自 2026-12-13 审查（边界 `a80edfa`）后没有新提交，所有 `codex/*` 分支最新提交也早于该日，本次没有可合并内容。

Two separate causes were found on the running DSH 0.3.0-rc.2 profile. Skill selection worked in root sessions, but after compaction folded the published Jev catalog and the direct user messages into a checkpoint, the empty task context made the hook return the Host decision, so the complete native catalog came back. MCP selection was deliberately inert on DSH 0.3. Version 0.1.2 fixes both. Upstream has no commits after the 2026-12-13 review.

## 技能选择修复 / Skill selection fix

`packages/jev/src/selection.ts`：

- 每个 Agent 记住最近一次采纳的选择（目录指纹、入选条目及其概率）。表面替换（压缩等）之后，若没有新的直接用户请求且目录指纹不变，钩子删除宿主的完整目录，重新发布尚不可见的已选摘要，**不再发起 Jev 判断**。这是同一请求同一目录的原答案，不跨请求或跨目录复用。
- 没有可用的已采纳选择（例如宿主重启后又发生压缩，或目录已变化）且直接用户文本被压缩掉时，取最新 compaction checkpoint 的前 2,000 字符作为任务上下文（角色 `compaction-summary`），照常判断。
- 行为变化：原测试“替换后重新判断”现在改为恢复已采纳选择、不再重新判断。

## MCP 选择重做 / MCP selection on root tool registries

DSH 0.3 每一步在任何异步钩子之前执行 `ToolStep.capture(ctx.tools, agent)`，该步只声明并只执行这些条目。文档化的按 Agent 收窄方式是 Agent 作用域的 `tools.restrict()`（DSH 自带的 timeline 插件也这样用）与 `AgentToolRegistry`。`packages/jev/src/mcp-selection.ts` 改为：

- `agent/pre-step`（只对原生根注册表的存活根 Agent）：新请求、可选 MCP 集合或设置变化时后台发起一次 `judgeOnce`，每个候选一个 Noul 问题，问题自带工具名与描述并标注为不可信数据。发起判断的这一步保持已捕获的列表。
- 结果只在步骤边界（`step/end`、`agent/turn-stopping`）或 Agent 空闲时以 `agent.ctx.tools.restrict({ deny })` 生效，正在执行的步骤不会失去已声明的工具。新会话第一步为全部 MCP 工具；之后每个新请求的第一步沿用上一次列表。
- `mcp_catalog` / `mcp_load` 放在 `AgentToolRegistry` 中，只对被收窄的 Agent 可见；`mcp_load` 从下一步起补回。宿主在请求头和 `tool-registry` developer 消息里记录每次声明变化，插件另加一条 `jev-mcp-selection` 提示。
- 失败、超时、超出 `maxRequestChars`、过期答案、关闭功能都会在下一个边界恢复宿主完整列表；卸载插件释放所有限制。PTC、子代理、DSH 自带的 `toolLoading: on-demand` 加载器（`mcp__<server>__load_tools`）不受影响。

Limits: the step that starts a judgment keeps the list it captured, so a new request's first step uses the previous selection (all MCP tools in a new session). A restricted tool is also not callable directly until `mcp_load` adds it, which matches DSH 0.3, where a step can only call what it declared. Tools loaded by DSH's own on-demand loader live in the Agent's own scope and are outside restrictions.

## 验证 / Verification

macOS 27.2.1、Node 26.14.0、pnpm 11.7.0；全部使用本地确定性回复，真实模型调用为 0，未修改用户 profile。

| 检查 | 结果 |
| --- | --- |
| 新回归测试 | 压缩恢复用例与改写的替换用例在修复前失败（2 项），修复后通过 |
| MCP 单元测试（`mcp-selection.test.ts`） | 8 项通过：收窄与恢复工具、新请求重判并清除补载、关闭/重开与卸载、失败/超限/零预算/过期答案保持宿主列表、宿主限制与 on-demand 加载器、非根与 PTC、无 `restrict` 宿主 |
| MCP 真实 AgentLoop 集成（`mcp-selection-loop.test.ts`） | 6 项通过：第 1 步全量、第 2 步起收窄、`mcp_catalog`/`mcp_load` 补回、请求头 3 次与 `tool-registry` 记录、账本回执；步骤中途落地的选择不撤回已声明工具；HTTP/格式错误故障全程保持宿主列表；PTC 绕过 |
| 稳定性 | 选择与 MCP 相关 37 项连续 5 轮全部通过 |
| `pnpm run build` | 通过；`runtime/` 重新生成 |
| 完整 Vitest | 493 通过、1 个真实模型用例按设计跳过 |
| `pnpm run check:compat` | 通过（0.3.0-rc.1、0.3.0-rc.2 等接受，0.2.x、0.4 拒绝） |
| `pnpm run test:compatibility --version 0.3.0-rc.2`（官方 `@deepseek-ai/dsh@0.3.0-rc.2`，即用户桌面版本） | 通过：正式安装退出码 0；98 个打包文件与新构建逐字节一致；10/10 Host 行持续 ACTIVE；13 个功能全部开启时 5 个业务案例（两个项目、Host 工作目录切换、原生目标、共享报告）工具错误、agent 错误、意外人工提问均为 0；阶段导航 10/10 步完成；日志省略被采纳；Web 页 page/console/import 错误均为 0 |

## 未验证 / Not verified

- 没有调用真实 Jev 服务或真实主模型；`mcp-selection-live.test.ts` 已改为新机制，但需要 `JEV_LIVE=1` 与凭据，本次未运行。
- 兼容冒烟的夹具不含 MCP 服务器，因此它只证明 13 个功能全开时 rc.2 宿主正常运行；MCP 收窄行为由上表的真实 AgentLoop 集成测试覆盖。
- 未在用户正在使用的桌面 profile 中重新安装和验收。仓库更新不会自动更新已安装的插件。
- 第一次 rc.2 冒烟失败（`npm pack returned another package identity`），原因是运行期间把版本号改成 0.1.2；版本确定后重跑通过。
