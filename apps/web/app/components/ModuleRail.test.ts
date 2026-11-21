// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, reactive, ref, watch } from 'vue'
import { useModules } from '#layers/ui/app/composables/useModules'

// Two layers' registrations, as Nuxt merges them, out of rail order
const appConfig = {
  modules: [
    { id: 'stable', label: 'Stable', icon: 'i-hugeicons-barns', to: '/stable', match: '/stable', order: 10 },
    { id: 'factory', label: 'Factory', icon: 'i-hugeicons-factory-01', to: '/home', match: '/', order: 0 }
  ]
}
const route = reactive({ path: '/projects/corral/board', fullPath: '/projects/corral/board' })
const state = new Map<string, unknown>()
vi.stubGlobal('computed', computed)
vi.stubGlobal('watch', watch)
vi.stubGlobal('useAppConfig', () => appConfig)
vi.stubGlobal('useRoute', () => route)
vi.stubGlobal('useState', (key: string, init: () => unknown) => {
  if (!state.has(key)) state.set(key, ref(init()))
  return state.get(key)
})
vi.stubGlobal('useModules', useModules)

const { default: ModuleRail } = await import('./ModuleRail.vue')

const Link = defineComponent({ props: ['to'], setup: (props, { slots, attrs }) => () => h('a', { ...attrs, href: props.to }, slots.default?.()) })
const Plain = defineComponent({ setup: (_, { slots }) => () => h('span', slots.default?.()) })
const global = { components: { NuxtLink: Link, Icon: Plain } }

enableAutoUnmount(afterEach)
afterEach(() => {
  state.clear()
  route.path = route.fullPath = '/projects/corral/board'
})

const links = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('nav a').map(a => ({ label: a.attributes('aria-label'), href: a.attributes('href'), current: a.attributes('aria-current') === 'true' }))

describe('module rail', () => {
  it('lists every registered module in order, with the route\'s module current', () => {
    const wrapper = mount(ModuleRail, { global })
    expect(links(wrapper)).toEqual([
      { label: 'Factory', href: '/home', current: true },
      { label: 'Stable', href: '/stable', current: false }
    ])
  })

  it('follows the route into another module', async () => {
    const wrapper = mount(ModuleRail, { global })
    route.path = route.fullPath = '/stable'
    await nextTick()
    expect(links(wrapper).find(l => l.current)?.label).toBe('Stable')
  })

  it('goes back to the page a module was left on', async () => {
    const wrapper = mount(ModuleRail, { global })
    route.path = route.fullPath = '/stable'
    await flushPromises()
    expect(links(wrapper)).toEqual([
      { label: 'Factory', href: '/projects/corral/board', current: false },
      { label: 'Stable', href: '/stable', current: true }
    ])
  })
})
