import { createHash } from 'node:crypto'
import { z } from 'zod'
import { designAppMessageSchema, designRunnerMessageSchema } from './design-runner.ts'

// Node-only entry for Design's server and runner capability (D34, D41).
export const DESIGN_CONTRACT = createHash('sha256')
  .update(JSON.stringify([designAppMessageSchema, designRunnerMessageSchema].map(schema => z.toJSONSchema(schema, { unrepresentable: 'any' }))))
  .digest('hex')
  .slice(0, 16)
