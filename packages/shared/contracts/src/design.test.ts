import { describe, expect, it } from 'vitest'
import { AGENT_TOOL_CONTRACT } from './agent-tools.ts'
import { DESIGN_CONTRACT } from './design-contract.ts'
import { catalogManifestSchema, designAppMessageSchema, designEndpoints, designRunnerMessageSchema, type DesignRequest } from './index.ts'

describe('Design catalog', () => {
  const story = { id: 'empty', title: 'Empty', props: {}, path: 'viewer/empty/' }
  const component = { id: 'list', title: 'List', source: 'src/List.vue', group: 'Data', notes: '', props: [], stories: [story] }
  const manifest = { version: 1, components: [component] }

  it('accepts a relative viewer path and resolves ids unambiguously', () => {
    expect(catalogManifestSchema.parse(manifest)).toEqual(manifest)
    expect(catalogManifestSchema.safeParse({ ...manifest, components: [component, component] }).success).toBe(false)
    expect(catalogManifestSchema.safeParse({ ...manifest, components: [{ ...component, stories: [story, story] }] }).success).toBe(false)
  })

  it.each(['/x', '../x', 'a/../x', 'a/./x', 'C:/x', 'a\\x', '//host/x', 'https://host/x', 'javascript:alert(1)', '%2e%2e/x', 'a//b', 'a\nx'])('rejects unsafe source and viewer paths %j', (path) => {
    for (const value of [{ ...component, source: path }, { ...component, stories: [{ ...story, path }] }]) {
      expect(catalogManifestSchema.safeParse({ ...manifest, components: [value] }).success).toBe(false)
    }
  })

  it('checks the message body used by the mock and the service', () => {
    const request: DesignRequest<'POST /sessions/:id/messages'> = { params: { id: 's' }, body: { text: 'Add an empty state' } }
    const { body } = designEndpoints['POST /sessions/:id/messages']
    expect(body.parse(request.body)).toEqual(request.body)
    expect(body.safeParse({ text: ' ' }).success).toBe(false)
  })
})

describe('Design capability', () => {
  const checkout = { repository: 'owner/app', commit: 'a'.repeat(40), timeoutSeconds: 30 }
  const declaration = { command: 'pnpm catalog', stories: 'src/**/*.stories.ts', folder: 'dist', declaredIn: 'CLAUDE.md' }
  const build = { status: 'succeeded', bundle: { dataBase64: 'YWJj' }, log: '' }

  it('pairs a lease-free catalog build with its upload', () => {
    const job = { kind: 'catalog_build', buildId: 'b', declaration, ...checkout }
    const result = { kind: job.kind, buildId: job.buildId, build }
    expect(designAppMessageSchema.parse({ type: 'job.request', job })).toMatchObject({ job })
    expect(designRunnerMessageSchema.parse({ type: 'job.result', result })).toMatchObject({ result })
    expect(DESIGN_CONTRACT).toMatch(/^[a-f0-9]{16}$/)
    expect(DESIGN_CONTRACT).not.toBe(AGENT_TOOL_CONTRACT)
  })

  it('requires a fencing epoch for turn placement, push, transcript and upload', () => {
    const lease = { sessionId: 's', turnId: 't', epoch: 2 }
    const job = {
      kind: 'session_turn', ...checkout, ...lease, declaration, branch: 'design/session-s',
      runtime: 'codex', model: null, systemPrompt: '', prompt: 'Edit', resumeSessionId: null, fallbackPrompt: null, idleSeconds: 10
    }
    const result = {
      kind: job.kind, ...lease, build, commit: checkout.commit, agentSessionId: 'a',
      transcript: [{ type: 'message', text: 'Done' }], exit: { kind: 'exited', code: 0 },
      outcome: { kind: 'completed', summary: 'Added story' }, touched: []
    }
    const push = { type: 'push.request', ...lease, commit: checkout.commit }
    expect(designAppMessageSchema.parse({ type: 'job.request', job })).toMatchObject({ job })
    expect(designRunnerMessageSchema.parse(push)).toEqual(push)
    expect(designRunnerMessageSchema.parse({ type: 'job.result', result })).toMatchObject({ result })
    expect(designAppMessageSchema.safeParse({ type: 'job.request', job: { ...job, epoch: undefined } }).success).toBe(false)
    expect(designAppMessageSchema.safeParse({ type: 'job.request', job: { ...job, branch: 'design/session-other' } }).success).toBe(false)
    expect(designRunnerMessageSchema.safeParse({ ...push, epoch: undefined }).success).toBe(false)
    expect(designRunnerMessageSchema.safeParse({ type: 'job.result', result: { ...result, epoch: undefined } }).success).toBe(false)
  })
})
