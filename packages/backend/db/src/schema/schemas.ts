import { pgSchema } from 'drizzle-orm/pg-core'

// One Corral database, a Postgres schema per app (D35). Apps on Stable keep
// their own tables in their own schema; foreign keys may cross schemas, since
// it's one database. Connections put every schema on the search path, so raw
// SQL and the triggers from older migrations still find tables unqualified.
// Tables come from here only, never pgTable, so none lands in `public`.
export const corral = pgSchema('corral')
export const factory = pgSchema('factory')
// Reins, the agent app (D36); its tables were Factory's Plan
export const reins = pgSchema('reins')
export const stable = pgSchema('stable')
// Library, the living documentation store (D38)
export const library = pgSchema('library')
export const design = pgSchema('design')

export const SCHEMAS = ['factory', 'reins', 'stable', 'library', 'design', 'corral'] as const
// Each schema, then public for the extensions and functions older migrations made
export const SEARCH_PATH = [...SCHEMAS, 'public'].join(', ')
