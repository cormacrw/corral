// @vitest-environment happy-dom
import { waitingThreads } from '#layers/reins/app/features/plan/utils/plan-attention'
import { VueQueryPlugin } from '@tanstack/vue-query'
import { testQueryClient } from '#layers/ui/app/lib/mount-with-query'
import { reinsKeys } from '#layers/reins/app/queries/keys'
import { reinsApi } from '#layers/reins/app/queries/api'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { EffectScope, Ref } from 'vue'
import { computed, defineComponent, effectScope, h, nextTick, reactive, ref, watch } from 'vue'
import type { PlanSession } from '@corral/contracts'

vi.mock('#layers/reins/app/queries/api', () => ({ reinsApi: { sessions: vi.fn() } }))

const session = (id: string, closed = false): PlanSession => ({
  id, closed, projectId: 'p-1', title: id, preview: '', runtime: 'codex', model: null,
  unread: false, status: 'none', activeRunId: null, createdAt: '', updatedAt: ''
})

describe('open Plan threads', () => {
  let client = testQueryClient()
  let state: Ref<{ loaded: boolean, planSessions: PlanSession[] }>
  let route: { params: { sessionId?: string } }
  let stored: Ref<string[]>
  const wrappers: ReturnType<typeof mount>[] = []
  let scope: EffectScope

  beforeEach(() => {
    vi.resetModules()
    client = testQueryClient()
    state = ref({ loaded: false, planSessions: [session('a'), session('b'), session('closed', true)] })
    vi.mocked(reinsApi.sessions).mockImplementation(() => new Promise(() => {}))
    // The server's list, as the live stream writes it to the cache
    scope = effectScope()
    scope.run(() => {
      watch(() => state.value.planSessions, sessions => client.setQueryData(reinsKeys.sessions(), sessions), { flush: 'sync' })
      watch(() => state.value.loaded, (loaded) => {
        if (loaded) client.setQueryData(reinsKeys.sessions(), state.value.planSessions)
      }, { flush: 'sync' })
    })
    route = reactive({ params: {} })
    stored = ref(['a', 'b', 'missing', 'closed'])
    vi.stubGlobal('computed', computed)
    vi.stubGlobal('watch', watch)
    vi.stubGlobal('effectScope', effectScope)
    vi.stubGlobal('useLocalStorage', () => stored)
    vi.stubGlobal('useRoute', () => route)
  })
  afterEach(() => {
    scope.stop()
    wrappers.splice(0).forEach(w => w.unmount())
    vi.unstubAllGlobals()
  })

  async function setup() {
    const { useOpenPlanSessions } = await import('#layers/reins/app/features/plan/composables/usePlanThreads')
    let result!: ReturnType<typeof useOpenPlanSessions>
    wrappers.push(mount(defineComponent({ setup() {
      result = useOpenPlanSessions()
      return () => h('div')
    } }), { global: { plugins: [[VueQueryPlugin, { queryClient: client }]] } }))
    return result
  }

  it('counts and lists waiting children without opening tabs, excluding closed threads', async () => {
    state.value.planSessions = [session('a'), { ...session('child'), parentSessionId: 'a', status: 'question', unread: true }, { ...session('closed', true), unread: true }]
    state.value.loaded = true
    const threads = await setup()
    expect(stored.value).toEqual(['a'])
    expect(waitingThreads(state.value.planSessions)).toHaveLength(1)
    expect(threads.sessions.value.map(s => s.id)).toEqual(['a', 'child'])
    route.params.sessionId = 'child'
    await nextTick()
    expect(stored.value).toContain('child')
    expect(threads.sessions.value).toHaveLength(2)
  })

  it('keeps persisted order and prunes missing and closed sessions only after loading', async () => {
    const threads = await setup()
    expect(stored.value).toContain('missing')
    state.value.loaded = true
    await nextTick()
    expect(stored.value).toEqual(['a', 'b'])
    expect(threads.sessions.value.map(s => s.id)).toEqual(['a', 'b'])
  })

  it('shares the list, closes only the nav entry, and reopens on navigation', async () => {
    state.value.loaded = true
    route.params.sessionId = 'a'
    const first = await setup()
    const second = await setup()
    first.remove('a')
    expect(second.sessions.value.map(s => s.id)).not.toContain('a')
    expect(route.params.sessionId).toBe('a')
    expect(state.value.planSessions.some(s => s.id === 'a')).toBe(true)
    route.params.sessionId = 'b'
    await nextTick()
    route.params.sessionId = 'a'
    await nextTick()
    expect(first.sessions.value.map(s => s.id)).toEqual(['b', 'a'])
  })

  it('removes a closing session live, stays on its page, and reopens when a message reactivates it', async () => {
    state.value.loaded = true
    route.params.sessionId = 'a'
    const threads = await setup()
    state.value.planSessions = [session('a', true), session('b')]
    expect(threads.sessions.value.map(s => s.id)).not.toContain('a')
    expect(route.params.sessionId).toBe('a')
    state.value.planSessions = [session('a'), session('b')]
    expect(threads.sessions.value.map(s => s.id)).toContain('a')
  })

  it.each(['a', 'b', undefined])('keeps a closed tab out after remount on %s', async (sessionId) => {
    route.params.sessionId = 'a'
    await setup()
    state.value.loaded = true
    await nextTick()
    state.value.planSessions = [session('a', true), session('b')]
    wrappers.pop()!.unmount()
    route.params = sessionId ? { sessionId } : {}
    await setup()
    expect(stored.value).toEqual(['b'])
  })

  it('drops a closed thread even if its original start is still cached', async () => {
    client.setQueryData(reinsKeys.starts(), { closed: { session: session('closed'), state: 'accepted' } })
    route.params.sessionId = 'closed'
    state.value.loaded = true
    await setup()
    expect(stored.value).toEqual(['a', 'b'])
  })

  it('does not persist a closed link while loading or on read acknowledgements', async () => {
    stored.value = []
    route.params.sessionId = 'closed'
    await setup()
    expect(stored.value).toEqual([])
    state.value.loaded = true
    await nextTick()
    state.value.planSessions = state.value.planSessions.map(s => ({ ...s, unread: false }))
    expect(stored.value).toEqual([])
  })
})
