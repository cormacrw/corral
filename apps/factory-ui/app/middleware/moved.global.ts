import { SECTIONS } from '#layers/factory/app/utils/routes'

// Places that moved, so links and bookmarks still land: agents under Stable
// (D34), and Plan and then Reins, which are now Chat (D36). Comments and Inbox
// items written before the move still link to /reins.
export default defineNuxtRouteMiddleware((to) => {
  const path = to.path.replace(/\/$/, '')
  if (path === '/settings/agents' || path === '/agents') {
    return navigateTo({ path: path === '/agents' ? SECTIONS.dashboard.to : SECTIONS.agents.to, query: to.query, hash: to.hash }, { replace: true })
  }
  if (to.path.startsWith('/agents/')) return navigateTo(`/stable${to.fullPath}`, { replace: true })
  for (const old of ['/plan', '/reins']) {
    if (to.path === old || to.path.startsWith(`${old}/`)) return navigateTo(`/chat${to.fullPath.slice(old.length)}`, { replace: true })
  }
})
