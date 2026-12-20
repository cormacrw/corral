import { requireDatabase } from '@corral/db/testing'
import type { Project } from '@corral/contracts'
import type { TaskPriority } from '@corral/core'
import { schema } from '@corral/db'
import { and, eq } from 'drizzle-orm'
import { afterEach, beforeEach, vi } from 'vitest'
import { createTestApp, type TestApp } from './test-app.ts'

const { agents, tasks } = schema

// Shared by the claim*.test.ts files, which are one suite split so its parts run
// on different workers. Call it in a describe: each test gets its own app on
// `driver`, handed to `use`, and the helpers work on that app.
export function claimFixture(driver: 'pglite' | 'postgres', use: (app: TestApp) => void) {
  let t: TestApp

  // A failed assertion must not leave claimable tasks for the next test.
  beforeEach(async ({ skip }) => {
    requireDatabase(driver, { skip })
    t = await createTestApp(driver)
    use(t)
  })

  afterEach(async () => {
    vi.restoreAllMocks()
    await t?.close()
  })

  let agentCount = 0
  async function developer(concurrency = 1, overrides: Partial<typeof agents.$inferInsert> = {}) {
    agentCount++
    const [agent] = await t.db.insert(agents)
      .values({ name: `Atlas ${driver} ${agentCount}`, role: 'developer', concurrency, ...overrides })
      .returning()
    return agent!.id
  }

  async function projectWithReadyTasks(count: number, priorities: TaskPriority[] = []): Promise<Project> {
    const project = await t.createProject()
    for (let i = 0; i < count; i++) {
      await t.createTask(project.slug, { priority: priorities[i] ?? 'medium' })
      await t.request('POST', `/api/projects/${project.slug}/tasks/${i + 1}/transitions`, { type: 'approve' })
    }
    return project
  }

  async function taskRow(project: Project, number: number) {
    const [row] = await t.db.select().from(tasks).where(and(eq(tasks.projectId, project.id), eq(tasks.number, number)))
    return row!
  }

  return { developer, projectWithReadyTasks, taskRow }
}
