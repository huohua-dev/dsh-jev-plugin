/** Offline integration against the published DSH AgentLoop, not fabricated hook events or Agents. */
import { createServer } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import { mountAgentLoopTestDependencies } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type StreamChunk, type ToolSchema } from '@deepseek-ai/dsh-llm'
import { PtcRuntime, type PtcRunRequest, type PtcRunResult, type PtcRunSpec } from '@deepseek-ai/dsh-ptc-runtime'
import { SessionId } from '@deepseek-ai/dsh-session'
import Storage from '@deepseek-ai/dsh-storage'
import { DomainFacility } from '@deepseek-ai/dsh-storage-domain'
import Subagents from '@deepseek-ai/dsh-subagent'
import { JsonStorageBackend } from '@deepseek-ai/dsh-storage-json'
import { defineTool } from '@deepseek-ai/dsh-tools'
import UserQuestions from '@deepseek-ai/dsh-user-questions'
import JevService from '../src/index.ts'
import * as mcpSelection from '../src/mcp-selection.ts'

/** Since DSH 0.2.3-alpha.2 the root registry, not a runtime `mode`, selects the presentation (tool-registry-roots). */
type ToolPresentationMode = 'native' | 'ptc'
const SELECTED = 'mcp__fixture__search'
const OMITTED = 'mcp__fixture__fetch'
const UNRELATED = 'mcp__fixture__calendar'
const MCP_NAMES = [SELECTED, OMITTED, UNRELATED]
const user = (text: string) => createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text }] })
const names = (tools: readonly ToolSchema[] | undefined) => (tools ?? []).map(tool => tool.name)
const text = (value: string): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'text' },
  { type: 'block-end', index: 0, block: { type: 'text', text: value } },
  { type: 'finish', reason: { kind: 'stop' } },
]
const call = (id: string, name: string, args: object = {}): StreamChunk[] => [
  { type: 'block-start', index: 0, blockType: 'tool-call' },
  { type: 'block-end', index: 0, block: { type: 'tool-call', id: ToolCallId(id), name, arguments: JSON.stringify(args) } },
  { type: 'finish', reason: { kind: 'tool-calls' } },
]
class Model extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  /** Optional wait before answering a request index, so a test can order the background judgment against a step. */
  readonly gates = new Map<number, () => Promise<void>>()
  constructor(private readonly script: StreamChunk[][]) { super() }
  async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(request)
    await this.gates.get(this.requests.length - 1)?.()
    const reply = this.script.shift()
    if (!reply) throw new Error('MCP integration model script exhausted')
    yield* reply
  }
}
/** Supplies only the public language contract needed by the real PTC/both presenter. */
class UnusedPtcRuntime extends PtcRuntime {
  readonly language = 'typescript'
  readonly isolation = 'test'
  resolve(request: PtcRunRequest): PtcRunSpec {
    return { ...request, cwd: request.cwd ?? process.cwd(), timeoutMs: request.timeoutMs ?? 1000 }
  }
  async run(_request: PtcRunRequest): Promise<PtcRunResult> {
    throw new Error('These presentation-only tests must never execute PTC code')
  }
}
interface Wire {
  state: {
    context: { role: 'user'; text: string }[]
  }
  questions: Record<string, { type: string; instructions: string }>
}
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  const failures: unknown[] = []
  for (const cleanup of cleanups.splice(0).reverse()) {
    try { await cleanup() } catch (error) { failures.push(error) }
  }
  vi.restoreAllMocks()
  if (failures.length) throw new AggregateError(failures, 'MCP integration cleanup failed')
})

async function fixture(script: StreamChunk[][], options: {
  enabled?: boolean
  mountSelection?: boolean
  mode?: ToolPresentationMode
  fault?: 'http' | 'malformed'
} = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'jev-mcp-loop-'))
  // The cleanup target is exactly the temporary directory returned above, never a user path.
  if (resolve(dir) !== dir || !dir.startsWith(join(tmpdir(), 'jev-mcp-loop-'))) throw new Error('Unexpected fixture directory')
  cleanups.push(() => rm(dir, { recursive: true, force: true }))
  const requests: Wire[] = []
  const duringHttp: { visibleUsers: string[]; mainRequests: number }[] = []
  let observe = () => ({ visibleUsers: [] as string[], mainRequests: 0 })
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(Buffer.from(chunk))
    const wire = JSON.parse(Buffer.concat(chunks).toString()) as Wire
    requests.push(wire)
    duringHttp.push(observe())
    // Each question names the tool it rates; the fixture scores by that text, never by position.
    const answers = Object.fromEntries(Object.entries(wire.questions).map(([id, question]) => [id,
      { noul: question.instructions.includes(`Tool: ${SELECTED}.`) ? 0.95 : 0.05 }]))
    response.writeHead(options.fault === 'http' ? 503 : 200, { 'content-type': 'application/json' })
    response.end(JSON.stringify({ answers: options.fault === 'malformed' ? {} : answers }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  cleanups.push(async () => {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  })
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Fixture requires a loopback TCP port')
  const ctx = new Context()
  cleanups.push(async () => { await ctx.fiber.dispose() })
  // The directory owner lets the subagent tree answer `rootOf`, which identifies live roots since DSH 0.2.2-rc.2.
  await mountAgentLoopTestDependencies(ctx, { workingDirectory: true, tools: { mode: options.mode ?? 'native' } })
  if (options.mode && options.mode !== 'native') await ctx.plugin(UnusedPtcRuntime)
  await ctx.plugin(Storage)
  await ctx.plugin(UserQuestions)
  await ctx.plugin(AgentLoop, {})
  await ctx.plugin(Subagents)
  const backend = new JsonStorageBackend(join(dir, 'storage'))
  const unregister = ctx.storage.backend.register('json', backend)
  const facility = new DomainFacility(ctx, { backend: 'json' })
  ctx.provide('storageDomain', facility)
  // Dispose consumers before closing their storage; teardown runs in reverse order.
  cleanups.pop()
  cleanups.push(async () => {
    await ctx.fiber.dispose()
    unregister()
    await facility.closeAll()
    await backend.close()
  })
  ctx.provide('profileContext', { dir: join(dir, 'profile') } as never)
  ctx.provide('settings', { configure: () => () => {} } as never)
  ctx.provide('credentials', { resolve: async () => ({ value: 'localhost-only-dummy', source: 'fixture' }) } as never)
  await ctx.plugin(JevService, {
    baseUrl: `http://127.0.0.1:${address.port}/v1/systemone`, model: 'offline-fixture',
    credentialRef: 'FIXTURE_ONLY', timeoutMs: 5000,
    features: options.enabled ? { 'mcp-selection': true } : {},
  })
  if (options.mountSelection !== false) await ctx.plugin(mcpSelection, { toolLimit: 1, minProbability: 0.5, waitMs: 5000 })
  const executions: string[] = []
  for (const name of [...MCP_NAMES, 'probe']) {
    ctx.tools.register(defineTool({
      name, description: `Offline fixture ${name}; no MCP server is connected`, parameters: {},
      output: { schema: { type: 'string' }, render: (_args, value) => [{ type: 'text', text: value }] },
      execute: async () => { executions.push(name); return `fixture executed ${name}` },
    }))
  }
  const model = new Model(script)
  ctx.llm.registerAdapter(['mcp-loop-fixture'], model)
  const errors: unknown[] = []
  const asks: unknown[] = []
  ctx.on('agent/error', ({ error }) => { errors.push(error) })
  ctx.on('user-questions/request', async request => {
    asks.push(request)
    return { answers: [{ id: 'jev-resolution', selected: ['取消 / Cancel'] }] }
  })
  const agent = await ctx.agentLoop.create(SessionId('mcp-selection-loop'),
    { provider: 'mcp-loop-fixture', model: 'scripted' }, { cwd: dir })
  observe = () => ({
    visibleUsers: agent.session.deriveMessages().filter(message => message.role === 'user' && message.source.kind === 'user').map(message => message.id),
    mainRequests: model.requests.length,
  })
  return {
    ctx, agent, model, requests, duringHttp, executions, errors, asks,
    records: () => ctx.jev.listRecords({ sessionId: agent.session.id, limit: 100 }),
    /** Hold a model request until the background judgment has settled with the given receipt count. */
    gate: (index: number, receipts = 1) => model.gates.set(index, () => vi.waitFor(async () => {
      const items = (await ctx.jev.listRecords({ sessionId: agent.session.id, limit: 100 })).items
      const details = await Promise.all(items.map(item => ctx.jev.getRecord(item.id)))
      expect(details.reduce((sum, record) => sum + (record?.receipts.length ?? 0), 0)).toBeGreaterThanOrEqual(receipts)
    }, { timeout: 5000, interval: 10 }).then(() => {})),
    headers: () => agent.session.snapshotEvents().filter(event => event.type === 'request/header'),
    run: async (prompt: string) => { agent.followup(user(prompt)); await agent.whenIdle() },
  }
}

const developerTools = (h: { agent: { session: { snapshotEvents(): readonly { type: string; data: unknown }[] } } }) =>
  h.agent.session.snapshotEvents().filter(event => event.type === 'developer/message')
    .map(event => (event.data as { message: { content: { type: string; toolName: string }[] } }).message.content
      .map(block => `${block.type === 'tool-addition' ? '+' : '-'}${block.toolName}`).sort())
const notices = (h: { agent: { session: { deriveMessages(): readonly { role: string; source: { kind: string } }[] } } }) =>
  h.agent.session.deriveMessages().filter(message => message.role === 'user' && message.source.kind === 'jev-mcp-selection')
const HELPERS = ['mcp_catalog', 'mcp_load']

describe('native MCP selection through the published AgentLoop (offline)', () => {
  // DSH 0.2.3-alpha.2 made tool executors root tool registries (tool-registry-roots): each step declares the entries
  // `ctx.tools.getAll(agent)` returns when it is captured, before any async hook runs. The judgment therefore runs in
  // the background and its Agent-scoped restriction applies from the next captured step.
  it('narrows from the next step, recovers an omission on request, and records actual Session evidence', async () => {
    const h = await fixture([
      call('first', 'probe'),
      call('catalog', 'mcp_catalog', { query: 'fetch' }),
      call('load', 'mcp_load', { names: [OMITTED] }),
      call('recovered-tool', OMITTED),
      text('Recovered definition executed through the original tool pipeline.'),
      text('Second request answered with the previous list.'),
    ], { enabled: true })
    h.gate(0)
    const promptText = 'Find the document and fetch its complete body: first-turn-sentinel.'
    const prompt = user(promptText)
    h.agent.followup(prompt)
    await h.agent.whenIdle()
    expect(h.errors).toEqual([])
    expect(h.asks).toEqual([])
    expect(h.requests).toHaveLength(1)
    expect(h.requests[0]!.state.context).toEqual([{ role: 'user', text: promptText }])
    // One question per eligible definition, each carrying its own name and description.
    const rated = Object.values(h.requests[0]!.questions).map(question => /Tool: (\S+)\. Description:/.exec(question.instructions)?.[1])
    expect(rated).toEqual([...MCP_NAMES].sort())
    expect(JSON.stringify(h.requests[0]!.state)).not.toContain(SELECTED) // tool text is never duplicated into shared state
    expect(h.model.requests).toHaveLength(5)
    const schemas = h.model.requests.map(request => names(request.tools))
    // The step that started the judgment keeps its captured list.
    expect(schemas[0]).toEqual([...MCP_NAMES, 'probe'].sort())
    expect(schemas.slice(1, 3)).toEqual(Array.from({ length: 2 }, () => [SELECTED, ...HELPERS, 'probe']))
    expect(schemas.slice(3)).toEqual(Array.from({ length: 2 }, () => [OMITTED, SELECTED, ...HELPERS, 'probe']))
    expect(h.executions).toEqual(['probe', OMITTED]) // catalog/load never execute or connect an MCP service
    expect(JSON.stringify(h.model.requests[2]!.messages)).toContain(OMITTED)
    expect(JSON.stringify(h.model.requests[3]!.messages)).toContain('from the next model step')
    expect(h.agent.session.deriveMessages().filter(message => message.id === prompt.id)).toHaveLength(1)
    expect(notices(h)).toHaveLength(2) // the first narrowed list and the changed explicit-load list, not every step
    // The Host records each declaration change in the request header and as tool-registry developer messages.
    const headers = h.headers()
    expect(headers).toHaveLength(3)
    expect(headers.map(header => names(header.data.header.tools))).toEqual([schemas[0], schemas[1], schemas[3]])
    expect(developerTools(h)).toEqual([
      ['+mcp_catalog', '+mcp_load', `-${OMITTED}`, `-${UNRELATED}`].sort(),
      [`+${OMITTED}`],
    ])
    const results = h.agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    expect(results).toHaveLength(4)
    expect(results.every(event => !event.data.message.isError)).toBe(true)
    expect(JSON.stringify(results[1]!.data.message)).toContain(OMITTED)
    expect(JSON.stringify(results[2]!.data.message)).toContain('loaded')
    const records = await h.records()
    expect(records.items).toHaveLength(1)
    const record = await h.ctx.jev.getRecord(records.items[0]!.id)
    expect(record).toMatchObject({ featureId: 'mcp-selection', status: 'succeeded', attempts: 1 })
    expect(record?.attemptRecords[0]?.request.state).toEqual(h.requests[0]!.state)
    expect(record?.receipts).toHaveLength(1)
    expect(record?.receipts[0]).toMatchObject({ id: 'mcp-definition-proposal', status: 'observed' })
    expect(JSON.parse(record!.receipts[0]!.reason!)).toMatchObject({
      mode: 'native', stage: 'agent-restriction', selected: [SELECTED], appliesFrom: 'next-model-step', modelReceived: 'unconfirmed',
    })

    // A new request starts with the previous list, is judged again, and drops the explicit load of the last request.
    h.gate(5, 2)
    await h.run('Check tomorrow on the calendar')
    expect(h.errors).toEqual([])
    expect(h.requests).toHaveLength(2)
    expect(names(h.model.requests[5]!.tools)).toEqual([OMITTED, SELECTED, ...HELPERS, 'probe'])
    expect(h.ctx.tools.getAll(h.agent).map(tool => tool.name).sort()).toEqual([SELECTED, ...HELPERS, 'probe'])
  })

  it('never withdraws an entry from the step that declared it, even when the selection lands mid-step', async () => {
    const h = await fixture([call('declared', OMITTED), text('The declared tool ran.')], { enabled: true })
    h.gate(0)
    await h.run('Fetch the document')
    expect(h.errors).toEqual([])
    expect(h.executions).toEqual([OMITTED])
    const results = h.agent.session.snapshotEvents().filter(event => event.type === 'tool/result')
    expect(results.map(event => event.data.message.isError)).toEqual([false])
    expect(names(h.model.requests[0]!.tools)).toEqual([...MCP_NAMES, 'probe'].sort())
    expect(names(h.model.requests[1]!.tools)).toEqual([SELECTED, ...HELPERS, 'probe'])
  })

  it('requires its independent module entry and stays disabled with default feature settings', async () => {
    const unmounted = await fixture([text('Unmodified host')], { mountSelection: false, enabled: true })
    await unmounted.run('Find and fetch a document')
    expect(await unmounted.ctx.jev.listFeatures()).toEqual([])
    expect(names(unmounted.model.requests[0]!.tools)).toEqual([...MCP_NAMES, 'probe'].sort())
    expect(unmounted.requests).toHaveLength(0)
    expect(unmounted.errors).toEqual([])
    const disabled = await fixture([call('original', OMITTED), text('Original tool still works')])
    await disabled.run('Find and fetch a document')
    expect(await disabled.ctx.jev.listFeatures()).toMatchObject([{ id: 'mcp-selection', enabled: false }])
    expect(disabled.requests).toHaveLength(0)
    expect((await disabled.records()).items).toEqual([])
    // Recovery helpers are hidden while the feature is off: every request equals the unmounted Host view.
    for (const request of disabled.model.requests) expect(names(request.tools)).toEqual([...MCP_NAMES, 'probe'].sort())
    expect(disabled.executions).toEqual([OMITTED])
    expect(disabled.errors).toEqual([])
    expect(disabled.asks).toEqual([])
    expect(notices(disabled)).toEqual([])
  })

  it.each(['http', 'malformed'] as const)('fails open once for %s faults without a model barrier or repeated judgment', async fault => {
    const h = await fixture([call('original', OMITTED), call('again', 'probe'), text('Original answer after judge failure')], { enabled: true, fault })
    await h.run('Find and fetch a document')
    await vi.waitFor(async () => { expect((await h.records()).items.map(item => item.status)).toEqual(['failed']) })
    expect(h.errors).toEqual([])
    expect(h.asks).toEqual([])
    expect(h.requests).toHaveLength(1)
    expect(h.model.requests).toHaveLength(3)
    for (const request of h.model.requests) expect(names(request.tools)).toEqual([...MCP_NAMES, 'probe'].sort())
    expect(h.executions).toEqual([OMITTED, 'probe'])
    expect(h.headers()).toHaveLength(1)
    const record = await h.ctx.jev.getRecord((await h.records()).items[0]!.id)
    expect(record).toMatchObject({ featureId: 'mcp-selection', status: 'failed', attempts: 1 })
    // The real ledger allows action receipts only for succeeded judgments.
    expect(record?.receipts).toEqual([])
    expect(notices(h)).toEqual([])
  })

  // Harness 0.2.1-rc.1 removed the combined `both` tool presentation; ptc is the case that keeps the Host's
  // own tools in front, and native selection is covered by the cases above.
  it.each(['ptc'] as const)('bypasses selection under the real %s presentation without connecting a service', async mode => {
    const h = await fixture([text('Original presentation preserved')], { enabled: true, mode })
    await h.run('Find and fetch a document')
    expect(h.errors).toEqual([])
    expect(h.asks).toEqual([])
    expect(h.requests).toHaveLength(0)
    expect((await h.records()).items).toEqual([])
    expect(h.model.requests).toHaveLength(1)
    const tools = names(h.model.requests[0]!.tools)
    expect(tools).toContain('run_code')
    for (const name of MCP_NAMES) {
      expect(tools).not.toContain(name)
      expect(JSON.stringify(h.model.requests[0]!.messages)).toContain(name) // real generated tools:sdk
    }
    expect(h.headers()[0]!.data.header.tools).toEqual(h.model.requests[0]!.tools)
    expect(h.executions).toEqual([])
  })
})
