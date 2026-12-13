# DSH 0.3.0-rc.1 适配 / Upgrade to DSH 0.3.0-rc.1

## 背景

DSH Desktop 升级到 0.3.0-rc.1 后拒绝加载本插件（`incompatible-version`）：manifest 没有 `engines.dsh`，而每个 `@deepseek-ai/dsh-*` peer 都声明 `>=0.1.7-rc.1 <=0.2.0-rc.2 || ^0.2.1-alpha.2`，不接受 0.3.0-rc.1。上游 `main` 与所有 `codex/*` 分支最高只到 0.2.2-alpha.2，不能直接采用。本次先完成[上游选择性合并](../../reviews/2026-12-13-upstream-selective-merge.md)，再把开发基线从 0.2.1-rc.2 移到 0.3.0-rc.1。

## 兼容声明 / Declaration

| | 改前 | 改后 |
| --- | --- | --- |
| 版本 | 0.1.0 | **0.1.1** |
| `engines.dsh` | 无 | **`^0.3.0-rc.1`**（存在时由它单独决定兼容性） |
| DSH peers | `>=0.1.7-rc.1 <=0.2.0-rc.2 \|\| ^0.2.1-alpha.2` | `^0.3.0-rc.1` |
| Cordis / Loader peers | `4.0.4 \|\| 4.0.5-alpha.1 \|\| 4.0.5` / `1.0.5 \|\| 1.0.6-alpha.1 \|\| 1.0.6` | `^4.2.0` / `^1.2.0` |
| React peers | `^18.2.0` | `^19.3.1` |
| 开发基线 | DSH 0.2.1-rc.2、React 18.2 | DSH 0.3.0-rc.1、Cordis 4.2.0、React 19.3.1、`@types/react` 19.3 |

`^0.3.0-rc.1` 接受 0.3.0-rc.2、0.3.0 与之后的 0.3.x，拒绝 0.3.0-alpha.1、全部 0.2.x 与 0.4。旧 Host 被主动排除：源码现在使用 0.2.2-rc.2 起才有的 `ctx[Context.root]`、0.2.3-alpha.3 起的 `parent.token`，客户端按 React 19 编译。`pnpm run check:compat` 改为直接调用安装的 `dsh-app-boot` 的 `evaluatePluginCompatibility`，与 DSH 的实际判定一致。

新增开发依赖：`dsh-session-store`、`dsh-session-data`、`dsh-session-data-persisted`、`dsh-tool-registry-native`、`dsh-tool-registry-ptc`、`dsh-working-directory-context`；移除 0.2.2-rc.3 起已不存在的 `dsh-tool-working-directory`。Typert 生成器仍固定为 0.2.1-alpha.2：它针对 0.3.0-rc.1 协议声明生成的 Host/Remote 产物与提交的 `runtime/` 逐字节相同。

## 按升级指南修改的代码 / Code changes by upgrade guide

起点为 0.2.2-rc.2（上次实测版本），逐项核对 `v0.2.1-*` 到 `v0.3.0-alpha.1` 中触及本插件所用包、服务、事件、slot 与配置的条目。

| 指南 | 修改 |
| --- | --- |
| v0.2.1-alpha.3 `plugin-engines-dsh` | 两个 manifest 增加 `engines.dsh` |
| v0.2.2-alpha.2 `llm-error-builtin-codes` | `packages/jev/src/adapter.ts:9-11` 新增 `jevFailure()`；Jev 自有失败码（`NETWORK`、`FEATURE_DISABLED`、`LOG_WRITE_FAILED`、HTTP 分类与协议校验码）改经 `LlmError.fromFailure` 抛出（同文件 36、81、89、112、129、152、155 行），失败码与记录内容不变 |
| v0.2.2-rc.2 `cordis-root-and-intercept-metadata` | `instructions.ts:199` `ctx.root` → `ctx[Context.root]` |
| v0.2.3-alpha.3 `tool-call-parent` | `instructions.ts:288-289` 按 `parent.token` 继承外层执行的信号 |
| Cordis 4.2 `fiber.config` 为原始输入、`effectiveConfig` 为生效值；`ctx.plugin()`/Loader 返回包装对象 | `instructions.ts:206-207` 读 `effectiveConfig`；`instructions.ts:195-202` 按 fiber `uid` 去重，否则同一个指令加载器会被计为两个并报 `INSTRUCTIONS_UNAVAILABLE` |
| v0.2.3-alpha.2 `tool-registry-roots` | `mcp-selection.ts:89-97`：`ctx.tools.schemas()` 已移除，工具声明由根注册表持有，MCP 筛选在 0.3 上明确显示为不可用，不注册钩子与恢复工具，原生工具与审批不变 |
| v0.2.3-alpha.2 `conversation-focus-kinds` | `client/StageNavigation.tsx:272` 删除 `openView('chat', '')`：0.3 只在视图接受焦点类型时切换，Chat 不接受任何焦点；功能关闭时视图注销，壳层自行回到 Chat |
| v0.2.3-alpha.2 `react-19-client-runtime` | React/类型升到 19.3；客户端未使用被移除的 API，React 仍保持 external，无需改源码 |
| v0.2.2-rc.3 `subagent-initial-task-source` | `shared-findings.ts:94-98,133-138,307-310`：新建进程内子代理的委派任务改为来自父代理的 `agent-message`，不再当作共享发现；只跳过新子代理收到第一条输入前的那一条父消息 |
| v0.2.2-rc.1 `ptc-inspect-output` | `output-admission.ts:108-132`：`run_code` 的日志片段不加分隔直接拼接，截断或沙箱说明是后续独立文本块；按新格式识别并原样保留后续块，否则多片段输出与带说明的结果都会被静默跳过 |
| 上游 `fb2c1fe` 对应的本 fork 缺陷 | `interjection.ts:256-259`：Agent 进入 idle 时清除上一活动的 step 信号 |

只影响测试夹具（插件源码不使用）的指南：v0.2.1-rc.2 `agent-runtime-owner`、`subagent-activation-options`；v0.2.2-alpha.3 `subagent-names`；v0.2.2-rc.3 `working-directory-tool-removed`；v0.2.2-rc.4 `workspace-write-boundary-follows-root`；v0.2.2-rc.5 `system-prompt-integrations`；v0.2.3-alpha.3 `session-store-package`、`session-data-package`、`session-construction-data`；v0.2.3-alpha.4 `agent-creation-registry`、`declarative-agent-config`。共享的 `tests/fixtures/host-services.ts` 负责挂载 Session data 提供方与根工具注册表。

核对后不适用：`session-panel-activities-api`、`session-panel-indicator(s)`、`session-state-map`、`session-projection-*`、`projection-cache-*`（插件不注册投影或面板活动）；`session-query-inspect-session-removed`（只用 `observeSession`）；`client-packages-dynamic-plugins`（包根导入仍可用，Web 检查通过）；`client-ui-rewind-removed`、`exec-host-rename`、CUA、Forge、PTC bootstrap、Office、搜索与账号类条目（未使用）。

## 验证 / Verification

macOS 27.2.1、Node 26.14.0、pnpm 11.7.0。全部使用隔离 profile、固定主模型适配器与 localhost 判断服务，真实模型调用为 0；未修改用户 profile。

| 检查 | 结果 |
| --- | --- |
| `pnpm run typecheck`（Host + Typert + Client） | 通过 |
| `pnpm run build` | 通过；`runtime/` 重新生成 |
| 完整 Vitest | 490 通过、1 个真实模型用例按设计跳过；连续两次全量通过 |
| `pnpm run check:compat` | 0.3.0-rc.1 / rc.2 / 0.3.0 / 0.3.1-alpha.1 / 0.3.9 接受；0.1.7-rc.2、0.2.2-rc.5、0.2.3-alpha.4、0.3.0-alpha.1、0.4.0-alpha.1、0.4.0 拒绝 |
| `pnpm run test:compatibility`（官方 `@deepseek-ai/dsh@0.3.0-rc.1`） | 通过：正式安装退出码 0；98 个打包文件与新构建逐字节一致；10/10 Host 行持续 ACTIVE；5 个业务案例（两个项目、Host 工作目录切换、原生目标、共享报告）通过，工具错误、agent 错误、意外人工提问均为 0；阶段导航 10/10 步完成；日志省略被采纳；审批写入正确；Web 页 13 个功能开关与判断记录可见，page/console/import 错误均为 0 |

测试迁移：MCP 筛选的主动路径在 0.3 上不可能执行，`mcp-selection` 的 15 个主动路径用例被替换为“0.3 上不可用且不改变任何原生行为”的断言（共 7 个用例），`mcp-selection-loop` 的 3 个用例合并为 1 个参数化用例，因此总用例数由 503 变为 491。其余用例按上述指南改写夹具，保留原有断言意图；两个依赖 `working_directory` 工具的用例改为通过 Host 服务移动目录。兼容性夹具的目录切换案例同样改为 Host 操作。

保留的失败事实：首次 `test:compatibility` 失败，原因是夹具仍让模型调用已移除的 `working_directory` 工具（插件 10 行均已 ACTIVE）；改为 Host 操作后通过。一次全量 Vitest 中 `stage-integration` 的批次完成等待超过默认 1 秒，单独运行三次均通过；该文件其余等待本来就用 3 秒，已统一。

## 限制 / Limits

- **MCP 工具筛选在 DSH 0.3 上不可用**（0.2.2 起已如此）：功能页显示原因，开启也不改变工具声明。
- 插话分流仍是本 fork 的分类实现；0.3.0-rc.1 依旧没有 `Agent.interruptResponse()`。turn 结束检查之后才到达的纠正可能排到下一 turn（上游 `25ee338` 未取）。
- 依赖根 Agent 判定的功能需要 `dsh-subagent` 服务（0.3 标准 `dsh-base` 组合已挂载）；缺少时这些功能静默不动作，不会误判。
- 未使用真实判断服务或真实主模型；未在 Windows/Linux 上运行；未在用户正在使用的桌面 profile 中验收。仓库更新不会自动更新已安装的插件，需要重新安装。
- 测试文件不在 `typecheck` 范围内，部分夹具仍有既有的类型宽松写法。

## English summary

DSH 0.3.0-rc.1 refused the plugin because its DSH peer ranges stopped at 0.2.x. Version 0.1.1 declares `engines.dsh: ^0.3.0-rc.1` (peers updated to match), moves the development baseline to DSH 0.3.0-rc.1, Cordis 4.2 and React 19.3, and applies the upgrade guides that touch the plugin: built-in `LlmError` codes, `ctx[Context.root]`, `ToolExecution.parent.token`, Cordis 4.2 effective config and fiber wrappers, root tool registries (MCP selection is explicitly unavailable), conversation focus kinds, subagent initial-task sources, and PTC inspect output. Typecheck, build, 490 tests (one live test skipped), the DSH-native compatibility verdict and the official 0.3.0-rc.1 Host + Web compatibility smoke all pass with zero live model calls.
