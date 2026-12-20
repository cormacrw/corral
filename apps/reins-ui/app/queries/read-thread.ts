import type { QueryClient } from '@tanstack/vue-query'
import type { PlanSession, PlanSessionDetail } from '@corral/contracts'
import { invalidateKeys, writeQuery } from '#layers/ui/app/lib/query'
import { reinsApi } from './api'
import { reinsKeys } from './keys'

// Clear both unread flags immediately. A failed receipt restores server state.
export const readThread = {
  mutationFn: (id: string) => reinsApi.read(id),
  onMutate: (id: string, { client }: { client: QueryClient }) => {
    writeQuery<PlanSessionDetail>(client, reinsKeys.session(id), session => session && { ...session, unread: false })
    writeQuery<PlanSession[]>(client, reinsKeys.sessions(), sessions => sessions?.map(session => session.id === id ? { ...session, unread: false } : session))
  },
  onError: (_error: Error, id: string, _context: unknown, { client }: { client: QueryClient }) => invalidateKeys(client, [reinsKeys.session(id), reinsKeys.sessions()])
}
