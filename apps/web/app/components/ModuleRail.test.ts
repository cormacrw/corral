// @vitest-environment happy-dom
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, nextTick, reactive, readonly, ref, watch } from 'vue'
import { useModules } from '#layers/ui/app/composables/useModules'
import { useSidebarPeek } from '#layers/ui/app/composables/useSidebarPeek'
import { useModuleBadges } from '#layers/ui/app/composables/useModuleBadges'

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
vi.stubGlobal('readonly', readonly)
vi.stubGlobal('useAppConfig', () => appConfig)
vi.stubGlobal('useRoute', () => route)
vi.stubGlobal('useState', (key: string, init: () => unknown) => {
  if (!state.has(key)) state.set(key, ref(init()))
  return state.get(key)
})
vi.stubGlobal('useModules', useModules)
vi.stubGlobal('useSidebarPeek', useSidebarPeek)
vi.stubGlobal('useModuleBadges', useModuleBadges)

const { default: ModuleRail } = await import('./ModuleRail.vue')

const Link = defineComponent({ props: ['to'], setup: (props, { slots, attrs }) => () => h('a', { ...attrs, href: props.to }, slots.default?.()) })
const Plain = defineComponent({ setup: (_, { slots }) => () => h('span', slots.default?.()) })
const global = { components: { NuxtLink: Link, Icon: Plain } }

enableAutoUnmount(afterEach)
afterEach(() => {
  state.clear()
  route.path = route.fullPath = '/projects/corral/board'
})

const links = (wrapper: ReturnType<typeof mount>) => wrapper.findAll('nav a').map(a => ({ label: a.find('span.truncate').text(), href: a.attributes('href'), current: a.attributes('aria-current') === 'true' }))

describe('module rail', () => {
  it('lists every registered module in order, with the route\'s module current', () => {
    const wrapper = mount(ModuleRail, { global })
    expect(links(wrapper)).toEqual([
      { label: 'Factory', href: '/home', current: true },
      { label: 'Stable', href: '/stable', current: false },
      { label: 'Settings', href: '/settings', current: false }
    ])
  })

  it('marks Settings, not the module that serves it, and keeps that module\'s last page', async () => {
    const wrapper = mount(ModuleRail, { global })
    route.path = route.fullPath = '/settings/profile'
    await flushPromises()
    expect(links(wrapper).filter(l => l.current).map(l => l.label)).toEqual(['Settings'])
    expect(links(wrapper).find(l => l.label === 'Factory')?.href).toBe('/projects/corral/board')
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
      { label: 'Stable', href: '/stable', current: true },
      { label: 'Settings', href: '/settings', current: false }
    ])
  })

  it('slides a collapsed sidebar out while the pointer is over it', async () => {
    vi.useFakeTimers()
    try {
      const wrapper = mount(ModuleRail, { global })
      const { peeking } = useSidebarPeek()
      await wrapper.find('nav').trigger('mouseenter')
      expect(peeking.value).toBe(true)
      await wrapper.find('nav').trigger('mouseleave')
      vi.advanceTimersByTime(500)
      expect(peeking.value).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows the count a module keeps on its button', async () => {
    const wrapper = mount(ModuleRail, { global })
    useModuleBadges().value = { stable: 3 }
    await nextTick()
    expect(wrapper.findAll('nav a').map(a => a.text())).toEqual(['Factory', '3Stable', 'Settings'])
  })
})
