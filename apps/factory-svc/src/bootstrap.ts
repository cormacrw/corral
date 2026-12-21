import { FACTORY_ROLES, DEFAULT_AGENT_RUNTIME, type Actor } from '@corral/core'
import { schema, type Database } from '@corral/db'
import { asc, sql } from 'drizzle-orm'

const OWNER_LOCK = 741852963

// Who a web request acts as. Corral has no login of its own in this phase:
// Cloudflare Access sits in front (D12) and there is one user. Requests are
// attributed to that user, created on first start; onboarding names them.
// Mapping the Access identity to a user replaces this when there are more (D1).
export async function ensureOwner(db: Database): Promise<Actor> {
  const user = await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(${OWNER_LOCK})`)
    const [existing] = await tx.select().from(schema.users).orderBy(asc(schema.users.createdAt)).limit(1)
    return existing ?? (await tx.insert(schema.users).values({ name: 'Owner' }).returning())[0]!
  })
  return { kind: 'human', userId: user.id }
}

// Library seeds its own agent so the initial runtime comes from the
// process that owns the setting. Factory seeds the original roster (D13, D23).
const DEFAULT_NAMES: Record<typeof FACTORY_ROLES[number], string> = { pm: 'Juno', developer: 'Atlas', designer: 'Iris', reviewer: 'Vera' }

export async function ensureAgents(db: Database): Promise<void> {
  await db.transaction(async (tx) => {
    // Fill defaults once on install or upgrade from a legacy roster. After
    // that a role may be deliberately vacant. Claim the marker in the same
    // transaction so concurrent starts seed once and a failed seed retries.
    const [first] = await tx.insert(schema.settings).values({ key: 'defaultAgentsSeeded', value: true })
      .onConflictDoNothing().returning({ key: schema.settings.key })
    if (!first) return

    const existing = await tx.select({ role: schema.agents.role, name: schema.agents.name }).from(schema.agents)
    const missing = FACTORY_ROLES.filter(role => !existing.some(a => a.role === role))
    const names = new Set(existing.map(a => a.name))
    if (missing.length > 0) {
      await tx.insert(schema.agents).values(missing.map((role) => {
        const preferred = DEFAULT_NAMES[role]
        let name = preferred
        for (let suffix = 2; names.has(name); suffix++) name = `${preferred} ${suffix}`
        names.add(name)
        return { name, role, runtime: DEFAULT_AGENT_RUNTIME }
      })).onConflictDoNothing()
    }
  })
}
