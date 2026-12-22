import type { DesignDeclaration, DesignProject, DesignSession, DesignVersion, Project, RunEvent } from '@corral/contracts'
import type { Design } from '@corral/design-svc'
import type { Seeder } from '@corral/factory-svc'

// The Design module's demo (D41): one project per catalog state, made through
// Design's own flow. Each default branch is discovered as a GitHub read would
// report it, the seeding runner is given the build and answers as a runner
// would. `pnpm dev:demo` has no runner taking `design`, so they stay put.

const declaration: DesignDeclaration = { stories: 'src/**/*.stories.ts', command: 'pnpm catalog', folder: 'dist/catalog', declaredIn: '.corral/agents/designer.md' }
const sha = (seed: string) => Buffer.from(seed.repeat(20)).toString('hex').slice(0, 40)

// One ustar archive of regular files, as `tar -cf` writes a folder
function tar(files: Record<string, string>): string {
  const blocks: Buffer[] = []
  for (const [name, text] of Object.entries(files)) {
    const data = Buffer.from(text)
    const header = Buffer.alloc(512)
    header.write(name, 0)
    header.write('0000644\0', 100)
    header.write('0000000\0', 108)
    header.write('0000000\0', 116)
    header.write(`${data.length.toString(8).padStart(11, '0')}\0`, 124)
    header.write('00000000000\0', 136)
    header.write('        ', 148)
    header.write('0', 156)
    header.write('ustar\0', 257)
    header.write(`${header.reduce((sum, b) => sum + b, 0).toString(8).padStart(6, '0')}\0 `, 148)
    blocks.push(header, data, Buffer.alloc((512 - data.length % 512) % 512))
  }
  return Buffer.concat([...blocks, Buffer.alloc(1024)]).toString('base64')
}

// `root`: the way from the page to the bundle's root, so every link stays relative (D41)
const page = (title: string, body: string, root = '') => `<!doctype html><html><head><meta charset="utf-8"><title>${title}</title><link rel="stylesheet" href="${root}catalog.css"></head><body>${body}</body></html>`
const COMPONENTS = [
  { id: 'button', title: 'Button', group: 'Forms', source: 'src/components/Button.vue', notes: 'The primary action of a view.', props: [{ name: 'variant', type: '\'primary\' | \'quiet\'', default: '\'primary\'', description: 'How much it stands out' }], stories: [['primary', 'Primary', '<button class="primary">Add to basket</button>'], ['quiet', 'Quiet', '<button>Cancel</button>']] },
  { id: 'price-tag', title: 'Price tag', group: 'Catalog', source: 'src/components/PriceTag.vue', notes: 'A price, with the old one struck through on sale.', props: [{ name: 'amount', type: 'number', default: null, description: 'In pence' }], stories: [['regular', 'Regular', '<span class="price">£24.00</span>'], ['sale', 'On sale', '<span class="price"><s>£24.00</s> £18.00</span>']] }
] as const

const NOTE_COMPONENTS = [
  { id: 'note-card', title: 'Note card', group: 'Notes', source: 'src/components/NoteCard.vue', notes: 'One note in the list.', props: [{ name: 'pinned', type: 'boolean', default: 'false', description: 'Kept at the top' }], stories: [['plain', 'Plain', '<article><h3>Heron at the weir</h3><p>Two adults, one juvenile.</p></article>'], ['pinned', 'Pinned', '<article><h3>📌 Survey dates</h3><p>12 and 19 March.</p></article>']] }
] as const
type Component = {
  readonly id: string
  readonly title: string
  readonly group: string
  readonly source: string
  readonly notes: string
  readonly props: readonly { readonly name: string, readonly type: string, readonly default: string | null, readonly description: string }[]
  readonly stories: readonly Story[]
}
// id, title, the story's HTML and, when a session changed it, the props the manifest says it renders with
type Story = readonly [string, string, string, Record<string, unknown>?]
type Components = readonly Component[]

// A component as a session turn's bundle shows it: its stories with some changed or added
function revised(component: Component, stories: readonly Story[]): Component {
  return { ...component, stories }
}

function bundle(components: Components): string {
  const files: Record<string, string> = {
    'index.html': page('Catalog', `<h1>Components</h1><ul>${components.map(c => c.stories.map(([id, title]) => `<li><a href="stories/${c.id}-${id}.html">${c.title}: ${title}</a></li>`).join('')).join('')}</ul>`),
    'catalog.css': 'body{font:16px system-ui;margin:2rem}button{font:inherit;padding:.5rem 1rem;border-radius:.5rem;border:1px solid #888;background:none}.primary{background:#2a6;color:#fff;border-color:#2a6}.price{font-weight:600}',
    'catalog.json': JSON.stringify({
      version: 1,
      components: components.map(c => ({ id: c.id, title: c.title, group: c.group, source: c.source, notes: c.notes, props: c.props, stories: c.stories.map(([id, title, , props]) => ({ id, title, path: `stories/${c.id}-${id}.html`, props: props ?? {} })) }))
    })
  }
  for (const c of components) for (const [id, title, body] of c.stories) files[`stories/${c.id}-${id}.html`] = page(`${c.title}: ${title}`, body, '../')
  return tar(files)
}

const good = (components: Components): Answer => ({ status: 'succeeded', bundle: { dataBase64: bundle(components) }, log: `$ pnpm catalog\n${components.length} components\nwrote dist/catalog` })

// A 1×1 PNG standing in for a story's screenshot
const SCREENSHOT = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII='

type Answer = { status: 'succeeded', bundle: { dataBase64: string }, log: string } | { status: 'failed', error: string, log: string }

export async function seedDesign(seeder: Seeder, design: Design): Promise<void> {
  const project = (name: string, prefix: string, repository: string) => seeder.project({ name, prefix, repository })
  const state = async (key: string) => (await seeder.request<DesignProject[]>('GET', '/api/design/projects')).find(p => p.key === key)!
  // The seeding runner's answer to the build Design placed for this commit
  let answered = 0
  const build = async (key: string, commit: string, title: string, answer: Answer | null) => {
    await design.discovered(key, { commit, title, declaration })
    await design.idle()
    // The job crosses the runner's socket
    for (let waited = 0; seeder.runner.catalogBuilds.length <= answered && waited < 2000; waited++) await new Promise(resolve => setTimeout(resolve, 5))
    const job = seeder.runner.catalogBuilds[answered]
    if (!job || job.commit !== commit) throw new Error(`Design placed no catalog build of ${title}`)
    answered++
    if (!answer) return
    seeder.runner.sendDesign({ type: 'job.result', result: { kind: 'catalog_build', buildId: job.buildId, build: answer } })
    for (let waited = 0; (await state(key)).build?.status === 'building'; waited++) {
      if (waited > 500) throw new Error(`The catalog build of ${title} never ended`)
      await new Promise(resolve => setTimeout(resolve, 5))
      await design.idle()
    }
  }

  const existing = await seeder.request<Project[]>('GET', '/api/projects')
  const storefront = existing.find(p => p.slug === 'storefront')
  const notes = existing.find(p => p.slug === 'field-notes')
  if (!storefront || !notes) throw new Error('The demo has no Storefront or Field Notes to give catalogs to')
  const kiosk = await project('Kiosk', 'KSK', 'acme/kiosk')
  const docs = await project('Help Centre', 'HELP', 'acme/help-centre')
  const legacy = await project('Legacy Admin', 'LEG', 'acme/legacy-admin')
  await design.reconcile()

  // Ready: a catalog, and nothing newer
  await build(storefront.slug, sha('a1'), 'Add the price tag component', good(COMPONENTS))
  // Failed with an earlier catalog: the catalog stays, the failure and its log show
  await build(notes.slug, sha('b1'), 'Set up the component catalog', good(NOTE_COMPONENTS))
  await build(notes.slug, sha('b2'), 'Rename the note card props', { status: 'failed', error: 'pnpm catalog exited with 1', log: '$ pnpm catalog\nsrc/components/NoteCard.stories.ts: unknown prop "tone"\nELIFECYCLE Command failed with exit code 1.' })
  // Empty: declared and built, with no stories yet
  await build(docs.slug, sha('d1'), 'Declare the catalog build', good([]))
  // Not set up: its docs declare no catalog build
  await design.discovered(legacy.slug, { commit: sha('e1'), title: 'Initial import', declaration: null })
  // First build: placed and never answered, so it waits for a runner in the demo
  await build(kiosk.slug, sha('c1'), 'Add the first stories', null)
  await design.idle()

  await seedSessions(seeder, design, storefront.slug, notes.slug)
}

// Sessions (D41), each started and answered through Design's own flow: a
// runner is given each turn and answers as a runner would. The running and
// rebuilding ones are on a runner of their own that the demo never brings
// back, so nothing reconciles them away, and Design is detached before it
// leaves; their leases outlast the demo (demoEmbeds).
async function seedSessions(seeder: Seeder, design: Design, storefront: string, notes: string): Promise<void> {
  let runner = seeder.runner
  const wait = async (what: string, done: () => boolean | Promise<boolean>) => {
    for (let waited = 0; !(await done()); waited++) {
      if (waited > 1000) throw new Error(`Design never ${what}`)
      await new Promise(resolve => setTimeout(resolve, 5))
      await design.idle()
    }
  }
  const turn = async () => {
    await wait('placed a session turn', () => runner.sessionTurns.length > 0)
    return runner.sessionTurns.shift()!
  }
  type Job = Awaited<ReturnType<typeof turn>>
  const events = (job: Job, list: RunEvent[]) => runner.sendDesign({ type: 'turn.events', sessionId: job.sessionId, turnId: job.turnId, epoch: job.epoch, events: list })
  const detail = (id: string) => seeder.request<DesignSession>('GET', `/api/design/sessions/${id}`)
  const answer = async (job: Job, summary: string, build: Answer, commit: string) => {
    events(job, [{ type: 'message', text: summary }])
    runner.sendDesign({ type: 'turn.rebuilding', sessionId: job.sessionId, turnId: job.turnId, epoch: job.epoch })
    runner.sendDesign({
      type: 'job.result',
      result: {
        kind: 'session_turn', sessionId: job.sessionId, turnId: job.turnId, epoch: job.epoch, agentSessionId: `demo-${job.sessionId}`,
        exit: { kind: 'exited', code: 0 }, transcript: [], outcome: { kind: 'completed', summary }, commit, build, touched: []
      }
    })
    await wait('ended a session turn', async () => (await detail(job.sessionId)).status === 'idle')
  }
  const start = (project: string, componentId: string | null, message: string) => seeder.request<DesignSession>('POST', '/api/design/sessions', { project, componentId, message })
  const say = (id: string, text: string) => seeder.request<DesignSession>('POST', `/api/design/sessions/${id}/messages`, { text })
  const [button, price] = COMPONENTS

  // Idle: two built turns; the preview has two changed stories and three added
  const pillStory = ['primary', 'Primary', '<button class="primary" style="border-radius:999px">Add to basket</button>', { shape: 'pill' }] as const
  const pill = await start(storefront, 'button', 'Make the primary button a pill, and add a loading state.')
  await answer(await turn(), 'The primary button is now fully rounded, and a Loading story shows the spinner state.',
    good([revised(button, [pillStory, ['quiet', 'Quiet', '<button>Cancel</button>'], ['loading', 'Loading', '<button class="primary" style="border-radius:999px" disabled>Adding…</button>', { loading: true }]]), price]), sha('s1'))
  await say(pill.id, 'Make the quiet one a pill too, and show it large and with an icon.')
  await answer(await turn(), 'The quiet button is a pill as well, with Large and With icon stories beside Loading.',
    good([revised(button, [
      pillStory,
      ['quiet', 'Quiet', '<button style="border-radius:999px">Cancel</button>', { shape: 'pill' }],
      ['loading', 'Loading', '<button class="primary" style="border-radius:999px;padding:.4rem .8rem" disabled>Adding…</button>', { loading: true }],
      ['large', 'Large', '<button class="primary" style="border-radius:999px;font-size:1.25rem;padding:.75rem 1.5rem">Add to basket</button>', { size: 'lg' }],
      ['with-icon', 'With icon', '<button class="primary" style="border-radius:999px">🛒 Add to basket</button>', { icon: 'basket' }]
    ]), price]), sha('s2'))

  // Build failed: the second turn's rebuild failed, so the preview keeps the first
  const sale = await start(storefront, 'price-tag', 'Show the sale price in red with the saving beside it.')
  await answer(await turn(), 'The sale price is red, with "Save £6" beside it.',
    good([button, revised(price, [['regular', 'Regular', '<span class="price">£24.00</span>'], ['sale', 'On sale', '<span class="price"><s>£24.00</s> <b style="color:#c22">£18.00</b> Save £6</span>', { saving: 600 }]])]), sha('s3'))
  await say(sale.id, 'Use a percentage for the saving instead.')
  await answer(await turn(), 'Switched the saving to a percentage, but the catalog build failed on the new prop.',
    { status: 'failed', error: 'pnpm catalog exited with 1', log: '$ pnpm catalog\nsrc/components/PriceTag.stories.ts: unknown prop "savingPercent"\nELIFECYCLE Command failed with exit code 1.' }, sha('s4'))

  // Sent (ds-alert): an alert added and sent to Factory as v1, its Plan
  // session opened, and the build tasks Factory pinned to it so far
  const alert = { id: 'alert', title: 'Alert', group: 'Feedback', source: 'src/components/Alert.vue', notes: 'Dismissable: the close button emits `dismiss`. The info tone is the default.', props: [{ name: 'tone', type: '\'info\' | \'error\'', default: '\'info\'', description: 'Colour and icon' }, { name: 'message', type: 'string', default: null, description: 'What it says' }], stories: [] } as const
  const sent = await start(storefront, null, 'Add an alert for basket errors, with an info tone too.')
  await answer(await turn(), 'Added an Alert with info and error tones and a close button.',
    good([button, price, revised(alert, [
      ['info', 'Info', '<div role="status" style="background:#eef;padding:.75rem">ℹ️ Free delivery over £40 <button>×</button></div>', { tone: 'info', message: 'Free delivery over £40' }],
      ['error', 'Error', '<div role="alert" style="background:#fee;padding:.75rem">⚠️ That item is out of stock <button>×</button></div>', { tone: 'error', message: 'That item is out of stock' }]
    ])]), sha('s5'))
  const sending = seeder.request<DesignVersion>('POST', `/api/design/sessions/${sent.id}/versions`, { note: 'Errors should replace the basket total line.' })
  await wait('asked for the screenshots', () => runner.versionFreezes.length > 0)
  const freeze = runner.versionFreezes.shift()!
  runner.sendDesign({ type: 'job.result', result: { kind: 'version_freeze', freezeId: freeze.freezeId, capture: { status: 'succeeded', screenshots: freeze.stories.map(s => ({ componentId: s.componentId, storyId: s.storyId, dataBase64: SCREENSHOT })) } } })
  const v1 = await sending
  // The Plan session it opened: the PM reads the version and proposes a
  // build task pinned to it, which Factory reports back to the session
  const plan = await seeder.runner.nextTurn(m => m.planSessionId === v1.planSessionId)
  await seeder.started(plan)
  await seeder.call(plan, 'get_design', { sessionId: sent.id, version: v1.number })
  await seeder.call(plan, 'propose_plan', {
    title: 'Basket alert',
    summary: 'Build the Alert from the design session and use it for basket errors.',
    tasks: [{
      key: 'alert', title: 'Alert component for basket errors', type: 'task',
      description: 'An Alert with info and error tones replaces the basket total line when something goes wrong.',
      acceptanceCriteria: ['The error tone shows in place of the basket total when an item is out of stock', 'The close button dismisses it'],
      dependsOn: [],
      design: { sessionId: sent.id, version: v1.number, components: [{ componentId: 'alert', storyIds: ['info', 'error'] }] }
    }]
  })
  await seeder.pmReply(plan, 'One task builds the Alert, pinned to v1 of the design session and both of its stories.')
  await wait('reported the pinned task', async () => (await detail(sent.id)).versions[0]!.tasks.length > 0)

  // In flight from here on: the busiest runner never takes these, the design box does
  runner = await seeder.connectRunner('design-box', { slots: 100, roles: ['design'] })

  // Rebuilding, first turn: built on the design box, which holds the session's worktree from here on
  const [noteCard] = NOTE_COMPONENTS
  const edge = await start(notes, 'note-card', 'Give pinned notes a green left edge instead of the pin emoji.')
  await answer(await turn(), 'Pinned notes have a 4px green left edge, and the emoji is gone.',
    good([revised(noteCard, [noteCard.stories[0], ['pinned', 'Pinned', '<article style="border-left:4px solid #2a6;padding-left:.75rem"><h3>Survey dates</h3><p>12 and 19 March.</p></article>', { edge: 'green' }]])]), sha('n1'))

  // Rebuilding: the designer is done, has pushed its commit, and the preview is being built
  await say(edge.id, 'Make the edge a little thinner.')
  const rebuilding = await turn()
  events(rebuilding, [{ type: 'message', text: 'Thinned the edge to 3px on pinned cards.' }])
  runner.sendDesign({ type: 'push.request', sessionId: rebuilding.sessionId, turnId: rebuilding.turnId, epoch: rebuilding.epoch, commit: sha('n2') })
  runner.sendDesign({ type: 'turn.rebuilding', sessionId: rebuilding.sessionId, turnId: rebuilding.turnId, epoch: rebuilding.epoch })
  await wait('started a rebuild', async () => (await detail(rebuilding.sessionId)).status === 'rebuilding')

  // Running: the designer is still working, with its transcript so far
  await start(storefront, null, 'Try a compact variant of the price tag for list rows.')
  const running = await turn()
  events(running, [{ type: 'message', text: 'Reading PriceTag.vue and its stories to see what a compact size needs.' }])
  await wait('heard the running turn', async () => (await detail(running.sessionId)).turns[0]?.steps === 1)

  design.stop()
  runner.close()
}
