import { databaseFixture } from '@corral/db/testing'
import type { Attachment, Task } from '@corral/contracts'
import { schema } from '@corral/db'
import { asc, eq } from 'drizzle-orm'
import { randomBytes } from 'node:crypto'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'
import { readProjectAttachment } from './attachments.ts'
import { createTestApp, type TestApp } from './test-app.ts'

describe.each(['pglite', 'postgres'] as const)('HTTP API on %s', (driver) => {
  let t: TestApp

  databaseFixture(driver, async () => {
    t = await createTestApp(driver)
  })

  afterAll(async () => {
    await t?.close()
  })

  async function transition(slug: string, number: number, body: unknown) {
    return t.request('POST', `/api/projects/${slug}/tasks/${number}/transitions`, body)
  }

  it('reports health', async () => {
    const res = await t.request('GET', '/api/health')
    expect(await res.json()).toEqual({ ok: true })
  })

  describe('rich-text descriptions', () => {
    it('rejects malformed creates and patches before storing anything', async () => {
      const project = await t.createProject()
      const base = `/api/projects/${project.slug}/tasks`
      const task = await t.createTask(project.slug)
      const before = await t.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, project.id))
      for (const child of [null, 42, 'text', [], {}]) {
        const description = { type: 'doc', content: [{ type: 'paragraph', content: [child] }] }
        for (const [method, path, body] of [
          ['POST', base, { title: 'Invalid', type: 'task', description }],
          ['PATCH', `${base}/${task.number}`, { title: 'Must not change', description }]
        ] as const) {
          const res = await t.request(method, path, body)
          expect(res.status).toBe(400)
          const error = await res.json() as { error: { issues: { path: unknown[] }[] } }
          expect(error.error.issues[0]!.path.slice(0, 5)).toEqual(['description', 'content', 0, 'content', 0])
          expect(await t.db.select().from(schema.tasks).where(eq(schema.tasks.projectId, project.id))).toEqual(before)
        }
      }
    })

    it('preserves editor extensions and their metadata on create, edit and read', async () => {
      const project = await t.createProject()
      const description = { type: 'doc' as const, custom: { version: 1 }, content: [
        { type: 'image', attrs: { src: 'attachment:test', alt: null, title: null, width: 200 } },
        { type: 'paragraph', content: [
          { type: 'mention', attrs: { id: 'person', label: 'Tam' } },
          { type: 'text', text: 'hello', marks: [{ type: 'link', attrs: { href: 'https://example.com', target: '_blank' } }, { type: 'highlight', attrs: { color: 'red' } }] },
          { type: 'hardBreak' }
        ] },
        { type: 'codeBlock', attrs: { language: null }, content: [{ type: 'text', text: 'const x = 1' }] },
        { type: 'heading', attrs: { level: 3 }, content: [{ type: 'text', text: 'Heading' }] },
        { type: 'taskList', content: [{ type: 'taskItem', attrs: { checked: true }, content: [{ type: 'paragraph' }] }] }
      ] }
      const task = await t.createTask(project.slug, { description })
      const path = `/api/projects/${project.slug}/tasks/${task.number}`
      expect(task.description).toEqual(description)
      const edited = await t.request('PATCH', path, { description })
      expect(edited.status).toBe(200)
      expect((await edited.json() as Task).description).toEqual(description)
      expect((await t.request('GET', path).then(r => r.json()) as Task).description).toEqual(description)
    })

    it('still rejects an image-only description at Ready', async () => {
      const project = await t.createProject()
      const task = await t.createTask(project.slug, { description: { type: 'doc', content: [{ type: 'image', attrs: { src: 'attachment:test' } }] } })
      const res = await transition(project.slug, task.number, { type: 'approve' })
      expect(res.status).toBe(409)
      expect(await res.json()).toMatchObject({ error: { code: 'transition_rejected', reason: { code: 'not_ready', problems: ['missing_description'] } } })
    })
  })

  describe('profile name', () => {
    it('stores the trimmed name and returns it from GET /me', async () => {
      const res = await t.request('PATCH', '/api/me', { name: '  Cormac  ' })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ name: 'Cormac' })
      expect(await t.request('GET', '/api/me').then(r => r.json())).toMatchObject({ name: 'Cormac' })
      expect(t.events.some(e => e.type === 'profile.updated' && e.profile.name === 'Cormac')).toBe(true)
    })

    it('rejects an empty name or one over 80 characters', async () => {
      for (const name of ['', '   ', 'x'.repeat(81)]) {
        const res = await t.request('PATCH', '/api/me', { name })
        expect(res.status).toBe(400)
        expect(await res.json()).toMatchObject({ error: { code: 'invalid_input' } })
      }
      expect((await t.request('PATCH', '/api/me', { name: 'x'.repeat(80) })).status).toBe(200)
      expect((await t.request('PATCH', '/api/me', {})).status).toBe(400)
    })
  })

  describe('profile pictures', () => {
    // A 1×1 PNG
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))

    it('stores, serves and removes the human\'s picture', async () => {
      expect(await t.request('GET', '/api/me').then(r => r.json())).toMatchObject({ avatarUrl: null })
      const saved = await t.request('PUT', '/api/me/avatar', new Blob([png], { type: 'image/png' }))
      expect(saved.status).toBe(200)
      const { avatarUrl } = await saved.json() as { avatarUrl: string }
      expect(avatarUrl).toMatch(/^\/api\/me\/avatar\?v=[0-9a-f]{12}$/)
      const served = await t.request('GET', avatarUrl)
      expect(served.headers.get('content-type')).toBe('image/png')
      expect(new Uint8Array(await served.arrayBuffer())).toEqual(png)
      expect(t.events.some(e => e.type === 'profile.updated' && e.profile.avatarUrl === avatarUrl)).toBe(true)
      expect(await t.request('DELETE', '/api/me/avatar').then(r => r.json())).toMatchObject({ avatarUrl: null })
      expect((await t.request('GET', '/api/me/avatar')).status).toBe(404)
    })

    it('stores an agent\'s picture and shows it on the agent', async () => {
      const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'reviewer'))
      const saved = await t.request('PUT', `/api/agents/${agent!.id}/avatar`, new Blob([png], { type: 'image/png' })).then(r => r.json()) as { id: string, avatarUrl: string }
      expect(saved).toMatchObject({ id: agent!.id, avatarUrl: expect.stringMatching(new RegExp(`^/api/agents/${agent!.id}/avatar\\?v=`)) })
      const listed = await t.request('GET', '/api/agents').then(r => r.json()) as { id: string, avatarUrl: string | null }[]
      expect(listed.find(a => a.id === agent!.id)?.avatarUrl).toBe(saved.avatarUrl)
      expect(t.events.some(e => e.type === 'agent.updated' && e.agent.id === agent!.id && e.agent.avatarUrl !== null)).toBe(true)
      expect((await t.request('PUT', '/api/agents/not-an-id/avatar', new Blob([png], { type: 'image/png' }))).status).toBe(404)
    })

    it('replaces and removes avatars for both owner types', async () => {
      const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'reviewer'))
      const gif = new TextEncoder().encode('GIF89a')
      for (const path of ['/api/me/avatar', `/api/agents/${agent!.id}/avatar`]) {
        const first = await t.request('PUT', path, new Blob([png], { type: 'image/png' }))
        const original = await first.json() as { avatarUrl: string }
        const replacement = await t.request('PUT', path, new Blob([gif], { type: 'image/gif' }))
        expect(replacement.status).toBe(200)
        const updated = await replacement.json() as { avatarUrl: string }
        expect(updated.avatarUrl).not.toBe(original.avatarUrl)
        const served = await t.request('GET', updated.avatarUrl)
        expect(served.headers.get('content-type')).toBe('image/gif')
        expect(new Uint8Array(await served.arrayBuffer())).toEqual(gif)
        expect(await t.request('DELETE', path).then(r => r.json())).toMatchObject({ avatarUrl: null })
        expect((await t.request('GET', path)).status).toBe(404)
      }
    })

    it('rejects files that aren\'t the image they claim to be', async () => {
      const text = await t.request('PUT', '/api/me/avatar', new Blob(['hello'], { type: 'text/plain' }))
      expect(text.status).toBe(400)
      const fake = await t.request('PUT', '/api/me/avatar', new Blob(['<svg/>'], { type: 'image/png' }))
      expect(fake.status).toBe(400)
      expect(await fake.json()).toMatchObject({ error: { code: 'invalid_input', issues: [{ message: expect.stringContaining('PNG') }] } })
      const huge = await t.request('PUT', '/api/me/avatar', new Blob([new Uint8Array(3 * 1024 * 1024)], { type: 'image/png' }))
      expect(huge.status).toBe(413)
    })
  })

  describe('attachments', () => {
    const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'))
    const jpeg = Uint8Array.from([0xFF, 0xD8, 0xFF, 0xE0, 0x00, 0x10, 0x4A, 0x46, 0x49, 0x46, 0x00, 0x01, 0xFF, 0xD9])
    const gif = Uint8Array.from(Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64'))
    const webp = Uint8Array.from(Buffer.from('UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==', 'base64'))
    const upload = (slug: string, data: string | Uint8Array<ArrayBuffer>, type: string, query = '') =>
      t.request('POST', `/api/projects/${slug}/attachments${query}`, new Blob([data], { type }))

    it('stores each image type and serves the same bytes back', async () => {
      const project = await t.createProject()
      for (const [type, data] of [['image/png', png], ['image/jpeg', jpeg], ['image/gif', gif], ['image/webp', webp]] as const) {
        const res = await upload(project.slug, data, type, '?name=screens%2Fshot.img')
        expect(res.status).toBe(201)
        const body = await res.json() as Attachment
        expect(body).toEqual({ id: expect.any(String), mimeType: type, fileName: 'shot.img', byteSize: data.byteLength, url: `/api/attachments/${body.id}/file` })
        const served = await t.request('GET', body.url)
        expect(served.status).toBe(200)
        expect(served.headers.get('content-type')).toBe(type)
        expect(served.headers.get('x-content-type-options')).toBe('nosniff')
        expect(served.headers.get('cache-control')).toContain('immutable')
        expect(new Uint8Array(await served.arrayBuffer())).toEqual(data)
      }
      const unnamed = await upload(project.slug, png, 'image/png; charset=binary').then(r => r.json()) as Attachment
      expect(unnamed).toMatchObject({ fileName: 'image.png', mimeType: 'image/png' })
    })

    it('rejects SVG, non-images, mislabelled files and files over 10 MB', async () => {
      const project = await t.createProject()
      const svg = '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'
      for (const [data, type] of [[svg, 'image/svg+xml'], [svg, 'image/png'], ['hello', 'text/plain'], [png, 'application/octet-stream'], [jpeg, 'image/png'], [new Uint8Array(0), 'image/png']] as const) {
        const res = await upload(project.slug, data, type)
        expect(res.status, `${type}`).toBe(400)
        expect(await res.json()).toMatchObject({ error: { code: 'invalid_input' } })
      }
      const huge = new Uint8Array(10 * 1024 * 1024 + 1)
      huge.set(png)
      expect((await upload(project.slug, huge, 'image/png')).status).toBe(413)
      expect(await t.db.select().from(schema.attachments).where(eq(schema.attachments.projectId, project.id))).toEqual([])
    })

    it('stores the same bytes once but keeps a row per upload', async () => {
      const project = await t.createProject()
      // Bytes no other test has stored
      const image = Uint8Array.from([...gif, ...randomBytes(8)])
      const blobsBefore = t.blobs.size
      const first = await upload(project.slug, image, 'image/gif', '?name=a.gif').then(r => r.json()) as Attachment
      const second = await upload(project.slug, image, 'image/gif', '?name=b.gif').then(r => r.json()) as Attachment
      expect(first.id).not.toBe(second.id)
      const rows = await t.db.select().from(schema.attachments).where(eq(schema.attachments.projectId, project.id))
      expect(rows).toHaveLength(2)
      expect(rows[0]!.blob).toBe(rows[1]!.blob)
      expect(rows[0]!.createdBy).toEqual(t.actor)
      expect(t.blobs.size).toBe(blobsBefore + 1)
      expect(await t.blobs.get(rows[0]!.blob)).toEqual(image)
    })

    it('reads an attachment for the agents only within its own project', async () => {
      const project = await t.createProject()
      const other = await t.createProject()
      const own = await upload(project.slug, png, 'image/png', '?name=login.png').then(r => r.json()) as Attachment
      const foreign = await upload(other.slug, png, 'image/png').then(r => r.json()) as Attachment
      expect(await readProjectAttachment(t.db, t.blobs, project.id, own.id)).toEqual({ id: own.id, fileName: 'login.png', mimeType: 'image/png', byteSize: png.byteLength, data: png })
      expect(await readProjectAttachment(t.db, t.blobs, project.id, own.id.toUpperCase())).toMatchObject({ id: own.id })
      expect(await readProjectAttachment(t.db, t.blobs, project.id, foreign.id)).toBeNull()
      expect(await readProjectAttachment(t.db, t.blobs, project.id, '00000000-0000-4000-8000-000000000000')).toBeNull()
      expect(await readProjectAttachment(t.db, t.blobs, project.id, 'not-an-id')).toBeNull()
    })

    it('returns 404 for unknown projects and attachments', async () => {
      expect((await upload('no-such-project', png, 'image/png')).status).toBe(404)
      expect((await t.request('GET', '/api/attachments/not-an-id/file')).status).toBe(404)
      expect((await t.request('GET', '/api/attachments/00000000-0000-4000-8000-000000000000/file')).status).toBe(404)
    })

    it('removes a project\'s attachments with the project', async () => {
      const project = await t.createProject({ name: 'Short lived' })
      const kept = await t.createProject()
      const doomed = await upload(project.slug, png, 'image/png').then(r => r.json()) as Attachment
      const other = await upload(kept.slug, png, 'image/png').then(r => r.json()) as Attachment
      expect((await t.request('DELETE', `/api/projects/${project.slug}`, { confirm: 'Short lived' })).status).toBe(204)
      expect(await t.db.select().from(schema.attachments).where(eq(schema.attachments.projectId, project.id))).toEqual([])
      expect((await t.request('GET', doomed.url)).status).toBe(404)
      expect((await t.request('GET', other.url)).status).toBe(200)
    })
  })

  describe('projects', () => {
    it('creates a project with a slug from its name', async () => {
      const project = await t.createProject({ name: 'Corral Web', prefix: 'CW' })
      expect(project).toMatchObject({ name: 'Corral Web', slug: 'corral-web', prefix: 'CW', mergeMethod: 'squash' })
      const res = await t.request('GET', '/api/projects/corral-web')
      expect(await res.json()).toEqual(project)
    })

    it('lets only one project use a repository (D13)', async () => {
      await t.createProject({ repository: 'owner/taken' })
      const res = await t.request('POST', '/api/projects', {
        name: 'Again', prefix: 'AGN', repository: 'owner/taken', defaultBranch: 'main'
      })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({ error: { code: 'conflict', constraint: 'projects_repository_unique' } })
    })

    it('rejects a bad prefix', async () => {
      const res = await t.request('POST', '/api/projects', {
        name: 'Bad', prefix: 'toolong', repository: 'owner/bad', defaultBranch: 'main'
      })
      expect(res.status).toBe(400)
      expect(((await res.json()) as { error: { code: string } }).error.code).toBe('invalid_input')
    })

    it('returns 404 for an unknown project', async () => {
      expect((await t.request('GET', '/api/projects/nope')).status).toBe(404)
    })
  })

  describe('tasks', () => {
    it('numbers tasks per project and starts them in Backlog', async () => {
      const project = await t.createProject({ prefix: 'NUM' })
      const first = await t.createTask(project.slug)
      const second = await t.createTask(project.slug, { dependsOn: [1] })
      expect(first).toMatchObject({ ref: 'NUM-1', status: 'backlog', lease: null, dependsOn: [] })
      expect(second).toMatchObject({ ref: 'NUM-2', dependsOn: ['NUM-1'] })
      expect(second.acceptanceCriteria.map(c => c.text)).toEqual(['Shows an error on a bad password'])
    })

    it('names the developer and reviewer from the task\'s latest run of each role (D15)', async () => {
      const project = await t.createProject({ prefix: 'WHO' })
      const created = await t.createTask(project.slug)
      expect(created).toMatchObject({ developer: null, reviewer: null })
      const get = async () => await t.request('GET', `/api/projects/${project.slug}/tasks/${created.number}`).then(r => r.json()) as Task
      expect(await get()).toMatchObject({ developer: null, reviewer: null })

      const [first] = await t.db.insert(schema.agents).values({ name: `Dev-${randomBytes(3).toString('hex')}`, role: 'developer' }).returning()
      const [second] = await t.db.insert(schema.agents).values({ name: `Dev-${randomBytes(3).toString('hex')}`, role: 'developer' }).returning()
      const [reviewer] = await t.db.insert(schema.agents).values({ name: `Rev-${randomBytes(3).toString('hex')}`, role: 'reviewer' }).returning()
      const run = (agentId: string, role: 'developer' | 'reviewer', minutesAgo: number) => ({
        agentId, projectId: project.id, taskId: created.id, role, state: 'completed' as const, endedAt: new Date(), queuedAt: new Date(Date.now() - minutesAgo * 60_000)
      })

      await t.db.insert(schema.runs).values(run(second!.id, 'developer', 30))
      expect(await get()).toMatchObject({ developer: { id: second!.id, name: second!.name }, reviewer: null })

      await t.db.insert(schema.runs).values([run(reviewer!.id, 'reviewer', 20), run(first!.id, 'developer', 10)])
      expect(await get()).toMatchObject({
        developer: { id: first!.id, name: first!.name },
        reviewer: { id: reviewer!.id, name: reviewer!.name }
      })
      const listed = await t.request('GET', `/api/projects/${project.slug}/tasks?view=all`).then(r => r.json()) as Task[]
      expect(listed.find(x => x.id === created.id)?.developer).toEqual({ id: first!.id, name: first!.name })
    })

    it('names the designer as the author of design tasks in detail and lists', async () => {
      const project = await t.createProject({ prefix: 'DSN' })
      const task = await t.createTask(project.slug, { type: 'design' })
      const [designer] = await t.db.insert(schema.agents).values({ name: `Iris-${randomBytes(3).toString('hex')}`, role: 'designer' }).returning()
      await t.db.insert(schema.runs).values({ agentId: designer!.id, projectId: project.id, taskId: task.id, role: 'designer', state: 'running' })
      const detail = await t.request('GET', `/api/projects/${project.slug}/tasks/${task.number}`).then(r => r.json()) as Task
      const listed = await t.request('GET', `/api/projects/${project.slug}/tasks?view=all`).then(r => r.json()) as Task[]
      expect(detail.developer).toEqual({ id: designer!.id, name: designer!.name })
      expect(listed.find(t => t.id === task.id)?.developer).toEqual(detail.developer)
    })

    it('takes the human-review default from the project (D5)', async () => {
      const project = await t.createProject({ humanReviewDefault: true })
      expect((await t.createTask(project.slug)).humanReview).toBe(true)
      expect((await t.createTask(project.slug, { humanReview: false })).humanReview).toBe(false)
    })

    it('always gives a design task human review, and it can\'t be turned off (D20)', async () => {
      const project = await t.createProject()
      const design = await t.createTask(project.slug, { type: 'design', humanReview: false })
      expect(design.humanReview).toBe(true)
      const patched = await t.request('PATCH', `/api/projects/${project.slug}/tasks/${design.number}`, { humanReview: false })
      expect(patched.status).toBe(200)
      expect(await t.request('GET', `/api/tasks/${design.ref}`).then(r => r.json())).toMatchObject({ type: 'design', humanReview: true })
      // Changing a task's type to design turns it on too
      const plain = await t.createTask(project.slug, { humanReview: false })
      await t.request('PATCH', `/api/projects/${project.slug}/tasks/${plain.number}`, { type: 'design' })
      expect(await t.request('GET', `/api/tasks/${plain.ref}`).then(r => r.json())).toMatchObject({ type: 'design', humanReview: true })
    })

    it('rejects a dependency on a task that does not exist', async () => {
      const project = await t.createProject({ prefix: 'DEP' })
      const res = await t.request('POST', `/api/projects/${project.slug}/tasks`, { title: 'X', type: 'task', dependsOn: [7] })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({
        error: { code: 'invalid_dependencies', problems: [{ code: 'unknown_dependency', dependsOn: 'DEP-7' }] }
      })
    })

    it('splits the board from the backlog (D10)', async () => {
      const project = await t.createProject()
      await t.createTask(project.slug)
      await t.createTask(project.slug)
      await transition(project.slug, 2, { type: 'approve' })

      const list = async (view: string) =>
        ((await (await t.request('GET', `/api/projects/${project.slug}/tasks?view=${view}`)).json()) as Task[]).map(x => x.number)
      expect(await list('board')).toEqual([2])
      expect(await list('backlog')).toEqual([1])
      expect(await list('all')).toEqual([1, 2])
    })
  })

  describe('agents', () => {
    // What the runner's detect_clis reports
    function runnerClis(clis: { id: 'claude' | 'codex', version: string | null }[]) {
      vi.spyOn(t.runner, 'detectClis').mockResolvedValue({ kind: 'detect_clis', clis: clis.map(c => ({ ...c, signedIn: c.version !== null })) })
    }
    const both = [{ id: 'claude', version: '2.1.312' }, { id: 'codex', version: '0.165.0' }] as const

    afterEach(() => {
      vi.restoreAllMocks()
    })

    it('creates a developer or reviewer with its runtime, lists it and publishes it', async () => {
      runnerClis([...both])
      t.events.length = 0
      const res = await t.request('POST', '/api/agents', { name: 'Orion', role: 'developer', runtime: 'codex', concurrency: 2 })
      expect(res.status).toBe(201)
      const agent = await res.json() as { id: string }
      expect(agent).toMatchObject({ name: 'Orion', role: 'developer', runtime: 'codex', concurrency: 2, paused: false, activeRuns: 0 })
      const reviewer = await t.request('POST', '/api/agents', { name: 'Lyra', role: 'reviewer', runtime: 'claude-code', concurrency: 1 })
      expect(reviewer.status).toBe(201)

      const listed = await t.request('GET', '/api/agents').then(r => r.json()) as { name: string, role: string, runtime: string }[]
      expect(listed.map(a => [a.name, a.role, a.runtime])).toEqual(expect.arrayContaining([
        ['Orion', 'developer', 'codex'],
        ['Lyra', 'reviewer', 'claude-code']
      ]))
      expect(t.events).toMatchObject([
        { type: 'agent.updated', agent: { id: agent.id, runtime: 'codex' } },
        { type: 'agent.updated', agent: { name: 'Lyra' } }
      ])
      const audit = (await t.db.select().from(schema.auditLog).where(eq(schema.auditLog.action, 'agent.created'))).find(a => (a.detail as { agentId?: string }).agentId === agent.id)
      expect(audit).toMatchObject({ actor: t.actor, detail: { agentId: agent.id, role: 'developer', runtime: 'codex' } })
    })

    it('keeps the librarian unique with fixed scheduling', async () => {
      const [agent] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'librarian'))
      const path = `/api/agents/${agent!.id}`
      expect((await t.request('POST', '/api/agents', { name: 'Extra', role: 'librarian', runtime: 'codex' })).status).toBe(400)
      expect((await t.request('PATCH', path, { role: 'developer' })).status).toBe(409)
      expect((await t.request('PATCH', path, { concurrency: 2 })).status).toBe(400)
      expect((await t.request('PATCH', path, { wakeIntervalSeconds: 60 })).status).toBe(400)
      expect((await t.request('DELETE', path)).status).toBe(404)
      runnerClis([...both])
      await t.request('PATCH', path, { model: 'opus' })
      const saved = await t.request('PATCH', path, { runtime: 'codex' })
      expect(await saved.json()).toMatchObject({ role: 'librarian', concurrency: 1, runtime: 'codex', model: null })
    })

    it('creates and lists a designer', async () => {
      runnerClis([...both])
      const res = await t.request('POST', '/api/agents', { name: 'Design API', role: 'designer', runtime: 'claude-code', concurrency: 1 })
      expect(res.status).toBe(201)
      const agent = await res.json() as { id: string }
      expect(agent).toMatchObject({ role: 'designer', runtime: 'claude-code' })
      const listed = await t.request('GET', '/api/agents').then(r => r.json())
      expect(listed).toEqual(expect.arrayContaining([expect.objectContaining({ id: agent.id, role: 'designer' })]))
    })

    it('rejects a PM, an unknown runtime and a runtime whose CLI isn\'t installed, saying why', async () => {
      runnerClis([{ id: 'claude', version: '2.1.312' }, { id: 'codex', version: null }])
      const cases = [
        [{ name: 'Second PM', role: 'pm', runtime: 'claude-code', concurrency: 1 }, 'PM'],
        [{ name: 'Gemini dev', role: 'developer', runtime: 'gemini', concurrency: 1 }, 'claude-code'],
        [{ name: 'Codex dev', role: 'developer', runtime: 'codex', concurrency: 1 }, 'Codex CLI']
      ] as const
      for (const [body, message] of cases) {
        const res = await t.request('POST', '/api/agents', body)
        expect(res.status).toBe(400)
        expect(await res.json()).toMatchObject({ error: { code: 'invalid_input', issues: [{ message: expect.stringContaining(message) }] } })
      }
      const names = (await t.db.select({ name: schema.agents.name }).from(schema.agents)).map(a => a.name)
      expect(names).not.toContain('Second PM')
      expect(names).not.toContain('Codex dev')
    })

    it('rejects a duplicate name, and says when the runner is offline', async () => {
      runnerClis([...both])
      expect((await t.request('POST', '/api/agents', { name: 'Atlas', role: 'developer', runtime: 'claude-code', concurrency: 1 })).status).toBe(409)
      vi.restoreAllMocks()
      const offline = await t.request('POST', '/api/agents', { name: 'Nova', role: 'developer', runtime: 'claude-code', concurrency: 1 })
      expect(offline.status).toBe(503)
      expect(await offline.json()).toEqual({ error: { code: 'runner_offline' } })
    })

    it('changes role, model and runtime only while the agent has no queued or running run', async () => {
      runnerClis([...both])
      const created = await t.request('POST', '/api/agents', { name: 'Switcher', role: 'developer', runtime: 'claude-code', concurrency: 1 }).then(r => r.json()) as { id: string }
      const project = await t.createProject()
      const task = await t.createTask(project.slug)

      for (const state of ['queued', 'running'] as const) {
        const [run] = await t.db.insert(schema.runs).values({ agentId: created.id, projectId: project.id, taskId: task.id, role: 'developer', state }).returning()
        const res = await t.request('PATCH', `/api/agents/${created.id}`, { runtime: 'codex' })
        expect(res.status).toBe(409)
        expect(await res.json()).toEqual({ error: { code: 'conflict', constraint: 'agent_has_active_runs' } })
        expect((await t.request('PATCH', `/api/agents/${created.id}`, { role: 'designer' })).status).toBe(409)
        expect((await t.request('PATCH', `/api/agents/${created.id}`, { model: 'custom' })).status).toBe(409)
        // Other settings can still change
        expect((await t.request('PATCH', `/api/agents/${created.id}`, { concurrency: 2 })).status).toBe(200)
        await t.db.update(schema.runs).set({ state: 'completed', endedAt: new Date() }).where(eq(schema.runs.id, run!.id))
      }

      t.events.length = 0
      const res = await t.request('PATCH', `/api/agents/${created.id}`, { runtime: 'codex' })
      expect(res.status).toBe(200)
      expect(await res.json()).toMatchObject({ id: created.id, runtime: 'codex' })
      expect(t.events).toMatchObject([{ type: 'agent.updated', agent: { id: created.id, runtime: 'codex' } }])
      const path = `/api/agents/${created.id}`
      expect(await t.request('PATCH', path, { role: 'designer', model: ' custom ' }).then(r => r.json())).toMatchObject({ role: 'designer', model: 'custom' })
      expect(await t.request('PATCH', path, { model: null }).then(r => r.json())).toMatchObject({ model: null })
      expect((await t.request('PATCH', path, { role: 'pm' })).status).toBe(400)
      expect((await t.request('PATCH', `/api/agents/${created.id}`, { runtime: 'gemini' })).status).toBe(400)
    })

    it('ends a usage-limit wait when the agent is resumed, and only then (D3)', async () => {
      const [developer] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer')).orderBy(asc(schema.agents.createdAt)).limit(1)
      const pausedUntil = new Date(Date.now() + 60 * 60 * 1000)
      await t.db.update(schema.agents).set({ pausedUntil }).where(eq(schema.agents.id, developer!.id))

      await t.request('PATCH', `/api/agents/${developer!.id}`, { paused: true })
      await t.request('PATCH', `/api/agents/${developer!.id}`, { concurrency: developer!.concurrency })
      expect((await t.db.select().from(schema.agents).where(eq(schema.agents.id, developer!.id)))[0]!.pausedUntil).toEqual(pausedUntil)

      const res = await t.request('PATCH', `/api/agents/${developer!.id}`, { paused: false })
      expect(await res.json()).toMatchObject({ paused: false, pausedUntil: null })
    })

    it('refuses concurrency for the PM, leaving it unchanged, and still sets it for a developer (D13)', async () => {
      const [pm] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'pm'))
      expect((await t.request('PATCH', `/api/agents/${pm!.id}`, { role: 'developer' })).status).toBe(409)
      const res = await t.request('PATCH', `/api/agents/${pm!.id}`, { concurrency: 3, paused: true })
      expect(res.status).toBe(400)
      expect(await res.json()).toEqual({ error: { code: 'concurrency_not_applicable' } })
      const [after] = await t.db.select().from(schema.agents).where(eq(schema.agents.id, pm!.id))
      expect(after).toEqual(pm)

      const [developer] = await t.db.select().from(schema.agents).where(eq(schema.agents.role, 'developer')).orderBy(asc(schema.agents.createdAt)).limit(1)
      const ok = await t.request('PATCH', `/api/agents/${developer!.id}`, { concurrency: developer!.concurrency + 1 })
      expect(ok.status).toBe(200)
      expect(await ok.json()).toMatchObject({ id: developer!.id, concurrency: developer!.concurrency + 1 })
      await t.db.update(schema.agents).set({ concurrency: developer!.concurrency }).where(eq(schema.agents.id, developer!.id))
    })
  })

  describe('transitions', () => {
    it('approves a task that meets the Definition of Ready', async () => {
      const project = await t.createProject()
      await t.createTask(project.slug)
      const res = await transition(project.slug, 1, { type: 'approve' })
      expect(res.status).toBe(200)
      expect(((await res.json()) as Task).status).toBe('ready')
    })

    it('explains why a task is not ready', async () => {
      const project = await t.createProject()
      await t.createTask(project.slug, { description: null, acceptanceCriteria: [] })
      const res = await transition(project.slug, 1, { type: 'approve' })
      expect(res.status).toBe(409)
      expect(await res.json()).toEqual({
        error: { code: 'transition_rejected', reason: { code: 'not_ready', problems: ['missing_description', 'missing_acceptance_criteria'] } }
      })
    })

    it('rejects a transition D10 does not allow from the current status', async () => {
      const project = await t.createProject()
      await t.createTask(project.slug)
      const res = await transition(project.slug, 1, { type: 'send_back' })
      expect(await res.json()).toEqual({
        error: { code: 'transition_rejected', reason: { code: 'invalid_transition', status: 'backlog', event: 'send_back' } }
      })
    })

    it('accepts only the transitions a human may ask for', async () => {
      const project = await t.createProject()
      await t.createTask(project.slug)
      const res = await transition(project.slug, 1, { type: 'claim' })
      expect(res.status).toBe(400)
    })

    it('records who did it in the audit log (D1)', async () => {
      const project = await t.createProject()
      const task = await t.createTask(project.slug)
      await transition(project.slug, 1, { type: 'approve' })
      await transition(project.slug, 1, { type: 'send_back' })

      const entries = await t.db.select().from(schema.auditLog)
        .where(eq(schema.auditLog.taskId, task.id))
        .orderBy(asc(schema.auditLog.id))
      expect(entries.map(e => [e.action, e.actor, e.detail])).toEqual([
        ['task.created', t.actor, { number: 1 }],
        ['task.transition', t.actor, { event: { type: 'approve' }, from: 'backlog', to: 'ready' }],
        ['task.transition', t.actor, { event: { type: 'send_back' }, from: 'ready', to: 'backlog' }]
      ])
    })

    it('publishes the updated task for live updates', async () => {
      const project = await t.createProject()
      await t.createTask(project.slug)
      t.events.length = 0
      await transition(project.slug, 1, { type: 'approve' })
      expect(t.events).toMatchObject([{ type: 'task.updated', task: { number: 1, status: 'ready' } }])
    })
  })
})
