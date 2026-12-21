// @vitest-environment happy-dom
import type { Evidence, Review } from '@corral/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h } from 'vue'
import EvidenceList from '#layers/factory/app/features/evidence/components/EvidenceList.vue'
import MarkdownText from '#layers/factory/app/components/shared/MarkdownText.vue'

const kinds = ['screenshot', 'video', 'request', 'note', 'test_output', 'log', 'text', 'other'] as const
const evidence = (criterionId: string | null): Evidence[] => kinds.map((kind): Evidence => ({
  id: kind + criterionId, taskId: 't', criterionId, runId: 'r', round: 0,
  createdAt: new Date().toISOString(),
  ...(kind === 'note'
    ? { kind, note: '**Explained** with `code`.', fileName: null, contentType: null, url: null, size: 0 }
    : { kind, note: '', fileName: kind + '.file', contentType: kind === 'screenshot' ? 'image/png' : kind === 'video' ? 'video/mp4' : 'text/plain', url: '/' + kind, size: 1 })
}))

const review: Review = {
  id: 'review', taskId: 't', runId: 'r', round: 0, headSha: 'abc', verdict: 'approved', summary: '',
  author: { kind: 'agent', role: 'reviewer', runId: 'r' }, createdAt: new Date().toISOString(),
  criteria: [{ criterionId: 'c', met: true, note: 'Reviewer first' }]
}
// Nuxt UI is auto-imported in the app, so stand-ins are registered here
const Stub = defineComponent({ props: { open: Boolean, title: String }, setup: (p, { slots }) => () => h('div', { 'data-open': p.open, 'data-title': p.title }, [slots.actions?.(), slots.default?.(), slots.footer?.()]) })
const render = (items = [...evidence('c'), ...evidence(null)]) => mount(EvidenceList, {
  props: { evidence: items, criteria: [{ id: 'c', text: 'Criterion', position: 0, met: true }], reviews: [review] },
  global: { components: { MarkdownText, Icon: Stub, AppLightbox: Stub } }
})

const fileName = (button: { text: () => string }) => kinds.find(kind => button.text().includes(kind + '.file'))

describe('EvidenceList', () => {
  it('keeps agent artifacts in a closed disclosure per group and human files outside it', () => {
    const wrapper = render()
    const disclosures = wrapper.findAll('details')
    expect(disclosures).toHaveLength(2)
    for (const details of disclosures) {
      expect(details.attributes('open')).toBeUndefined()
      expect(details.findAll('button').map(fileName).sort()).toEqual(['log', 'other', 'test_output', 'text'])
    }
    const human = wrapper.findAll('button').filter(b => !b.element.closest('details'))
    expect(human.map(fileName).sort()).toEqual(['request', 'request', 'screenshot', 'screenshot', 'video', 'video'])
  })

  it('renders notes as markdown and shows the reviewer\'s note on its criterion', () => {
    const wrapper = render()
    expect(wrapper.findAll('strong').map(n => n.text())).toEqual(['Explained', 'Explained'])
    expect(wrapper.text()).toContain('Reviewer first')
  })

  it('opens a file in the viewer', async () => {
    const wrapper = render()
    const body = () => wrapper.get('[data-testid="evidence-viewer-body"]')
    expect(body().find('img').exists()).toBe(false)
    await wrapper.findAll('button').find(b => fileName(b) === 'screenshot')!.trigger('click')
    expect(body().get('img').attributes('src')).toBe('/screenshot')
  })

  it('offers the video file for download', async () => {
    const wrapper = render(evidence('c').filter(e => e.kind === 'video'))
    await wrapper.findAll('button').find(b => fileName(b) === 'video')!.trigger('click')
    expect(wrapper.find('video').exists()).toBe(true)
    const link = wrapper.get('a[download]')
    expect(link.attributes('href')).toBe('/video')
    expect(link.attributes('download')).toBe('video.file')
  })

  it('leaves artifact-only main areas empty and distinguishes missing evidence', () => {
    const wrapper = render(evidence('c').filter(e => e.kind === 'log'))
    expect(wrapper.text()).toContain('Reviewer first')
    expect(wrapper.text()).not.toContain('No evidence')
    expect(wrapper.findAll('button').every(b => b.element.closest('details'))).toBe(true)
    expect(render([]).text()).toContain('No evidence')
  })
})

describe('EvidenceList across runs', () => {
  const Button = defineComponent({ emits: ['click'], setup: (_, { emit, attrs }) => () => h('button', { ...attrs, onClick: () => emit('click') }) })
  const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 12, minute)).toISOString()
  const shot = (id: string, criterionId: string, runId: string, round: number, minute: number): Evidence =>
    ({ id, taskId: 't', criterionId, runId, round, note: '', createdAt: at(minute), kind: 'screenshot', fileName: `${id}.png`, contentType: 'image/png', size: 1, url: `/${id}` })
  const criteria = [{ id: 'a', text: 'First', position: 0, met: true }, { id: 'b', text: 'Second', position: 1, met: true }]
  const renderRuns = (items: Evidence[], requestedAt: string | null = null) => mount(EvidenceList, {
    props: { evidence: items, criteria, reviews: [], requestedAt },
    global: { components: { MarkdownText, Icon: Stub, AppLightbox: Stub, AppButton: Button } }
  })
  const twoRuns = [shot('a1', 'a', 'r1', 0, 0), shot('b1', 'b', 'r1', 0, 1), shot('a2', 'a', 'r2', 1, 10)]

  it('shows the replacement, outdated file and carried file with their own states', () => {
    const wrapper = renderRuns(twoRuns, at(5))
    for (const [id, state] of [['a1', 'outdated'], ['a2', 'new'], ['b1', 'before-request']]) {
      const file = wrapper.get(`img[src="/${id}"]`).element.closest('button')!
      expect(file.closest('details:not([open])')).toBeNull()
      expect(file.querySelector('[data-evidence-state]')?.getAttribute('data-evidence-state')).toBe(state)
    }
  })

  it('keeps resubmitted artifacts closed with their state and round visible', () => {
    const submissions = twoRuns.map(item => ({ ...item, round: item.round + 4 }))
    const artifacts = submissions.map((item): Evidence => ({
      ...item, id: item.id + '-output', kind: 'test_output', fileName: item.id + '.txt', contentType: 'text/plain', url: '/' + item.id + '.txt'
    }))
    const wrapper = renderRuns([...submissions, ...artifacts], at(5))
    expect(wrapper.findAll('details')).toHaveLength(3)
    for (const [id, state, round] of [['a1', 'outdated', '5'], ['a2', 'new', '6'], ['b1', 'before-request', '5']] as const) {
      const disclosure = wrapper.findAll('details').find(d => d.text().includes(id + '.txt'))!
      expect(disclosure.element.open).toBe(false)
      expect(disclosure.get('summary [data-evidence-state]').attributes('data-evidence-state')).toBe(state)
      expect(disclosure.get('summary').text()).toContain(round)
      disclosure.element.open = true
      expect(disclosure.get('button [data-evidence-state]').attributes('data-evidence-state')).toBe(state)
      expect(disclosure.get('button').text()).toContain(round)
    }
  })

  it('flips directly from the replacement to its earlier file with the matching caption state', async () => {
    const wrapper = renderRuns(twoRuns, at(5))
    await wrapper.get('img[src="/a2"]').trigger('click')
    const caption = () => wrapper.get('[data-testid="evidence-viewer-caption"] [data-evidence-state]').attributes('data-evidence-state')
    expect(caption()).toBe('new')
    await wrapper.get('[aria-label="Next file"]').trigger('click')
    expect(wrapper.get('[data-testid="evidence-viewer-body"] img').attributes('src')).toBe('/a1')
    expect(caption()).toBe('outdated')
  })

  it('only folds older submissions after two outdated rounds', async () => {
    const items = [0, 1, 2, 3].map(n => shot(String(n), 'a', 'r' + n, n, n))
    const wrapper = renderRuns(items.slice(0, 3))
    expect(wrapper.findAll('img')).toHaveLength(3)
    await wrapper.setProps({ evidence: items })
    expect(wrapper.findAll('img').map(i => i.attributes('src'))).toEqual(['/3', '/2'])
    await wrapper.get('button[aria-expanded="false"]').trigger('click')
    expect(wrapper.findAll('img')).toHaveLength(4)
  })

  it('shows a first submission without state badges', () => {
    const wrapper = renderRuns(twoRuns.slice(0, 2))
    expect(wrapper.findAll('img')).toHaveLength(2)
    expect(wrapper.find('[data-evidence-state]').exists()).toBe(false)
  })
})
