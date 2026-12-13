import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { PtcRuntime, type PtcRunRequest, type PtcRunSpec, type PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import type { PromptPresentation } from '@deepseek-ai/dsh-system-prompt'
import { defineTool } from '@deepseek-ai/dsh-tools'
import { apply, Config, isMcpPublicName } from '../src/mcp-selection.ts'
import { MCP_SELECTION_DEFAULTS } from '../src/mcp-selection-types.ts'
import type { JevJudgeOnceOptions, JevJudgeOnceResult } from '../src/index.ts'
import type { JevRequest } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
/** The public tool a question rates, read from its own prompt rather than a positional index. */
const toolOf = (question: JevRequest['questions'][number]): string => /Tool: (\S+)\. Description:/.exec(String(question.prompt))![1]!
const A = 'mcp__burp__alpha'
const B = 'mcp__burp__beta'
/** Since DSH 0.2.3-alpha.2 the root registry, not a runtime `mode`, selects the presentation (tool-registry-roots). */
type ToolPresentationMode = 'native' | 'ptc'
const UNAVAILABLE = /^Unavailable on this Host: tool declarations are owned by its tool executor or registry/
class Runtime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'test'
  resolve(request: PtcRunRequest): PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: 1000 } }
  // DSH 0.2.2-rc.1 replaced returned `logs` with ordered `output` (ptc-inspect-output).
  async run(): Promise<PtcRunResult> { return { output: [], value: null } }
}
async function fixture(mode: ToolPresentationMode = 'native', options: { mount?: boolean } = {}) {
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx, { tools: { mode } })
  if (mode !== 'native') await ctx.plugin(Runtime)
  const harness = await mountAgentLoopTestHarness(ctx)
  ctx.provide('settings', { configure: () => () => {} } as never)
  let on = true
  let listener: (() => void) | undefined
  const requests: JevRequest[] = []
  const scores: Record<string, number> = { [A]: 0.1, [B]: 0.9 }
  const judge = vi.fn(async (options: JevJudgeOnceOptions): Promise<JevJudgeOnceResult> => {
    const request = await options.refresh(options.signal!)
    requests.push(request)
    return { kind: 'ok', operationId: `op-${requests.length}`, attemptId: 'attempt', response: {
      answers: request.questions.map(question => ({ id: question.id, kind: 'noul', probability: scores[toolOf(question)] ?? 0.9 })),
    } }
  })
  const receipt = vi.fn(async () => {})
  const features: Array<{ id: string; name: string; description: string; settingsDescription?: string }> = []
  ctx.provide('jev', { registerFeature: (feature: (typeof features)[number]) => { features.push(feature); return () => {} }, isFeatureEnabled: () => on,
    onFeatureStateChange: (value: () => void) => { listener = value; return () => { listener = undefined } },
    judgeOnce: judge, writeReceipt: receipt,
  } as never)
  const config = {
    toolLimit: createVolatile(1), minProbability: createVolatile(0.5), allowZero: createVolatile(true),
    pinnedTools: createVolatile<string[]>([]), waitMs: createVolatile(1000), maxRequestChars: createVolatile(48000),
  }
  // Every event subscription the module makes while it applies.
  const hooks = vi.spyOn(ctx, 'on')
  if (options.mount !== false) apply(ctx, config)
  const subscribed = hooks.mock.calls.map(([name]) => name)
  hooks.mockRestore()
  const executed = vi.fn(async () => 'ok')
  const register = (name: string, description = name) => ctx.tools.register(defineTool({ name, description,
    parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: executed }))
  const removeA = register(A)
  register(B)
  register('read')
  const agent = await harness.create(SessionId('one'))
  let sequence = 0
  // Since DSH 0.2.3-alpha.2 `ctx.tools.execute` takes a model-direct batch (tool-registry-roots).
  const invoke = async (name: string, args: object = {}, target = agent) => (await ctx.agents.withInitiator(target, () => ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId(`call-${++sequence}`), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal, agent: target,
  }))).results[0]!.result
  const assemble = (target = agent, signal = new AbortController().signal) => ctx.systemPrompt.assemble({ scope: target, agent: target, signal })
  const step = async (pending: UserMessage[] = [], target = agent) => {
    for (const message of pending) agentEvents(ctx, target).emit('agent/inbox/claimed', { message, turn: 1 })
    const assembly = await assemble(target)
    const decision = await agentEvents(ctx, target).waterfall('agent/pre-step', {
      messages: pending, turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'test', model: 'test' },
    }, () => Promise.resolve({ kind: 'enter' as const, messages: pending }))
    if (decision.kind === 'enter') for (const message of decision.messages) target.session.append('user/message', message, { surfaceOp: 'append' })
    return assembly
  }
  const notices = (target: Agent = agent) => target.session.deriveMessages().filter(m => m.role === 'user' && m.source.kind === 'jev-mcp-selection')
  return { ctx, harness, agent, config, scores, requests, judge, receipt, features, register, executed, removeA, assemble, invoke, step,
    notices, subscribed, followsFeatureState: () => listener !== undefined, enabled: (value: boolean) => { on = value; listener?.() } }
}
const names = (assembly: { tools: { name: string }[] }) => assembly.tools.map(tool => tool.name)
const change = <T>(value: ReturnType<typeof createVolatile<T>>, next: T) => updateVolatile(value, createVolatile(next))

describe('native MCP selection settings', () => {
  it('validates settings and does not parse normalized names into server/raw identities', () => {
    expect(Config({} as never).toolLimit.get()).toBe(MCP_SELECTION_DEFAULTS.toolLimit)
    for (const values of [{ toolLimit: -1 }, { minProbability: 1.1 }, { waitMs: 0 }, { pinnedTools: ['mcp__*'] }]) expect(() => Config(values as never)).toThrow()
    expect(isMcpPublicName('mcp__server__with__underscores__raw_name_123456789abc')).toBe(true)
    expect(isMcpPublicName('mcp__server__tool.with.dot')).toBe(false)
    expect(isMcpPublicName('mcp__s__' + 'x'.repeat(64))).toBe(false)
  })
})

// DSH 0.2.3-alpha.2 made tool executors root tool registries (tool-registry-roots): `ctx.tools.schemas()` is gone and
// declarations are attached after the `system-prompt/assemble` waterfall, so no public hook narrows definitions without
// also denying execution. The feature therefore stays listed but inactive on DSH 0.3, and the Host is left untouched.
describe('DSH 0.3 root tool registries, which own tool declarations', () => {
  it('lists the feature as unavailable with its reason and registers no recovery tools or hooks', async () => {
    const f = await fixture()
    expect(typeof (f.ctx.tools as unknown as { schemas?: unknown }).schemas).toBe('undefined')
    // The Jev page renders `settingsDescription` under its localized text, so the reason reaches the user.
    expect(f.features).toEqual([{ id: 'mcp-selection', name: 'MCP tool selection',
      description: 'Select native MCP tool definitions for the current task without changing permissions',
      settingsDescription: expect.stringMatching(UNAVAILABLE) }])
    expect(f.subscribed).toEqual([])
    expect(f.followsFeatureState()).toBe(false)
    for (const name of ['mcp_catalog', 'mcp_load']) {
      expect(f.ctx.tools.get(name, f.agent)).toBeUndefined()
      const result = await f.invoke(name, name === 'mcp_load' ? { names: [A] } : {})
      expect(result.isError).toBe(true)
      expect(result.content).toEqual([expect.objectContaining({ type: 'text', text: expect.stringContaining(`unknown tool "${name}"`) })])
    }
  })

  it('keeps every native MCP definition, the prompt waterfall and execution unchanged while enabled', async () => {
    const f = await fixture()
    const host = await fixture('native', { mount: false })
    const presented: PromptPresentation[] = []
    f.ctx.on('system-prompt/assemble', async (_assembly, _context, next) => {
      const result = await next(); presented.push(result); return result
    }, { prepend: true })
    const first = await f.step([user('inspect beta')])
    const unmodified = await host.step([user('inspect beta')])
    expect(names(first)).toEqual(names(unmodified))
    expect(names(first)).toEqual(expect.arrayContaining([A, B, 'read']))
    expect(names(first)).not.toContain('mcp_catalog')
    expect(names(first)).not.toContain('mcp_load')
    expect(first.sections).toEqual(unmodified.sections)
    // The waterfall carries no declarations to rate on this Host.
    expect(presented).toHaveLength(1)
    expect(presented[0]).not.toHaveProperty('tools')
    expect(names(await f.step())).toEqual(names(unmodified))
    expect(f.judge).not.toHaveBeenCalled()
    expect(f.receipt).not.toHaveBeenCalled()
    expect(f.notices()).toEqual([])
    expect((await f.invoke(A)).isError).toBe(false)
    expect(f.executed).toHaveBeenCalledTimes(1)
  })

  it('ignores feature toggles, settings, pins and registry changes for every Agent', async () => {
    const f = await fixture()
    const second = await f.harness.create(SessionId('two'))
    f.enabled(false)
    f.enabled(true)
    change(f.config.pinnedTools, [A])
    change(f.config.toolLimit, 0)
    change(f.config.allowZero, false)
    change(f.config.maxRequestChars, 2048)
    f.removeA(); f.register(A, 'changed description')
    f.register('mcp__burp__new')
    for (const target of [f.agent, second]) {
      const message = user('same task')
      const assembly = await f.step([message], target)
      expect(names(assembly).filter(isMcpPublicName).sort()).toEqual([A, B, 'mcp__burp__new'].sort())
      expect(assembly.tools.find(tool => tool.name === A)?.description).toBe('changed description')
      expect(f.notices(target)).toEqual([])
    }
    expect(f.judge).not.toHaveBeenCalled()
  })

  it('leaves scoped restrictions and guards to the Host even with a pinned definition', async () => {
    const f = await fixture()
    change(f.config.pinnedTools, [A])
    const restore = f.agent.ctx.tools.restrict({ deny: [A] })
    expect(names(await f.step([user('task')]))).not.toContain(A)
    expect((await f.invoke(A)).isError).toBe(true)
    restore()
    f.ctx.tools.guard(exec => exec.name === A ? 'original permission denied' : undefined)
    expect(names(await f.step())).toContain(A)
    expect((await f.invoke(A)).isError).toBe(true)
    expect(f.executed).not.toHaveBeenCalled()
    expect(f.judge).not.toHaveBeenCalled()
  })

  // Harness 0.2.1-rc.1 removed the combined `both` tool presentation; ptc keeps the Host's own `run_code` in front.
  it.each(['ptc'] as const)('keeps %s wire definitions and sections unchanged', async mode => {
    const f = await fixture(mode)
    f.enabled(false)
    const baseline = await f.assemble()
    f.enabled(true)
    const actual = await f.step([user('task')])
    expect(actual.tools).toEqual(baseline.tools)
    expect(actual.sections).toEqual(baseline.sections)
    // The program bindings stay behind the PTC root; the loop test checks the SDK the model receives.
    expect(names(actual)).toEqual(['run_code'])
    expect(f.judge).not.toHaveBeenCalled()
  })
})

describe('Hosts whose tool executor owns declarations (DSH 0.2.2)', () => {
  it('stays inactive, with no recovery tools or hooks, when the Host tool executor owns declarations', () => {
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const features: Array<{ id: string; description: string; settingsDescription?: string }> = []
    const registerTool = vi.fn(() => () => {})
    ctx.provide('jev', { registerFeature: (feature: (typeof features)[number]) => { features.push(feature); return () => {} },
      isFeatureEnabled: () => true, onFeatureStateChange: () => () => {} } as never)
    // `resolve` is the step-activation API of Hosts whose executor owns tool declarations.
    ctx.provide('tools', { resolve: async () => ({}), register: registerTool, get: () => undefined, schemas: () => [] } as never)
    ctx.provide('settings', { configure: () => () => {} } as never)
    const on = vi.fn()
    ;(ctx as unknown as { on: unknown }).on = on
    apply(ctx, Config({} as never))
    // The Jev page renders `settingsDescription` under its localized text, so the reason reaches the user.
    expect(features).toEqual([expect.objectContaining({ id: 'mcp-selection', settingsDescription: expect.stringMatching(/^Unavailable on this Host/) })])
    expect(registerTool).not.toHaveBeenCalled()
    expect(on).not.toHaveBeenCalled()
  })
})
