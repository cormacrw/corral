// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { HTML_HEIGHT, HTML_HEIGHT_MESSAGE, HTML_PREVIEW_CSP } from '#layers/factory/app/utils/html-preview'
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

  describe('html blocks', () => {
    const SOURCE = '<style>p { color: red }</style><p>Header</p><script>document.title = "x"</script>'
    const html = async (text = `\`\`\`html\n${SOURCE}\n\`\`\``) => {
      const wrapper = mount(MarkdownText, { props: { text }, attachTo: document.body, global: { plugins: [router()], stubs: { AppModal: { props: ['open'], template: '<div v-if="open"><slot name="body" /></div>' } } } })
      await vi.waitFor(() => expect(wrapper.find('[data-testid="rich-html"]').exists()).toBe(true))
      return wrapper
    }
    const frameHeight = (wrapper: Awaited<ReturnType<typeof html>>) => (wrapper.find('iframe').element as HTMLIFrameElement).style.height
    const post = (source: unknown, data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: source as MessageEventSource }))

    it('shows an html block in a frame sandboxed to scripts only, behind the content policy', async () => {
      const wrapper = await html()
      const frame = wrapper.find('iframe')
      expect(frame.attributes('sandbox')).toBe('allow-scripts')
      const srcdoc = frame.attributes('srcdoc')!
      expect(srcdoc.startsWith(`<!doctype html><meta http-equiv="Content-Security-Policy" content="${HTML_PREVIEW_CSP}">`)).toBe(true)
      expect(HTML_PREVIEW_CSP).toContain('default-src \'none\'')
      expect(HTML_PREVIEW_CSP).not.toMatch(/https?:|\*|connect-src|'self'/)
      // The agent's markup comes whole, after the policy
      expect(srcdoc.endsWith(SOURCE)).toBe(true)
      expect(wrapper.find('pre').exists()).toBe(false)
      wrapper.unmount()
    })

    it('takes its height from its own frame only, within limits', async () => {
      const wrapper = await html()
      const own = (wrapper.find('iframe').element as HTMLIFrameElement).contentWindow
      expect(own).toBeTruthy()
      expect(frameHeight(wrapper)).toBe(`${HTML_HEIGHT.fallback}px`)

      post(window, { type: HTML_HEIGHT_MESSAGE, height: 500 })
      post(null, { type: HTML_HEIGHT_MESSAGE, height: 500 })
      await flushPromises()
      expect(frameHeight(wrapper)).toBe(`${HTML_HEIGHT.fallback}px`)

      post(own, { type: HTML_HEIGHT_MESSAGE, height: 500 })
      await flushPromises()
      expect(frameHeight(wrapper)).toBe('500px')

      post(own, { type: HTML_HEIGHT_MESSAGE, height: 50_000 })
      await flushPromises()
      expect(frameHeight(wrapper)).toBe(`${HTML_HEIGHT.max}px`)
      post(own, { type: HTML_HEIGHT_MESSAGE, height: 1 })
      await flushPromises()
      expect(frameHeight(wrapper)).toBe(`${HTML_HEIGHT.min}px`)

      // Anything that isn't a height changes nothing
      post(own, { type: 'something-else', height: 400 })
      post(own, { type: HTML_HEIGHT_MESSAGE, height: '400' })
      await flushPromises()
      expect(frameHeight(wrapper)).toBe(`${HTML_HEIGHT.min}px`)
      wrapper.unmount()
    })

    it('switches to the source and back', async () => {
      const wrapper = await html()
      await wrapper.find('[data-testid="rich-html-source-toggle"]').trigger('click')
      expect(wrapper.find('iframe').exists()).toBe(false)
      expect(wrapper.find('pre').text()).toBe(SOURCE)
      await wrapper.find('[data-testid="rich-html-source-toggle"]').trigger('click')
      expect(wrapper.find('iframe').exists()).toBe(true)
      wrapper.unmount()
    })

    it('opens the same sandboxed document in a larger view', async () => {
      const wrapper = await html()
      expect(wrapper.find('[data-testid="rich-html-larger-frame"]').exists()).toBe(false)
      await wrapper.find('[data-testid="rich-html-larger"]').trigger('click')
      const larger = wrapper.find('[data-testid="rich-html-larger-frame"]')
      expect(larger.attributes('sandbox')).toBe('allow-scripts')
      expect(larger.attributes('srcdoc')).toContain(HTML_PREVIEW_CSP)
      expect(larger.attributes('srcdoc')!.endsWith(SOURCE)).toBe(true)
      wrapper.unmount()
    })

    it('leaves other fences as code', async () => {
      const wrapper = render('```xml\n<a/>\n```\n\n```\n<b>plain</b>\n```')
      await flushPromises()
      expect(wrapper.find('iframe').exists()).toBe(false)
      expect(wrapper.findAll('pre').map(pre => pre.text())).toEqual(['<a/>', '<b>plain</b>'])
    })
  })
})
