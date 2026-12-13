# 2026-12-13 上游选择性合并 / Selective upstream merge

## 结论

上游 `luobosibing2/dsh-jev-plugin` 的 `main`（`a80edfa`，2026-11-27）在上次审查边界 `archive/upstream-review-20261112`（`c115bf4`）之后新增 20 个提交。逐个审查后：**合入 13 个**（其中 3 个按本 fork 实现改写，1 个只取不改变行为的部分），**拒绝 2 个**，**5 个只改 `.agents/notes` 的提交不适用**。沿用 2026-11-06 与 2026-11-12 的先例：逐个 `cherry-pick`（保留原作者，提交说明写明来源与改写），**不把上游历史合入 main**；新的审查边界为标签 `archive/upstream-review-20261213`（指向上游 `a80edfa`）。

上游 `main` 与所有 `codex/*` 分支都不支持 DSH 0.3：开发基线最高 0.2.2-alpha.2，兼容声明是精确版本列表，没有 `engines.dsh`。0.3.0-rc.1 适配由本 fork 自行完成，见[适配报告](../testing/2026-12-13-harness-0.3.0-rc.1/README.md)。

`luobosibing2/dsh-jev-plugin` `main` (`a80edfa`) has 20 commits after the previous boundary. **13 were taken** (3 rewritten for this fork's implementation, 1 only in its behavior-neutral part), **2 declined**, and **5 notes-only commits do not apply**. As before, commits were cherry-picked individually with authorship and provenance; upstream history is not merged. The new boundary is the annotated tag `archive/upstream-review-20261213` at upstream `a80edfa`. Neither upstream `main` nor any `codex/*` branch supports DSH 0.3, so this fork performs the 0.3.0-rc.1 upgrade itself.

## 安全审查 / Security review

- 审查范围是 `c115bf4..a80edfa` 的全部 94 个文件差异。范围内**没有**修改 `package.json`、lockfile、`pnpm-workspace.yaml`、`.github/`、`scripts/` 或 `.npmrc`，因此没有新增依赖、安装脚本或 CI 步骤。
- `packages/jev/src` 的新增代码没有网络、文件系统、子进程或环境变量访问，没有 `eval` / `new Function` / base64 解码等混淆形式；唯一新增的 URL 相关代码是凭据脱敏正则。新增文本中的 URL 只有上游自己的 GitHub PR / issue / Actions 链接、`docs.typesafe.ai`、`api-docs.deepseek.com` 与测试夹具的 `127.0.0.1`。
- 上游提交中的 `runtime/` 构建产物一律不取，由本 fork 从审查过的源码重新构建，因此不存在“源码与产物不一致”的注入面。
- 结论：未发现读取凭据、向陌生地址外发数据、混淆代码或安装脚本。

The reviewed range changes no manifest, lockfile, workspace, CI, script or npm configuration. Added source code performs no network, filesystem, process or environment access and contains no obfuscation; the only URL-related code is a credential-redaction pattern. Upstream `runtime/` artifacts were never taken; `runtime/` is rebuilt from reviewed sources. No credential reads, exfiltration, obfuscated code or install scripts were found.

## 已合入 / Taken

| 上游提交 | 内容 | 本 fork 处理 |
| --- | --- | --- |
| `7966313` (#62) | 把阶段输入的凭据脱敏规则提取为 `credential-redaction.ts` | **只取提取部分**：本 fork 的阶段脱敏行为不变（规则逐字相同）。插话上下文投影的脱敏部分不适用：该投影来自被拒的 `93ed435`，本 fork 的插话判断不发送工具调用参数 |
| `fde808b` (#2) | 暂停中的 Native 网页执行提案文档 | 原样合入 |
| `14fac06` (#74) | PowerShell 以调用运算符执行未带路径的脚本时交回原生审批 | 原样合入（源码与测试） |
| `fb2c1fe` (#78) | Stop 后的新活动里，早到的插话被已中止的信号取消 | **按 fork 实现改写**：本 fork 的旧实现有同一缺陷（上一活动的 step 信号残留）；Agent 进入 idle 时清除该信号。上游回归测试改用本 fork 的 `correction` 路由，修复前失败、修复后通过 |
| `717d1c6` (#79) | 已排队到当前 turn 下一步的“要完整日志”请求同样阻止日志省略 | 原样合入 |
| `35c9db5` (#70) | 阶段批次结束后释放历史与输入的工作副本 | 原样合入 |
| `188abe3` (#64) | 同名技能描述变化（如切换工作目录后）重新发布摘要 | **按 fork 实现改写**：保留本 fork 的零推荐语义（不发布目录、回执 `skill-catalog-none-relevant`），只取“按最新可见描述去重”和重复名称提示；新测试修复前失败 |
| `9ade9c2` (#66) | 取消共享比较时保留同一步的其他输入 | 原样合入 |
| `e48caca` (#72) | 请求准备阶段取消时记录阶段取消 | 原样合入 |
| `496c8b2` (#68) | 判断响应体边读边限 2 MB | 合入；根 README 只取 2 MB 这一句，相邻段落描述被拒的 `49a5ee4` 与未验证的第三方端点 |
| `26447ce` (#84) | 判断记录页重试失败的那一页 | 原样合入 |
| `37528ea` (#85) | 阶段详情与显示的分类结果绑定 | 原样合入 |
| `a80edfa` (#86) | 工作目录变化时重新评估技能选择 | **按 fork 实现改写**：测试补 `registerSkills` / `respond` 辅助函数；旧回放测试按本 fork 原有指纹（完整摘要目录）构造 |

## 拒绝 / Declined

| 上游提交 | 理由 |
| --- | --- |
| `25ee338` (#80) 晚到的 steer 在当前 turn 投递 | 建立在被拒的 `93ed435` 之上（`steer`/`follow-up` 路由、`movePending`、`turnStoppingSignal`）。本 fork 的 `agent/turn-stopping` 处理会先等待所有待分类消息再移动纠正，残余窗口（处理结束后、Host 检查收件箱前才到达的消息）记为已知限制 |
| `b7a3932` (#5) 成对日志准入实验记录 | 上游自己的真实服务实验数据（约 2,200 行 receipts/results）。沿用 2026-11-12 对 `c673f79` 的处理：不带入他人的真实服务结果 |

## 不适用 / Not applicable

`c98054e`、`a3d65c4`、`92236cb`、`f37185d`、`4f95ceb` 只修改 `.agents/notes`。本 fork 的 `AGENTS.md` 规定该目录保持私有、不入库。其余提交带来的 `.agents/notes` 文件同样全部排除。

## 重新评估此前的拒绝 / Earlier declines re-evaluated

| 上游提交 | 0.3.0-rc.1 上的结论 |
| --- | --- |
| `93ed435` 插话改用原生响应中断 | **仍拒绝**。DSH 0.3.0-rc.1 的 `dsh-agent` 与 `dsh-agent-loop` 仍没有 `Agent.interruptResponse()`；该实现会把工具调用原始参数送进判断请求，属于凭据泄露类风险 |
| `49d0994` 日志准入协调原生 spill 预算 | **仍拒绝**：读取 Cordis 内部状态，Cordis 4.2 下内部结构再次变化（如 `fiber.config` 改为原始输入） |
| `49a5ee4` Noul 空 criteria | 理由不变 |
| `4909a17` / `81e6032` 版本声明 | 被本次 0.3.0-rc.1 基线与 `engines.dsh` 取代 |

## 验证 / Verification

见[适配报告](../testing/2026-12-13-harness-0.3.0-rc.1/README.md)。在 DSH 0.2.1-rc.2 旧基线上完成全部挑选后，完整 Vitest 501 通过、1 个真实模型用例按设计跳过（另 1 个导出用例只因新 worktree 尚未构建 `packages/jev/lib` 而失败）；改写的三个提交各自带回归测试，并确认去掉修复后测试失败。
