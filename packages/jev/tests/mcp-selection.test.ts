import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { createVolatile, updateVolatile } from '@deepseek-ai/cosmokit'
import { agentEvents, type Agent } from '@deepseek-ai/dsh-agent'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, ToolCallId, type UserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { PtcRuntime, type PtcRunRequest, type PtcRunSpec, type PtcRunResult } from '@deepseek-ai/dsh-ptc-runtime'
import Subagents from '@deepseek-ai/dsh-subagent'
import { defineTool } from '@deepseek-ai/dsh-tools'
import * as mcpSelection from '../src/mcp-selection.ts'
import { apply, Config, isMcpPublicName } from '../src/mcp-selection.ts'
import { MCP_SELECTION_DEFAULTS } from '../src/mcp-selection-types.ts'
import type { JevJudgeOnceOptions, JevJudgeOnceResult } from '../src/index.ts'
import type { JevActionReceipt, JevRequest } from '../src/types.ts'

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
/** The public tool a question rates, read from its own prompt rather than a positional index. */
const toolOf = (question: JevRequest['questions'][number]): string => /Tool: (\S+)\. Description:/.exec(String(question.prompt))![1]!
const A = 'mcp__burp__alpha'
const B = 'mcp__burp__beta'
const HELPERS = ['mcp_catalog', 'mcp_load']
/** Since DSH 0.2.3-alpha.2 the root registry, not a runtime `mode`, selects the presentation (tool-registry-roots). */
type ToolPresentationMode = 'native' | 'ptc'
class Runtime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'test'
  resolve(request: PtcRunRequest): PtcRunSpec { return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: 1000 } }
  // DSH 0.2.2-rc.1 replaced returned `logs` with ordered `output` (ptc-inspect-output).
  async run(): Promise<PtcRunResult> { return { output: [], value: null } }
}
/** Let the background judgment, its receipt and the idle-Agent application settle. */
const settle = () => new Promise<void>(resolve => setImmediate(resolve))

async function fixture(mode: ToolPresentationMode = 'native', options: { mount?: boolean } = {}) {
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode } })
  if (mode !== 'native') await ctx.plugin(Runtime)
  const harness = await mountAgentLoopTestHarness(ctx)
  // Since DSH 0.2.2-rc.2 live roots come from the subagent tree (`ctx.subagents.rootOf`).
  await ctx.plugin(Subagents)
  ctx.provide('settings', { configure: () => () => {} } as never)
  let on = true
  let listener: (() => void) | undefined
  let failure: string | undefined
  let beforeAdopt: (() => void) | undefined
  const requests: JevRequest[] = []
  const scores: Record<string, number> = { [A]: 0.1, [B]: 0.9 }
  const judge = vi.fn(async (options: JevJudgeOnceOptions): Promise<JevJudgeOnceResult> => {
    const request = await options.refresh(options.signal!)
    requests.push(request)
    const operationId = `op-${requests.length}`
    if (failure !== undefined) return { kind: 'failed', operationId, failure: { code: 'SERVER', message: failure } }
    const response = { answers: request.questions.map(question => ({ id: question.id, kind: 'noul' as const, probability: scores[toolOf(question)] ?? 0.9 })) }
    beforeAdopt?.()
    const current = options.canAdopt === undefined ? true : await options.canAdopt(response, options.signal!)
    if (current !== true) return { kind: 'not-adopted', operationId, reason: current || 'stale' }
    return { kind: 'ok', operationId, attemptId: 'attempt', response }
  })
  const receipts: JevActionReceipt[] = []
  const features: Array<{ id: string; name: string; description: string; settingsDescription?: string }> = []
  ctx.provide('jev', { registerFeature: (feature: (typeof features)[number]) => { features.push(feature); return () => {} }, isFeatureEnabled: () => on,
    onFeatureStateChange: (value: () => void) => { listener = value; return () => { listener = undefined } },
    judgeOnce: judge, writeReceipt: async (_id: string, receipt: JevActionReceipt) => { receipts.push(receipt) },
  } as never)
  const config = {
    toolLimit: createVolatile(1), minProbability: createVolatile(0.5), allowZero: createVolatile(true),
    pinnedTools: createVolatile<string[]>([]), waitMs: createVolatile(1000), maxRequestChars: createVolatile(48000),
  }
  const plugin = options.mount === false ? undefined
    : await ctx.plugin({ name: 'jev-mcp-selection-fixture', inject: mcpSelection.inject, apply: (pluginCtx: Context) => apply(pluginCtx, config) })
  const executed = vi.fn(async () => 'ok')
  const register = (name: string, description = name) => ctx.tools.register(defineTool({ name, description,
    parameters: {}, output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] }, execute: executed }))
  register(A)
  register(B)
  register('read')
  const agent = await harness.create(SessionId('one'))
  let sequence = 0
  // Since DSH 0.2.3-alpha.2 `ctx.tools.execute` takes a model-direct batch (tool-registry-roots).
  const invoke = async (name: string, args: object = {}, target = agent) => (await ctx.agents.withInitiator(target, () => ctx.tools.execute({
    calls: [{ type: 'tool-call', id: ToolCallId(`call-${++sequence}`), name, arguments: JSON.stringify(args) }],
    signal: new AbortController().signal, agent: target,
  }))).results[0]!.result
  /** The definitions a model step captured for this Agent now would declare. */
  const visible = (target: Agent = agent) => ctx.tools.getAll(target).map(tool => tool.name).sort()
  const step = async (pending: UserMessage[] = [], target = agent) => {
    const decision = await agentEvents(ctx, target).waterfall('agent/pre-step', {
      messages: pending, turn: 1, step: 1, signal: new AbortController().signal, modelSelection: { provider: 'test', model: 'test' },
    }, () => Promise.resolve({ kind: 'enter' as const, messages: pending }))
    if (decision.kind === 'enter') for (const message of decision.messages) target.session.append('user/message', message, { surfaceOp: 'append' })
    await settle()
    return decision
  }
  const notices = (target: Agent = agent) => target.session.deriveMessages().filter(m => m.role === 'user' && m.source.kind === 'jev-mcp-selection')
  return { ctx, harness, agent, config, scores, requests, judge, receipts, features, register, executed, invoke, visible, step, notices, plugin,
    fail: (message: string | undefined) => { failure = message },
    beforeAdopt: (hook: (() => void) | undefined) => { beforeAdopt = hook },
    followsFeatureState: () => listener !== undefined, enabled: (value: boolean) => { on = value; listener?.() } }
}
const change = <T>(value: ReturnType<typeof createVolatile<T>>, next: T) => updateVolatile(value, createVolatile(next))
const textOf = (message: { content: readonly { type: string; text?: string }[] }) => message.content.map(block => block.text ?? '').join('')

describe('native MCP selection settings', () => {
  it('validates settings and does not parse normalized names into server/raw identities', () => {
    expect(Config({} as never).toolLimit.get()).toBe(MCP_SELECTION_DEFAULTS.toolLimit)
    for (const values of [{ toolLimit: -1 }, { minProbability: 1.1 }, { waitMs: 0 }, { pinnedTools: ['mcp__*'] }]) expect(() => Config(values as never)).toThrow()
    expect(isMcpPublicName('mcp__server__with__underscores__raw_name_123456789abc')).toBe(true)
    expect(isMcpPublicName('mcp__server__tool.with.dot')).toBe(false)
    expect(isMcpPublicName('mcp__s__' + 'x'.repeat(64))).toBe(false)
  })
})

// DSH 0.2.3-alpha.2 made tool executors root tool registries (tool-registry-roots): each model step declares the entries
// `ctx.tools.getAll(agent)` returns when it is captured. Selection narrows them with an Agent-scoped restriction.
describe('MCP selection through Agent-scoped tool restrictions (DSH 0.3)', () => {
  it('narrows an idle root Agent after the judgment, offers recovery helpers and leaves other Agents unchanged', async () => {
    const f = await fixture()
    expect(f.features).toEqual([{ id: 'mcp-selection', name: 'MCP tool selection',
      description: 'Select native MCP tool definitions for the current task; omitted definitions stay loadable on demand' }])
    expect(f.visible()).toEqual([A, B, 'read'])
    const first = await f.step([user('inspect beta')])
    // The step that started the judgment keeps what it captured; no notice is claimed for it.
    expect(first.kind === 'enter' && first.messages.some(message => message.source.kind === 'jev-mcp-selection')).toBe(false)
    expect(f.judge).toHaveBeenCalledTimes(1)
    expect(f.requests[0]!.state).toEqual({ context: [{ role: 'user', text: 'inspect beta' }] })
    expect(f.requests[0]!.questions.map(toolOf)).toEqual([A, B])
    expect(f.visible()).toEqual([B, ...HELPERS, 'read'])
    expect(f.receipts).toEqual([expect.objectContaining({ id: 'mcp-definition-proposal', status: 'observed' })])
    expect(JSON.parse(f.receipts[0]!.reason!)).toMatchObject({ mode: 'native', stage: 'agent-restriction', selected: [B], appliesFrom: 'next-model-step' })
    const other = await f.harness.create(SessionId('other'))
    expect(f.visible(other)).toEqual([A, B, 'read'])

    // The next step declares the narrowed list and tells the model once how to recover omissions.
    await f.step()
    await f.step()
    expect(f.judge).toHaveBeenCalledTimes(1)
    expect(f.notices()).toHaveLength(1)
    expect(textOf(f.notices()[0]!)).toContain('1 of 2 eligible MCP tools are declared')
    expect((await f.invoke(B)).isError).toBe(false)

    const catalog = await f.invoke('mcp_catalog', { query: 'ALPHA' })
    expect(JSON.parse((catalog.content[0] as { text: string }).text)).toMatchObject({ total: 1, tools: [{ name: A, description: A }] })
    const rejected = await f.invoke('mcp_load', { names: ['mcp__burp__missing'] })
    expect(JSON.parse((rejected.content[0] as { text: string }).text)).toMatchObject({ loaded: [], rejected: ['mcp__burp__missing'] })
    expect(f.visible()).toEqual([B, ...HELPERS, 'read'])
    const loaded = await f.invoke('mcp_load', { names: [A] })
    expect(JSON.parse((loaded.content[0] as { text: string }).text)).toMatchObject({ loaded: [A] })
    // An idle Agent has no step in flight, so the load applies at once; a running one waits for the step boundary.
    expect(f.visible()).toEqual([A, B, 'read'])
    await f.step()
    expect(f.notices()).toHaveLength(1)
    expect(f.judge).toHaveBeenCalledTimes(1)
    expect(f.executed).toHaveBeenCalledTimes(1)
  })

  it('judges each new request again, clears explicit loads, and keeps the previous list until the result', async () => {
    const f = await fixture()
    change(f.config.toolLimit, 0)
    f.scores[A] = 0.95
    await f.step([user('first request')])
    // A zero automatic budget with allowZero keeps no MCP definition.
    expect(f.visible()).toEqual([...HELPERS, 'read'])
    await f.invoke('mcp_load', { names: [B] })
    expect(f.visible()).toEqual([B, ...HELPERS, 'read'])
    change(f.config.toolLimit, 1)
    await f.step([user('second request')])
    expect(f.judge).toHaveBeenCalledTimes(2)
    expect(f.requests[1]!.state).toEqual({ context: [{ role: 'user', text: 'first request' }, { role: 'user', text: 'second request' }] })
    expect(f.visible()).toEqual([A, ...HELPERS, 'read'])
    // Pins stay in the list regardless of scores or explicit loads.
    change(f.config.pinnedTools, [B])
    await f.step([user('third request')])
    expect(f.visible()).toEqual([A, B, 'read'])
  })

  it('restores the Host list when disabled, and judges again on the next step after re-enabling', async () => {
    const f = await fixture()
    await f.step([user('inspect beta')])
    expect(f.visible()).toEqual([B, ...HELPERS, 'read'])
    expect(f.followsFeatureState()).toBe(true)
    f.enabled(false)
    expect(f.visible()).toEqual([A, B, 'read'])
    await f.step()
    expect(f.judge).toHaveBeenCalledTimes(1)
    expect(f.visible()).toEqual([A, B, 'read'])
    f.enabled(true)
    await f.step()
    expect(f.judge).toHaveBeenCalledTimes(2)
    expect(f.visible()).toEqual([B, ...HELPERS, 'read'])
    // Unloading the plugin releases the Agent mask and the helpers.
    await f.plugin!.dispose()
    expect(f.visible()).toEqual([A, B, 'read'])
  })

  it('keeps the Host list on failure, oversized input, invalid budgets and answers that became stale', async () => {
    const failed = await fixture()
    failed.fail('Jev request failed')
    await failed.step([user('inspect beta')])
    expect(failed.judge).toHaveBeenCalledTimes(1)
    expect(failed.visible()).toEqual([A, B, 'read'])
    expect(failed.receipts).toEqual([])
    await failed.step()
    expect(failed.judge).toHaveBeenCalledTimes(1) // ordinary steps never repeat a settled judgment

    const oversized = await fixture()
    change(oversized.config.maxRequestChars, 2048)
    oversized.register('mcp__burp__large', 'x'.repeat(4096))
    await oversized.step([user('inspect beta')])
    expect(oversized.judge).not.toHaveBeenCalled()
    expect(oversized.visible()).toEqual([A, B, 'mcp__burp__large', 'read'])

    const noBudget = await fixture()
    change(noBudget.config.toolLimit, 0)
    change(noBudget.config.allowZero, false)
    await noBudget.step([user('inspect beta')])
    expect(noBudget.judge).not.toHaveBeenCalled()
    expect(noBudget.visible()).toEqual([A, B, 'read'])

    const stale = await fixture()
    stale.beforeAdopt(() => { change(stale.config.minProbability, 0.6) })
    await stale.step([user('inspect beta')])
    expect(stale.judge).toHaveBeenCalledTimes(1)
    expect(stale.visible()).toEqual([A, B, 'read'])
  })

  it('leaves Host restrictions, guards and on-demand loaders in force', async () => {
    const f = await fixture()
    f.register('mcp__deferred__load_tools')
    change(f.config.pinnedTools, [A])
    const restore = f.agent.ctx.tools.restrict({ deny: [A] })
    await f.step([user('task')])
    // The loader is DSH's own on-demand mechanism and never a candidate.
    expect(f.requests[0]!.questions.map(toolOf)).toEqual([B])
    expect(f.visible()).toEqual([B, 'mcp__deferred__load_tools', 'read'])
    expect((await f.invoke(A)).isError).toBe(true)
    restore()
    f.ctx.tools.guard(exec => exec.name === A ? 'original permission denied' : undefined)
    expect(f.visible()).toContain(A)
    expect((await f.invoke(A)).isError).toBe(true)
    expect(f.executed).not.toHaveBeenCalled()
  })

  it('never judges a non-root Agent or a PTC root', async () => {
    const f = await fixture()
    const child = { ...f.agent, id: SessionId('not-registered') } as Agent
    await f.step([user('task')], child)
    expect(f.judge).not.toHaveBeenCalled()
    const ptc = await fixture('ptc')
    await ptc.step([user('task')])
    expect(ptc.judge).not.toHaveBeenCalled()
    expect(ptc.visible()).toEqual(['run_code'])
  })

  it('stays inert on a Host without Agent-scoped tool restrictions', () => {
    const ctx = new Context()
    cleanups.push(async () => { await ctx.fiber.dispose() })
    const features: Array<{ id: string; description: string; settingsDescription?: string }> = []
    const registerTool = vi.fn(() => () => {})
    ctx.provide('jev', { registerFeature: (feature: (typeof features)[number]) => { features.push(feature); return () => {} },
      isFeatureEnabled: () => true, onFeatureStateChange: () => () => {} } as never)
    ctx.provide('tools', { register: registerTool, include: registerTool, get: () => undefined, getAll: () => [] } as never)
    ctx.provide('settings', { configure: () => () => {} } as never)
    const on = vi.fn()
    ;(ctx as unknown as { on: unknown }).on = on
    apply(ctx, Config({} as never))
    expect(features).toEqual([expect.objectContaining({ id: 'mcp-selection', settingsDescription: expect.stringMatching(/^Unavailable on this Host/) })])
    expect(registerTool).not.toHaveBeenCalled()
    expect(on).not.toHaveBeenCalled()
  })
})
