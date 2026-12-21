// @vitest-environment happy-dom
import type { TaskInboxItem } from '@corral/contracts'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { enableAutoUnmount, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import * as vue from 'vue'
import type { InboxPanelContext } from '#layers/factory/app/features/inbox/composables/useInboxPanel'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { taskItem } from '#layers/factory/app/features/inbox/test-items'
import InboxHumanChecks from '#layers/factory/app/features/inbox/components/InboxHumanChecks.vue'
import InboxPanel from '#layers/factory/app/features/inbox/components/InboxPanel.vue'
import InboxPanelFooter from '#layers/factory/app/features/inbox/components/InboxPanelFooter.vue'
import TaskRefText from '#layers/factory/app/components/shared/TaskRefText.vue'

enableAutoUnmount(afterEach)

vi.mock('#layers/factory/app/queries/shell', () => ({ useShell: () => ({ projects: [{ prefix: 'COR' }], agents: [] }) }))
vi.mock('#layers/factory/app/components/shared/TaskLink.vue', () => ({ default: { props: ['taskRef'], template: '<a :href="`/tasks/${taskRef}`"><slot /></a>' } }))

afterEach(() => {
  vi.unstubAllGlobals()
})

it('links known refs in the TL;DR of an item with no message', () => {
  for (const name of ['ref', 'computed'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useRouter', () => ({ resolve: (path: string) => ({ href: path }) }))
  const item: TaskInboxItem = { ...taskItem('COR-5', 'blocked'), message: undefined, body: '## Why\n\nBlocked on COR-12, not XX-3.\n\nMore detail.' }
  const ctx = { item, task: null, evidence: [], reviews: [], actions: [], tab: 'overview' } as unknown as InboxPanelContext
  const wrapper = mount(InboxPanel, {
    props: { ctx },
    global: {
      plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]],
      components: { TaskRefText },
      stubs: { InboxPanelMeta: true, InboxPanelVerdict: true, InboxPanelActions: true, InboxPanelArtifacts: true, InboxPanelDetails: true, InboxPanelTray: true, InboxPanelThumbBar: true, EvidenceViewer: true, AppButton: true, AppAlert: true, AppTabs: true, UiSkeleton: true, Icon: true }
    }
  })
  expect(wrapper.text()).toContain('Blocked on COR-12, not XX-3.')
  expect(wrapper.text()).not.toContain('More detail.')
  expect(wrapper.findAll('a').map(a => [a.attributes('href'), a.text()])).toEqual([['/tasks/COR-12', 'COR-12']])
})

it.each([false, true])('lists the human checks approving confirms by the actions, not up front (mobile=%s)', (mobile) => {
  for (const name of ['ref', 'computed'] as const) vi.stubGlobal(name, vue[name])
  vi.stubGlobal('useRouter', () => ({ resolve: (path: string) => ({ href: path }) }))
  const criteria = [
    { id: 'a', position: 0, text: 'Feels right on a real phone', checkedByHuman: true, met: null },
    { id: 'b', position: 1, text: 'Saves the draft', checkedByHuman: false, met: true }
  ]
  const ctx = { item: taskItem('COR-5', 'human_review'), task: { acceptanceCriteria: criteria }, evidence: [], reviews: [], actions: [{ value: 'approve', label: 'Approve', icon: 'i' }], tab: 'overview' } as unknown as InboxPanelContext
  const wrapper = mount(InboxPanel, {
    props: { ctx, mobile },
    global: {
      plugins: [[VueQueryPlugin, { queryClient: testQueryClient() }]],
      components: { InboxPanelFooter },
      stubs: {
        InboxPanelMeta: true, InboxPanelVerdict: true, InboxPanelArtifacts: true, InboxPanelDetails: true, InboxPanelOverview: true, InboxPanelDeliveryContext: true, InboxPanelTray: true, EvidenceViewer: true, AppButton: true, AppAlert: true, AppTabs: true, UiSkeleton: true, Icon: true,
        MarkdownText: { props: ['text'], template: '<span>{{ text }}</span>' },
        InboxPanelActions: { template: '<div data-bar />' },
        InboxPanelThumbBar: { components: { InboxHumanChecks }, props: ['checks'], template: '<div data-bar><InboxHumanChecks :checks="checks" /></div>' },
        InboxPanelLayout: { template: '<div><header><slot name="header" /></header><slot /><footer><slot name="footer" /></footer></div>' }
      }
    }
  })
  expect(wrapper.get('footer [data-testid="inbox-human-checks"]').findAll('li').map(li => li.text())).toEqual(['Feels right on a real phone'])
  expect(wrapper.find('header [data-testid="inbox-human-checks"]').exists()).toBe(false)
})
