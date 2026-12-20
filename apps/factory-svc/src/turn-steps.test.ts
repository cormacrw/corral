import type { PlanSessionDetail } from '@corral/contracts'
import { schema } from '@corral/db'
import { afterAll, beforeAll, expect, it } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'

const { conversations, turns } = schema

let t: TestApp

beforeAll(async () => {
  t = await createTestApp('pglite')
})

afterAll(async () => {
  await t?.close()
})

// The web hides "N steps" for a turn that took none without loading its transcript
it('reads each ended turn\'s step count with the conversation, counted as the transcript shows them', async () => {
  const project = await t.createProject()
  const [conversation] = await t.db.insert(conversations).values({ projectId: project.id, title: 'Steps', createdBy: t.actor }).returning()
  const turn = (events: unknown[], ended = true) => ({ conversationId: conversation!.id, runtime: 'claude-code', events, ...ended ? { state: 'ended' as const, endedAt: new Date() } : { state: 'running' as const } })
  const [worked, chatted, running] = await t.db.insert(turns).values([
    turn([
      { type: 'system', text: 'Checkout' },
      { type: 'system', text: 'Started' },
      { type: 'thinking', text: '' },
      { type: 'system', text: 'Later' },
      { type: 'tool_call', id: 'a', tool: 'ToolSearch', input: {} },
      { type: 'tool_call', id: 'b', tool: 'Read', input: { file_path: 'a.ts' } },
      { type: 'tool_result', id: 'b', output: 'x', isError: false },
      { type: 'tool_call', id: 'c', tool: 'mcp__corral__list_tasks', input: {} },
      { type: 'message', text: 'Done.' }
    ]),
    turn([{ type: 'system', text: 'Ready' }, { type: 'message', text: 'Hi.' }]),
    turn([{ type: 'tool_call', id: 'd', tool: 'Read', input: {} }], false)
  ]).returning()

  const detail = await t.request('GET', `/api/reins/sessions/${conversation!.id}`).then(r => r.json()) as PlanSessionDetail
  expect(detail.turnSteps).toEqual({ [worked!.id]: 2, [chatted!.id]: 0 })
  expect(detail.turnSetup).toEqual({ [worked!.id]: ['Checkout', 'Started'], [chatted!.id]: ['Ready'] })
  expect(detail.turnSteps).not.toHaveProperty(running!.id)
})
