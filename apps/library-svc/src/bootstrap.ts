import { schema, type Database } from '@corral/db'
import { eq } from 'drizzle-orm'

// Only Library sees CORRAL_LIBRARY_RUNTIME in a split deployment. Its marker
// is independent of Factory's defaultAgentsSeeded, already set on upgrades.
export async function ensureLibrarian(db: Database, runtime: string): Promise<void> {
  await db.transaction(async (tx) => {
    const [first] = await tx.insert(schema.settings).values({ key: 'librarianSeeded', value: true })
      .onConflictDoNothing().returning({ key: schema.settings.key })
    if (!first) return
    const [existing] = await tx.select().from(schema.agents).where(eq(schema.agents.role, 'librarian'))
    if (existing) return

    // Another agent may already have the preferred name.
    for (let suffix = 1; ; suffix++) {
      const name = suffix === 1 ? 'Sage' : `Sage ${suffix}`
      const [created] = await tx.insert(schema.agents).values({ name, role: 'librarian', runtime, concurrency: 1 })
        .onConflictDoNothing({ target: schema.agents.name }).returning({ id: schema.agents.id })
      if (created) return
    }
  })
}
