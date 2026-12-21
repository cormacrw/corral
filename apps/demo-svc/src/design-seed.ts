import type { DesignDeclaration, DesignProject, Project } from '@corral/contracts'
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
type Components = typeof COMPONENTS | typeof NOTE_COMPONENTS | readonly []

function bundle(components: Components): string {
  const files: Record<string, string> = {
    'index.html': page('Catalog', `<h1>Components</h1><ul>${components.map(c => c.stories.map(([id, title]) => `<li><a href="stories/${c.id}-${id}.html">${c.title}: ${title}</a></li>`).join('')).join('')}</ul>`),
    'catalog.css': 'body{font:16px system-ui;margin:2rem}button{font:inherit;padding:.5rem 1rem;border-radius:.5rem;border:1px solid #888;background:none}.primary{background:#2a6;color:#fff;border-color:#2a6}.price{font-weight:600}',
    'catalog.json': JSON.stringify({
      version: 1,
      components: components.map(c => ({ id: c.id, title: c.title, group: c.group, source: c.source, notes: c.notes, props: c.props, stories: c.stories.map(([id, title]) => ({ id, title, path: `stories/${c.id}-${id}.html`, props: {} })) }))
    })
  }
  for (const c of components) for (const [id, title, body] of c.stories) files[`stories/${c.id}-${id}.html`] = page(`${c.title}: ${title}`, body, '../')
  return tar(files)
}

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
  const good = (components: Components): Answer => ({ status: 'succeeded', bundle: { dataBase64: bundle(components) }, log: `$ pnpm catalog\n${components.length} components\nwrote dist/catalog` })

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
}
