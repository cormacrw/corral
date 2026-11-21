// @vitest-environment happy-dom
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defineComponent, h, ref, watch } from 'vue'
import type { RunnerInfo, RunnerStatus } from '@corral/contracts'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { stableKeys } from '#layers/stable/app/queries/machines'

vi.stubGlobal('ref', ref)
vi.stubGlobal('watch', watch)

const { default: MachineForget } = await import('./MachineForget.vue')

const offline = { id: 'm-2', name: 'old-mini', online: false } as RunnerInfo
const status = { runners: [{ id: 'm-1', name: 'home-server', online: true }, offline], protocol: 2 } as unknown as RunnerStatus
let answer: Response

const Button = defineComponent({ props: ['label'], emits: ['click'], setup: (props, { emit }) => () => h('button', { onClick: () => emit('click') }, props.label) })
const Modal = defineComponent({ props: ['open'], setup: (props, { slots }) => () => props.open ? h('div', { role: 'dialog' }, [slots.body?.(), slots.footer?.()]) : null })
const Alert = defineComponent({ props: ['title'], setup: props => () => h('p', { role: 'alert' }, props.title) })

enableAutoUnmount(afterEach)
beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => url === '/api/stable/status' ? new Response(JSON.stringify(status)) : answer))
})

function mountForget() {
  const client = testQueryClient()
  client.setQueryData(stableKeys.status(), status)
  const wrapper = mount(MachineForget, { props: { runner: offline }, global: { plugins: [[VueQueryPlugin, { queryClient: client }]], components: { AppButton: Button, AppModal: Modal, AppAlert: Alert } } })
  return { wrapper, client }
}
const click = (wrapper: ReturnType<typeof mount>, label: string) => wrapper.findAll('button').find(b => b.text() === label)!.trigger('click')

describe('Forget machine', () => {
  it('asks first, then forgets the machine and drops it from the list', async () => {
    answer = new Response(null, { status: 204 })
    const { wrapper, client } = mountForget()
    await click(wrapper, 'Forget')
    expect(fetch).not.toHaveBeenCalled()
    await click(wrapper, 'Forget machine')
    await flushPromises()
    expect(fetch).toHaveBeenCalledWith('/api/stable/runners/m-2', expect.objectContaining({ method: 'DELETE' }))
    expect(client.getQueryData<RunnerStatus>(stableKeys.status())?.runners.map(r => r.id)).not.toContain('m-2')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(false)
  })

  it('says why when the machine came back online', async () => {
    answer = new Response(JSON.stringify({ error: { code: 'runner_online' } }), { status: 409 })
    const { wrapper } = mountForget()
    await click(wrapper, 'Forget')
    await click(wrapper, 'Forget machine')
    await flushPromises()
    expect(wrapper.get('[role="alert"]').text()).toContain('online')
    expect(wrapper.find('[role="dialog"]').exists()).toBe(true)
  })
})
