import { endpoints, PM_TOOL_NAMES, RUNNER_PATH, type EndpointKey, type EndpointSpec } from '@corral/contracts'

// Keys use Hono's registered method and full path, including parameter names.
// Multiple handlers (validation, body limits) for one key count as one route.
const apiRoutes = Object.entries(endpoints as Record<EndpointKey, EndpointSpec>).map(([key, spec]) => {
  const [method, path] = key.split(' ')
  return [`${method} /api${path}`, spec] as const
})

export const pmRouteTools: Record<string, readonly string[]> = Object.fromEntries(apiRoutes.flatMap(([route, spec]) => spec.pm ? [[route, spec.pm]] : []))

// Exclusions are exact keys, never prefixes that could hide a future route.
// Unsupported human operations are explicit rather than attributed to a
// nearby tool that cannot actually perform them.
export const pmRouteExclusions: Record<string, string> = {
  [`GET ${RUNNER_PATH}/version`]: 'Runner updater compatibility probe before reconnecting; protocol and build information is available to PM through get_status.',
  [`GET ${RUNNER_PATH}`]: 'Internal authenticated runner WebSocket transport; PM tools travel over it, rather than opening it themselves.',
  // Stable's own API (D34), served here only while Stable is embedded
  'GET /api/stable/status': 'Stable module of the web app; PM reads the same runners through get_status.',
  'POST /api/stable/machines/:id/pause': 'Stable provides stable_pause_machine with human confirmation.',
  'POST /api/stable/machines/:id/resume': 'Stable provides stable_resume_machine with human confirmation.',
  'POST /api/stable/runners/:runnerId/update': 'Operator-only runner drain/update request on Stable; PM can inspect update state with get_status but cannot trigger runner replacement.',
  'DELETE /api/stable/runners/:runnerId': 'Operator-only: forgetting a machine revokes its credential.',
  'POST /api/stable/join-tokens': 'Operator-only: a join token lets a new machine onto the network, so only a human issues one.',
  // Factory's PM tools as app tools (D36): the PM tools themselves, served to other apps' agents
  'ALL /api/agent-tools/*': 'App-token check in front of Factory\'s agent tools for other apps (D36); not an endpoint.',
  'GET /api/agent-tools': 'Lists Factory\'s PM tools for other apps\' agents (D36); the PM already has them.',
  'POST /api/agent-tools/call': 'Calls one of Factory\'s PM tools for another app\'s agent (D36): the same tools, through the same runner, not a separate operation.',
  // Reins and Factory asking each other about conversations (D36), with the app token
  'ALL /api/reins-link/*': 'App-token check in front of what Reins asks Factory about its conversations (D36); not an endpoint.',
  'GET /api/reins-link/conversations/:id/plans': 'Reins reads a conversation\'s proposed plans for its own read_thread and detail; not an operation of its own.',
  'POST /api/reins-link/conversations/:id/closable': 'Reins checks close_thread may discard nothing; part of close_thread, not an operation of its own.',
  'POST /api/reins-link/conversations/:id/closing': 'Reins discards a closing conversation\'s Drafts; part of close_thread and the human\'s Close thread.',
  'POST /api/reins-link/conversations/:id/question': 'Reins records a recovery question\'s retry options; part of ask_question.',
  'POST /api/reins-link/conversations/:id/answer': 'Reins passes on a human\'s answer; only the human\'s message may release a stop.',
  'POST /api/reins-link/plans/:id/approve': 'Reins forwards the human\'s approval from its own route; Juno approves with approve_plan.',
  'POST /api/reins-link/plans/:id/discard': 'Reins forwards the human\'s discard; close_thread deliberately refuses threads with proposals.',
  // Design asks Factory for designer load (D36), with the app token
  'ALL /api/design-link/*': 'App-token check in front of what Design asks Factory (D36); not an endpoint.',
  'GET /api/design-link/designers': 'Design reads designer concurrency and load to place session turns; an app-to-app link, not a PM operation.',
  'POST /api/design-link/versions': 'Design tells Factory it sent a session version, so pinned tasks can go stale (D41); an app-to-app link, not a PM operation.',
  'ALL /api/reins/app/*': 'App-token check in front of what Factory asks Reins (D36); not an endpoint.',
  'POST /api/reins/app/ready': 'Factory asks whether a turn could start before approving a design; not an agent operation.',
  'POST /api/reins/app/conversations': 'Factory starts recovery triage and design-build conversations; the agent starts threads with start_thread.',
  'POST /api/reins/app/conversations/:id/plan-approved': 'Factory closes a conversation whose plan was approved; part of approve_plan.',
  'POST /api/reins/app/conversations/:id/plan-changed': 'Factory says a conversation\'s plan was discarded, so Reins republishes it; part of the human\'s discard.',
  'POST /api/reins/app/triage': 'Factory reads where recovery triage stands for its Inbox; the agent reads the Inbox with its own tool.',
  // Library, embedded (D38): Juno reads it through Library's own tools
  // (library_search, library_read, library_list), which every app's agent gets
  'GET /api/library/status': 'The Library module\'s sources and librarian turns; operating the Library is the human\'s, and the librarian\'s.',
  'GET /api/library/projects': 'The Library module\'s projects; agents use library_list.',
  'GET /api/library/pages': 'The Library module\'s page list; agents use library_list.',
  'GET /api/library/pages/*': 'The Library module\'s page view; agents use library_read.',
  'GET /api/library/search': 'The Library module\'s search box; agents use library_search, which is logged for the librarian.',
  'POST /api/library/sources': 'Adding a source is the human\'s decision about what the Library reads.',
  'DELETE /api/library/sources/:id': 'Removing a source is the human\'s decision.',
  'POST /api/library/sync': 'The human\'s Sync now; Library also syncs on its own timer.',
  'GET /api/library/items': 'The Library module\'s staging view; the librarian reads staging with library_staged.',
  'GET /api/library/turns/:id/transcript': 'A librarian turn\'s transcript for the Library module.',
  'POST /api/library/turns/stop': 'The human\'s Stop on a librarian turn.',
  'GET /api/library/dashboard': 'The Library module\'s dashboard; the librarian reads how it\'s used with library_insights.',
  'ALL /mcp': 'The MCP gateway for agents outside Corral (D37): it serves the same tools Juno has, to a token; not an operation of its own.',
  'ALL /api/*': 'Raw-path design-file middleware: serves sandboxed prototype bytes and rejects traversal before URL normalization; otherwise calls next. Not a general API endpoint.',
  ...Object.fromEntries(apiRoutes.flatMap(([route, spec]) => spec.noPm !== undefined ? [[route, spec.noPm]] : []))
}

interface RegisteredRoute { method: string, path: string }

export function checkPmRouteCoverage(
  routes: readonly RegisteredRoute[],
  mapping: Readonly<Record<string, readonly string[]>> = pmRouteTools,
  exclusions: Readonly<Record<string, string>> = pmRouteExclusions,
  tools: readonly string[] = PM_TOOL_NAMES
): void {
  const registered = new Set(routes.map(route => `${route.method} ${route.path}`))
  const knownTools = new Set(tools)
  const errors: string[] = []
  const location = 'packages/shared/contracts/src/endpoints.ts'
  for (const route of registered) {
    if (!Object.hasOwn(mapping, route) && !Object.hasOwn(exclusions, route)) {
      errors.push(`${route}: add a PM tool mapping or an exclusion with a written reason in ${location}.`)
    }
  }
  for (const [route, names] of Object.entries(mapping)) {
    if (!registered.has(route)) errors.push(`${route}: mapped route is not registered; update or remove its entry in ${location}.`)
    if (!names.length) errors.push(`${route}: map at least one existing PM tool, or move it to the reasoned exclusions in ${location}.`)
    if (Object.hasOwn(exclusions, route)) errors.push(`${route}: choose either a PM tool mapping or a reasoned exclusion in ${location}, not both.`)
    for (const name of names) {
      if (!knownTools.has(name)) errors.push(`${route}: PM tool "${name}" does not exist; use a name from PM_TOOL_NAMES in packages/shared/contracts/src/tool-definitions.ts or implement and register the tool there.`)
    }
  }
  for (const [route, reason] of Object.entries(exclusions)) {
    if (!registered.has(route)) errors.push(`${route}: excluded route is not registered; update or remove its entry in ${location}.`)
    if (!reason.trim()) errors.push(`${route}: write a non-empty exclusion reason in ${location}.`)
  }
  if (errors.length) throw new Error(`PM route coverage failed:\n${errors.join('\n')}`)
}
