// Who did something. Recorded on every transition and audit entry (D1), so
// nothing here assumes there is only one user.
export type Actor =
  | { kind: 'human', userId: string, viaPm?: { sessionId: string, runId: string } }
  // A PM turn also carries its Plan session
  | { kind: 'agent', role: AgentRole, runId: string, sessionId?: string }
  | { kind: 'system', component: SystemComponent }
  // An agent outside Corral, through an MCP token (D37). It only reads
  // Factory, so it never changes a task (D10 names no such actor).
  | { kind: 'external', tokenId: string, tokenName: string }

export const WORKER_ROLES = ['developer', 'designer', 'reviewer'] as const
export const FACTORY_ROLES = ['pm', ...WORKER_ROLES] as const
export const AGENT_ROLES = [...FACTORY_ROLES, 'librarian'] as const
export type AgentRole = typeof AGENT_ROLES[number]

// A role's name, as the app shows it and agents' prompts use it
export const ROLE_LABELS: Record<AgentRole, string> = { pm: 'PM', developer: 'Developer', designer: 'Designer', reviewer: 'Reviewer', librarian: 'Librarian' }

// Both live in apps/factory-svc; they're told apart so the audit log shows which loop acted
type SystemComponent = 'scheduler' | 'server'

// The server acting on its own, e.g. after a merge or an integration
export const SERVER_ACTOR: Actor = { kind: 'system', component: 'server' }

// The PM acting, or the human confirming through the PM (D30)
export function isViaPm(actor: Actor): boolean {
  return (actor.kind === 'agent' && actor.role === 'pm') || (actor.kind === 'human' && actor.viaPm !== undefined)
}

// Paused by the human, or waiting out a usage limit (D3)
export function isAgentPaused(agent: { paused: boolean, pausedUntil: Date | string | null }, now: Date): boolean {
  return agent.paused || (agent.pausedUntil !== null && new Date(agent.pausedUntil) > now)
}

// Who wrote something, in the words an agent's prompt uses
export function actorLabel(actor: Actor): string {
  switch (actor.kind) {
    case 'human': return 'Human'
    case 'agent': return ROLE_LABELS[actor.role]
    case 'system': return 'Corral'
    case 'external': return actor.tokenName
  }
}

// The actors D10 names in its transition table
export type ActorType = 'human' | 'pm' | 'scheduler' | 'server'

export function actorType(actor: Actor): ActorType | null {
  switch (actor.kind) {
    case 'human': return 'human'
    case 'system': return actor.component
    // Developer and reviewer agents never change status themselves; the
    // server interprets their outcomes (flows.md)
    case 'agent': return actor.role === 'pm' ? 'pm' : null
    case 'external': return null
  }
}
