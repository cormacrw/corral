// Places that moved, so links and bookmarks still land: agents under Stable
// (D34) and Plan, which is Reins (D36)
export default defineNuxtRouteMiddleware((to) => {
  if (to.path === '/agents' || to.path.startsWith('/agents/')) return navigateTo(`/stable${to.fullPath}`, { replace: true })
  if (to.path === '/plan' || to.path.startsWith('/plan/')) return navigateTo(`/reins${to.fullPath.slice('/plan'.length)}`, { replace: true })
})
