import { eq } from 'drizzle-orm'
import type { Database } from './client.ts'
import { stableJoinTokens, stableMachines, stablePauses } from './schema/stable.ts'

// Stable's enrolled machines and join tokens in the `stable` schema (D35).
// The same shape as EnrollmentStorage in @corral/stable, which this package
// doesn't depend on. The tables are small: a save replaces them whole.
interface State {
  joinTokens: { hash: string, name: string | null, expiresAt: string }[]
  machines: { runnerId: string, name: string, credentialHash: string, enrolledAt: string, lastSeenAt: string }[]
}

export function stableEnrollmentStorage(db: Database) {
  return {
    async pausedIds(): Promise<string[]> {
      return (await db.select().from(stablePauses)).map(row => row.runnerId)
    },
    async setPaused(runnerId: string, paused: boolean): Promise<void> {
      if (paused) await db.insert(stablePauses).values({ runnerId }).onConflictDoNothing()
      else await db.delete(stablePauses).where(eq(stablePauses.runnerId, runnerId))
    },
    async load(): Promise<State> {
      const [tokens, machines] = await Promise.all([db.select().from(stableJoinTokens), db.select().from(stableMachines)])
      return {
        joinTokens: tokens.map(t => ({ hash: t.hash, name: t.name, expiresAt: t.expiresAt.toISOString() })),
        machines: machines.map(m => ({ runnerId: m.runnerId, name: m.name, credentialHash: m.credentialHash, enrolledAt: m.enrolledAt.toISOString(), lastSeenAt: m.lastSeenAt.toISOString() }))
      }
    },
    async save(state: State): Promise<void> {
      await db.transaction(async (tx) => {
        await tx.delete(stableJoinTokens)
        await tx.delete(stableMachines)
        if (state.joinTokens.length) await tx.insert(stableJoinTokens).values(state.joinTokens.map(t => ({ hash: t.hash, name: t.name, expiresAt: new Date(t.expiresAt) })))
        if (state.machines.length) await tx.insert(stableMachines).values(state.machines.map(m => ({ runnerId: m.runnerId, name: m.name, credentialHash: m.credentialHash, enrolledAt: new Date(m.enrolledAt), lastSeenAt: new Date(m.lastSeenAt) })))
      })
    }
  }
}
