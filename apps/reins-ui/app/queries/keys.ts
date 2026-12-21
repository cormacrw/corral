// Reins' data, under its own keys so it never meets Factory's. Invalidating a
// key covers everything under it; never write one by hand (Library: frontend/query-layer).
export const reinsKeys = {
  all: () => ['reins'] as const,
  sessions: () => [...reinsKeys.all(), 'sessions'] as const,
  session: (id: string) => [...reinsKeys.sessions(), id] as const,
  // Threads started here that the server may not have yet: client state, never fetched
  starts: () => [...reinsKeys.all(), 'starts'] as const
}
