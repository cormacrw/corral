import { z } from 'zod'
import { CLI_IDS } from './runtimes.ts'

const metric = z.number().nonnegative().optional().catch(undefined)
const hostSchema = z.object({
  platform: z.string().optional().catch(undefined),
  arch: z.string().optional().catch(undefined),
  cpuModel: z.string().optional().catch(undefined),
  cpuCount: metric,
  totalMemory: metric,
  startedAt: z.string().optional().catch(undefined),
  dataDir: z.string().optional().catch(undefined),
  load: z.array(z.number()).optional().catch(undefined),
  freeMemory: metric,
  diskFree: metric,
  diskTotal: metric
}).optional().catch(undefined)
export type RunnerHost = NonNullable<z.infer<typeof hostSchema>>
export const telemetry = {
  host: hostSchema,
  clis: z.array(z.object({ id: z.enum(CLI_IDS), version: z.string().nullable(), signedIn: z.boolean() })).optional().catch(undefined)
}
