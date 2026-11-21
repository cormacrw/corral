// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { focusManager, VueQueryPlugin } from '@tanstack/vue-query'
import { computed, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { PullRequestStatus } from '@corral/contracts'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { PULL_REQUESTS_POLL_MS, pullRequestsQuery } from '#layers/factory/app/queries/projects'

import ProjectPullRequests from '#layers/factory/app/features/projects/components/pull-requests/ProjectPullRequests.vue'
import PullRequestCards from '#layers/factory/app/features/projects/components/pull-requests/PullRequestCards.vue'
import PullRequestMerge from '#layers/factory/app/features/projects/components/pull-requests/PullRequestMerge.vue'
import { usePullRequests } from '#layers/factory/app/features/projects/composables/usePullRequests'

const pullRequests = vi.hoisted(() => vi.fn())
vi.mock('#layers/factory/app/queries/api', () => ({ api: { projects: { pullRequests } } }))
vi.mock('#layers/factory/app/features/projects/utils/pull-requests', () => {
  const cell = () => ({ label: '', color: 'neutral', detail: '' })
  return { ciCell: cell, evidenceCell: cell, mergeCell: cell, rebaseCell: cell, reviewCell: cell }
})

const route = reactive({ params: { slug: 'corral' } })
for (const [name, value] of Object.entries({
  computed, ref, useSeoMeta: vi.fn(), usePullRequests,
  useProject: () => ({ slug: computed(() => route.params.slug), project: ref({ slug: route.params.slug }) }),
  useTaskFlyout: () => ({ ref: ref(null) }), useDevice: () => ({ isMobile: ref(true) })
})) vi.stubGlobal(name, value)
const { default: PullRequests } = await import('./pull-requests.vue')

const pr = (taskRef: string) => ({
  taskRef, taskTitle: taskRef, taskStatus: 'human_review', pr: { number: 1, url: '' },
  merge: { eligible: false, gates: [] }, humanReviewOutstanding: false
}) as unknown as PullRequestStatus

function hideTab(hidden: boolean): void {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue(hidden ? 'hidden' : 'visible')
  document.dispatchEvent(new Event('visibilitychange', { bubbles: true }))
}

let client: ReturnType<typeof testQueryClient>
const mountPage = () => mount(PullRequests, {
  global: {
    plugins: [[VueQueryPlugin, { queryClient: client }]],
    components: { ProjectPullRequests, PullRequestCards, PullRequestMerge, AppPanel: defineComponent({ setup: (_, { slots }) => () => h('div', slots.default?.()) }) },
    stubs: { MobilePageHeader: true, UiSkeleton: true, AppLoadError: true, AppButton: true, AppBadge: true, Icon: true, StatusBadge: true, TaskFlyout: true }
  }
})

beforeEach(() => {
  vi.useFakeTimers()
  client = testQueryClient()
  route.params.slug = 'corral'
  pullRequests.mockReset().mockImplementation(async (slug: string) => [pr(`${slug}-1`)])
})
afterEach(() => {
  client.clear()
  vi.useRealTimers()
  vi.restoreAllMocks()
  focusManager.setFocused(undefined)
})

it('reads GitHub every 30 seconds while the tab is visible and stops while hidden', async () => {
  const wrapper = mountPage()
  await vi.advanceTimersByTimeAsync(0)
  expect(pullRequests).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(PULL_REQUESTS_POLL_MS)
  expect(pullRequests).toHaveBeenCalledTimes(2)
  await vi.advanceTimersByTimeAsync(PULL_REQUESTS_POLL_MS)
  expect(pullRequests).toHaveBeenCalledTimes(3)
  hideTab(true)
  await vi.advanceTimersByTimeAsync(5 * PULL_REQUESTS_POLL_MS)
  expect(pullRequests).toHaveBeenCalledTimes(3)
  hideTab(false)
  await vi.advanceTimersByTimeAsync(0)
  expect(pullRequests).toHaveBeenCalledTimes(4)
  wrapper.unmount()
  const stopped = pullRequests.mock.calls.length
  await vi.advanceTimersByTimeAsync(5 * PULL_REQUESTS_POLL_MS)
  expect(pullRequests).toHaveBeenCalledTimes(stopped)
})

it('shows a project\'s cached list at once when switching back to it', async () => {
  const wrapper = mountPage()
  await flushPromises()
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.text()).toContain('corral-1')
  route.params.slug = 'other'
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.text()).toContain('other-1')
  pullRequests.mockImplementation(() => new Promise(() => {}))
  route.params.slug = 'corral'
  await nextTick()
  expect(wrapper.text()).toContain('corral-1')
  expect(wrapper.text()).not.toContain('other-1')
  wrapper.unmount()
})

it('uses the parent-prefetched list without a request on mount, even when stale', async () => {
  await client.prefetchQuery(pullRequestsQuery('corral'))
  await vi.advanceTimersByTimeAsync(2 * PULL_REQUESTS_POLL_MS)
  expect(pullRequests).toHaveBeenCalledTimes(1)
  const wrapper = mountPage()
  await vi.advanceTimersByTimeAsync(0)
  expect(wrapper.text()).toContain('corral-1')
  expect(pullRequests).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(PULL_REQUESTS_POLL_MS)
  expect(pullRequests).toHaveBeenCalledTimes(2)
  wrapper.unmount()
})
