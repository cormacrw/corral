// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref, watch } from 'vue'
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { stableKeys } from '#layers/stable/app/queries/machines'

vi.stubGlobal('computed', computed)
vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)
vi.stubGlobal('useCopy', () => vi.fn())

const { default: MachineAdd } = await import('./MachineAdd.vue')

const machine = (id: string, name: string): RunnerInfo => ({
  id, name, online: true, slots: 2, slotsInUse: 0, protocol: 2, needsUpdate: false, connectedAt: null, lastHeartbeatAt: null,
  runtimes: [], roles: [], commit: 'a', serverCommit: 'a', behind: false, draining: false, updateRequested: false
} as unknown as RunnerInfo)
const statusWith = (...runners: RunnerInfo[]) => ({ runners, protocol: 2, online: true, runnerId: null, name: null, connectedAt: null, lastHeartbeatAt: null } as unknown as RunnerStatus)

let connected: RunnerInfo[] = []
const requests: { method: string, url: string, body: unknown }[] = []
const json = (data: unknown) => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } })

const Button = defineComponent({ props: ['label', 'ariaLabel'], emits: ['click'], setup: (props, { emit }) => () => h('button', { 'aria-label': props.ariaLabel, 'onClick': () => emit('click') }, props.label) })
const Modal = defineComponent({ props: ['open', 'title'], setup: (props, { slots }) => () => props.open ? h('div', { role: 'dialog' }, [slots.body?.(), slots.footer?.()]) : null })
const Input = defineComponent({ props: ['modelValue'], emits: ['update:modelValue'], setup: (props, { emit }) => () => h('input', { value: props.modelValue, onInput: (e: Event) => emit('update:modelValue', (e.target as HTMLInputElement).value) }) })
const Plain = defineComponent({ props: ['title'], setup: (props, { slots }) => () => h('div', [props.title, slots.default?.()]) })

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] })
  connected = [machine('m-1', 'home-server')]
  requests.length = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    requests.push({ method: init.method!, url, body: init.body ? JSON.parse(init.body as string) : undefined })
    if (url === '/api/stable/status') return json(statusWith(...connected))
    if (url === '/api/stable/join-tokens') {
      return json({ token: 'tok-123', expiresAt: new Date(Date.now() + 15 * 60_000).toISOString(), commands: { docker: 'docker run … tok-123', linux: 'curl … tok-123' } })
    }
    return new Response(null, { status: 404 })
  }))
})
afterEach(() => vi.useRealTimers())

function mountAdd() {
  const client = testQueryClient()
  client.setQueryData(stableKeys.status(), statusWith(...connected))
  const wrapper = mount(MachineAdd, {
    global: {
      plugins: [[VueQueryPlugin, { queryClient: client }]],
      components: { AppButton: Button, AppModal: Modal, AppInput: Input, AppFormField: Plain, AppAlert: Plain }, stubs: { Icon: true }
    }
  })
  return wrapper
}
const button = (wrapper: ReturnType<typeof mount>, label: string) => wrapper.findAll('button').find(b => b.text() === label)!

describe('Add machine', () => {
  it('asks for a join token and shows the commands that use it', async () => {
    const wrapper = mountAdd()
    await button(wrapper, 'Add machine').trigger('click')
    await wrapper.get('input').setValue('gaming-pc')
    await button(wrapper, 'Get join command').trigger('click')
    await flushPromises()

    expect(requests.find(r => r.url === '/api/stable/join-tokens')).toMatchObject({ method: 'POST', body: { name: 'gaming-pc' } })
    expect(wrapper.get('[data-testid="join-command-docker"]').text()).toContain('tok-123')
    expect(wrapper.get('[data-testid="join-command-linux"]').text()).toContain('tok-123')
    expect(wrapper.get('[data-testid="join-progress"]').text()).toContain('Waiting')
  })

  it('watches for the new machine and says when it connects', async () => {
    const wrapper = mountAdd()
    await button(wrapper, 'Add machine').trigger('click')
    await button(wrapper, 'Get join command').trigger('click')
    await flushPromises()

    connected = [...connected, machine('m-2', 'gaming-pc')]
    await vi.advanceTimersByTimeAsync(2_000)
    await flushPromises()
    expect(wrapper.get('[data-testid="join-progress"]').text()).toContain('gaming-pc connected')
  })

  it('stops watching once closed', async () => {
    const wrapper = mountAdd()
    await button(wrapper, 'Add machine').trigger('click')
    await button(wrapper, 'Get join command').trigger('click')
    await flushPromises()
    await button(wrapper, 'Close').trigger('click')
    const before = requests.filter(r => r.url === '/api/stable/status').length
    await vi.advanceTimersByTimeAsync(10_000)
    expect(requests.filter(r => r.url === '/api/stable/status').length).toBe(before)
  })
})
