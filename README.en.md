# deepseek-harness-jev

The English guide for the `main` integration, including Jev and both Luna Decisions APIs, is on the repository home page: [Read the English README](README.md).

[Plugin CI](.github/workflows/ci.yml) checks pull requests and pushes to `main` with the frozen lockfile, type check, tests, build, and committed runtime comparison. See [Development](README.md#development) for the commands and runtime update requirements.

The [compatibility smoke guide](docs/testing/compatibility-smoke/README.md) describes `pnpm run test:compatibility`: a fresh official package, disposable DSH installation, Host checks and an actual Jev Web page check, using local deterministic replies.

The Chinese [principles and all features explainer](https://luobosibing2.github.io/dsh-jev-plugin/explainers/dsh-jev-plugin.html) covers all 12 features with a complete skill-selection input/output example. The [Markdown source](docs/explainers/dsh-jev-plugin.md) is maintained in this repository.

The [quick review directory](https://luobosibing2.github.io/dsh-jev-plugin/#quick-review) includes the Chinese [log-admission interview guide](https://luobosibing2.github.io/dsh-jev-plugin/explainers/log-admission-interview.html), covering generic and test logs, design choices, live-model results and their limits. Its [Markdown source](docs/explainers/log-admission-interview.md) is maintained in this repository.

The [2026-10-09–10 Harness compatibility report](docs/testing/2026-10-09-harness-compatibility/README.md) records official DSH 0.2.1-alpha.2 installation, Web smoke checks, and real DeepSeek Flash / Jev experiments, including retained failures and untested channels.

The [2026-10-11 version compatibility report](docs/testing/2026-10-11-harness-version-compatibility/README.md) records five released DSH runtimes, official installation and local deterministic feature checks. The current [installation guide](README.md#install-through-the-web-ui-recommended) lists the declared range (`>=0.1.7-rc.1 <=0.2.0-rc.2 || ^0.2.1-alpha.2`) and the releases exercised by compatibility validation, through 0.2.1-rc.2; the exact development baseline is 0.2.1-rc.2.

The [2026-11-06 DSH 0.2.2-rc.1 report](docs/testing/2026-11-06-harness-0.2.2-rc.1/README.md) records why every model step failed with `Cannot read properties of undefined (reading 'some')` on that Host, the fix, and what was and was not verified; MCP tool selection is inactive there.

The [2026-10-07 Luna results](docs/testing/2026-10-07-luna-decisions/public-results.md) separate protocol/installation checks, controlled samples, and real main-model tasks. They retain the OpenRouter HTTP 403, two controlled approval misses, one later native approval success, log reduction, and ranking limits.

The [2026-11-12 selective upstream merge review](docs/reviews/2026-11-12-upstream-selective-merge.md) records which of the 19 newer upstream commits were taken, already present or declined, and why.

[简体中文](README.zh-CN.md)

Version 0.1.2 restores MCP tool selection on DSH 0.3 through Agent-scoped tool restrictions, applied from the next model step, and keeps skill selection in force after context compaction; it is also validated on the official DSH 0.3.0-rc.2. See the [2026-12-15 report](docs/testing/2026-12-15-jev-selection-0.3/README.md).

Version 0.1.1 declares `engines.dsh: ^0.3.0-rc.1` and passes typecheck, build, 490 tests and the official DSH 0.3.0-rc.1 Host + Web compatibility smoke; MCP selection remains unavailable on 0.3. See the [0.3.0-rc.1 upgrade report](docs/testing/2026-12-13-harness-0.3.0-rc.1/README.md) and the [2026-12-13 selective upstream merge review](docs/reviews/2026-12-13-upstream-selective-merge.md).

An earlier revision fixed DSH 0.2.2-rc.2 activation via public runtime-root queries, ships the README images, and passes strict Host/Web checks on rc.2 and retained 0.2.1-rc.2. MCP selection remains unavailable on 0.2.2. See the [rc.2 report](docs/testing/2026-11-12-harness-0.2.2-rc.2/README.md); this is not deployed to the user profile.
