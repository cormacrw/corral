// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import { attachmentUrl } from '@corral/core'
import RichTextText from '#layers/factory/app/components/shared/RichTextText.vue'

vi.mock('#layers/factory/app/queries/shell', () => ({ useShell: () => ({ projects: [{ prefix: 'COR' }], agents: [] }) }))
vi.mock('#layers/factory/app/components/shared/TaskLink.vue', () => ({ default: { props: ['taskRef'], template: '<a :href="`/tasks/${taskRef}`"><slot /></a>' } }))

it('links rich descriptions without interpreting literal markdown or replacing marked links', () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:all(.*)*', component: { template: '<div />' } }] })
  const wrapper = mount(RichTextText, {
    props: { doc: { type: 'doc', content: [
      { type: 'paragraph', content: [{ type: 'text', text: '*literal* COR-12', marks: [{ type: 'bold' }] }] },
      { type: 'paragraph', content: [{ type: 'text', text: 'COR-9', marks: [{ type: 'code' }, { type: 'link', attrs: { href: '/original' } }] }] },
      { type: 'codeBlock', content: [{ type: 'text', text: 'COR-8 <script>bad()</script>' }] }
    ] } },
    global: { plugins: [router] }
  })
  expect(wrapper.get('strong').text()).toBe('*literal* COR-12')
  expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['/tasks/COR-12', '/original', '/tasks/COR-8'])
  expect(wrapper.get('pre code a').text()).toBe('COR-8')
  expect(wrapper.find('script').exists()).toBe(false)
})

it('keeps external and attachment images and drops unsafe sources', () => {
  const id = '11111111-1111-4111-8111-111111111111'
  const wrapper = mount(RichTextText, { props: { doc: { type: 'doc', content: [
    { type: 'image', attrs: { src: 'https://example.com/x.png', alt: '' } },
    { type: 'image', attrs: { src: `attachment:${id}`, alt: 'Shot' } },
    { type: 'image', attrs: { src: 'javascript:alert(1)', alt: 'Unsafe' } }
  ] } } })
  const images = wrapper.findAll('img')
  expect(images.map(image => image.attributes('src'))).toEqual(['https://example.com/x.png', attachmentUrl(id)])
  expect(wrapper.text()).toBe('Unsafe')
})

it('preserves underline marks around linked task refs', () => {
  const wrapper = mount(RichTextText, { props: { doc: { type: 'doc', content: [
    { type: 'paragraph', content: [{ type: 'text', text: 'Follow COR-12', marks: [{ type: 'underline' }] }] }
  ] } } })
  expect(wrapper.get('u').text()).toBe('Follow COR-12')
  expect(wrapper.get('u a').attributes('href')).toBe('/tasks/COR-12')
})

it('shows the placeholder for a missing description and an empty document', () => {
  const texts = [null, { type: 'doc', content: [] }, { type: 'doc', content: [{ type: 'paragraph' }] }]
    .map(doc => mount(RichTextText, { props: { doc } }).text())
  expect(texts[0]).not.toBe('')
  expect(new Set(texts).size).toBe(1)
})

it('hides only a trailing blank paragraph', () => {
  const blank = { type: 'paragraph' }
  const text = (value: string) => ({ type: 'paragraph', content: [{ type: 'text', text: value }] })
  const paragraphs = (content: unknown[]) => mount(RichTextText, { props: { doc: { type: 'doc', content } } }).findAll('p').map(p => p.text())
  expect(paragraphs([text('One'), blank])).toEqual(['One'])
  expect(paragraphs([text('One'), blank, text('Two')])).toEqual(['One', '', 'Two'])
  expect(paragraphs([blank, text('One')])).toEqual(['', 'One'])
})
