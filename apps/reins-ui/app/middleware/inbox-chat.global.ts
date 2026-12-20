import { useQueryClient } from '@tanstack/vue-query'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { planSessionsQuery } from '#layers/reins/app/queries/conversations'

// Bookmarks from when a conversation was also an Inbox item (D33).
// Share the shell's list request and let Factory handle unknown IDs.
export default defineNuxtRouteMiddleware(async (to) => {
  const id = to.params.itemId
  if (!to.path.startsWith('/inbox/') || typeof id !== 'string') return
  const sessions = await useQueryClient().ensureQueryData({ ...planSessionsQuery(), retry: false }).catch(() => [])
  if (sessions.some(s => s.id === id)) return navigateTo(planThreadPath(id), { replace: true })
})
