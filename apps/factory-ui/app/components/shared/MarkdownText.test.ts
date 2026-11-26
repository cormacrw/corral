// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import MarkdownText from '#layers/factory/app/components/shared/MarkdownText.vue'

vi.mock('#layers/factory/app/queries/shell', () => ({ useShell: () => ({ projects: [{ prefix: 'COR' }, { prefix: 'TA' }], agents: [] }) }))
vi.mock('#layers/factory/app/composables/useTaskFlyout', () => ({ useFlyoutHost: () => ({ docked: () => false, sheets: false }), useTaskFlyout: () => ({ open: vi.fn() }) }))
const mermaid = vi.hoisted(() => ({ initialize: vi.fn(), render: vi.fn() }))
vi.mock('mermaid', () => ({ default: mermaid }))
// The chart library is the lazy part; this stands in for it
vi.mock('#layers/factory/app/components/shared/RichChart.vue', () => ({
  __esModule: true,
  default: defineComponent({ props: { chart: { type: Object, required: true } }, setup: props => () => h('figure', { 'data-testid': 'chart' }, props.chart.title) })
}))
beforeEach(() => {
  vi.stubGlobal('useDevice', () => ({ isMobile: computed(() => false) }))
  vi.stubGlobal('useColorMode', () => ({ value: 'light' }))
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetAllMocks()
})

const router = () => createRouter({ history: createMemoryHistory(), routes: [{ path: '/:all(.*)*', component: { template: '<div />' } }] })
const render = (text: string) => mount(MarkdownText, { props: { text }, global: { plugins: [router()], stubs: { AppModal: true } } })

describe('MarkdownText', () => {
  it('links task refs of known project prefixes only', () => {
    const wrapper = render('COR-3 and TA-12 use SHA-256 over UTF-8')
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/tasks/COR-3', '/tasks/TA-12'])
    expect(wrapper.text()).toBe('COR-3 and TA-12 use SHA-256 over UTF-8')
  })

  it('links code but preserves existing markdown link targets without nested anchors', () => {
    const wrapper = render('`COR-12`\n\n```\nTA-9\n```\n\n[**COR-12** and `TA-9`](/elsewhere)')
    expect(wrapper.findAll('code a').map(a => a.attributes('href'))).toEqual(['/tasks/COR-12', '/tasks/TA-9'])
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/tasks/COR-12', '/tasks/TA-9', '/elsewhere'])
    expect(wrapper.find('a a').exists()).toBe(false)
  })

  it('renders GFM tables', () => {
    const wrapper = render('| File | Change |\n| --- | --- |\n| a.vue | b |')
    expect(wrapper.findAll('td').map(td => td.text())).toEqual(['a.vue', 'b'])
  })

  it('plays a video attachment inline and keeps images as thumbnails', () => {
    const wrapper = render('![demo](attachment:11111111-1111-4111-8111-111111111111 "video") ![shot](attachment:22222222-2222-4222-8222-222222222222)')
    expect(wrapper.find('video').attributes('src')).toBe('/api/attachments/11111111-1111-4111-8111-111111111111/file')
    expect(wrapper.find('video').attributes()).toHaveProperty('controls')
    expect(wrapper.find('img').attributes('src')).toBe('/api/attachments/22222222-2222-4222-8222-222222222222/file')
  })

  it('draws a chart block as a chart', async () => {
    const wrapper = render('```chart\n{"type":"bar","title":"Build time","labels":["a","b"],"series":[{"name":"ms","values":[1,2]}]}\n```')
    await flushPromises()
    await vi.waitFor(() => expect(wrapper.find('[data-testid="chart"]').exists()).toBe(true))
    expect(wrapper.find('[data-testid="chart"]').text()).toBe('Build time')
    expect(wrapper.find('pre').exists()).toBe(false)
  })

  it('shows an invalid chart as its source with the error', () => {
    const wrapper = render('```chart\n{"type":"bar","labels":["a"],"series":[]}\n```')
    expect(wrapper.find('pre').text()).toContain('"labels"')
    expect(wrapper.find('[role="alert"]').text()).toContain('series')
    expect(wrapper.find('[data-testid="chart"]').exists()).toBe(false)
  })

  it('draws a mermaid block with strict security', async () => {
    mermaid.render.mockResolvedValue({ svg: '<svg data-testid="diagram-svg"></svg>' })
    const wrapper = render('```mermaid\ngraph TD; A-->B\n```')
    await vi.waitFor(() => expect(wrapper.find('[data-testid="diagram-svg"]').exists()).toBe(true))
    expect(mermaid.initialize).toHaveBeenCalledWith(expect.objectContaining({ securityLevel: 'strict', startOnLoad: false }))
    expect(mermaid.render).toHaveBeenCalledWith(expect.any(String), 'graph TD; A-->B')
  })

  it('shows a diagram that fails to draw as its source with the error', async () => {
    mermaid.render.mockRejectedValue(new Error('Parse error on line 1'))
    const wrapper = render('```mermaid\nnot a diagram\n```')
    await vi.waitFor(() => expect(wrapper.find('[role="alert"]').exists()).toBe(true))
    expect(wrapper.find('[role="alert"]').text()).toContain('Parse error on line 1')
    expect(wrapper.find('pre').text()).toBe('not a diagram')
  })
})
