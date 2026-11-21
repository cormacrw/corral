// Agents moved under Stable (D34): links and bookmarks to /agents/… still land
export default defineNuxtRouteMiddleware((to) => {
  if (to.path === '/agents' || to.path.startsWith('/agents/')) return navigateTo(`/stable${to.fullPath}`, { replace: true })
})
