import type { PlanSession } from '@corral/contracts'
import { expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive, ref, watch } from 'vue'

const sessions = ref<PlanSession[]>([])
const badges = ref({ inbox: 2, reins: 0 })
vi.stubGlobal('watch', watch)
vi.stubGlobal('useModuleBadges', () => badges)
vi.stubGlobal('defineNuxtPlugin', (plugin: unknown) => plugin)
vi.mock('./shell', () => ({ useReinsShell: () => reactive({ sessions }) }))
vi.mock('./stream', () => ({ connectReinsStream: vi.fn() }))
vi.mock('./events', () => ({ connectReins: vi.fn() }))

const { default: plugin } = await import('../plugins/reins.client') as unknown as { default: { setup: (app: unknown) => void } }
const session = (id: string, fields: Partial<PlanSession> = {}) => ({ id, status: 'none', unread: true, closed: false, ...fields }) as PlanSession

it('counts waiting conversations without tabs and preserves the Inbox badge', async () => {
  const scope = effectScope()
  try {
    scope.run(() => plugin.setup({ hooks: { hookOnce: vi.fn() } }))
    sessions.value = [
      session('child', { parentSessionId: 'parent', status: 'question' }),
      session('plan', { status: 'needs_approval', unread: false }),
      session('error', { status: 'failed' }),
      session('reply'), session('closed', { closed: true }), session('quiet', { unread: false })
    ]
    await nextTick()
    expect(badges.value).toEqual({ inbox: 2, reins: 4 })
    sessions.value = sessions.value.map(s => ({ ...s, unread: false }))
    await nextTick()
    expect(badges.value).toEqual({ inbox: 2, reins: 3 })
  } finally {
    scope.stop()
  }
})
