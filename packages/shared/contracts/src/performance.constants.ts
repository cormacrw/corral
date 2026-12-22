// Free of zod: the web app imports it through /client.

// Explicit patterns keep identifiers and query strings out of diagnostics.
// One per page in apps/web-ui/app/pages (a web test checks it covers them all).
export const PAGE_PATTERNS = [
  '/', '/home', '/projects', '/setup', '/chat', '/chat/[sessionId]', '/library', '/library/doc/[...path]', '/library/projects/[project]', '/library/projects/[project]/[...path]', '/library/sources', '/library/dashboard',
  '/design', '/design/projects/[project]', '/design/projects/[project]/components/[component]', '/design/sessions/[id]',
  '/projects/[slug]', '/projects/[slug]/board', '/projects/[slug]/backlog',
  '/projects/[slug]/settings', '/projects/[slug]/pull-requests',
  '/tasks/[ref]', '/deliveries/[id]', '/designs/[versionId]',
  '/inbox', '/inbox/[itemId]',
  '/settings', '/settings/[section]', '/settings/profile',
  '/settings/performance', '/settings/mcp', '/settings/appearance',
  '/stable/dashboard', '/stable/agents', '/stable/agents/[name]/[[runId]]',
  '/stable', '/stable/machines/[id]'
] as const

export const PERF_WINDOWS = ['1h', '24h', '7d'] as const
export type PerfWindow = (typeof PERF_WINDOWS)[number]
