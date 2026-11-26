import { createHash } from 'node:crypto'
import { z } from 'zod'
import { agentAppMessageSchema, agentRunnerMessageSchema } from '@corral/stable-protocol/agent'

// The agent capability's toolContract: an app and a runner whose agent
// protocol differs get no work from each other until the runner updates
// (COR-435). Node only, so web never loads it.
export const AGENT_CONTRACT = createHash('sha256')
  .update(JSON.stringify([agentAppMessageSchema, agentRunnerMessageSchema].map(schema => z.toJSONSchema(schema, { unrepresentable: 'any' }))))
  .digest('hex')
  .slice(0, 16)
