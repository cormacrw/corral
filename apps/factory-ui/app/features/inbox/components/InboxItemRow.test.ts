// @vitest-environment happy-dom
import type { TaskInboxItem } from '@corral/contracts'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it } from 'vitest'
import * as vue from 'vue'
import { taskItem } from '#layers/factory/app/features/inbox/test-items'
import InboxItemRow from '#layers/factory/app/features/inbox/components/InboxItemRow.vue'

enableAutoUnmount(afterEach)

const avatar = vue.defineComponent({ props: ['name'], setup: p => () => vue.h('i', { 'data-avatar': p.name }) })
const thumbnail = vue.defineComponent({ setup: () => () => vue.h('i') })

function mountRow(item: TaskInboxItem) {
  return mount(InboxItemRow, {
    props: { item },
    global: { components: { AgentAvatar: avatar, ProjectThumbnail: thumbnail } }
  })
}

it('shows the sender where other rows do, with the project as a tag', () => {
  const item = taskItem('COR-1', 'question', { sender: { name: 'Renamed PM', role: 'pm' }, subject: 'Push notifications' })
  const row = mountRow(item)
  expect(row.text()).toContain('Renamed PM')
  expect(row.text()).toContain('Push notifications')
  expect(row.text()).toContain(item.project!.name)
})

it('marks unread items', () => {
  const item = taskItem('COR-1', 'question')
  expect(mountRow(item).find('[aria-label="Unread"]').exists()).toBe(false)
  expect(mountRow({ ...item, unread: true }).find('[aria-label="Unread"]').exists()).toBe(true)
})
