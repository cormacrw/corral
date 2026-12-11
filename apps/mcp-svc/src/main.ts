import { runService } from '@corral/stable/service-runtime'
import { loadConfig } from './config.ts'
import { startMcp } from './service.ts'

runService(async () => {
  const config = loadConfig()
  const running = await startMcp(config)
  console.log([
    'Corral MCP gateway ready',
    `  MCP      ${running.url}/mcp`,
    `  Stable   ${config.stableUrl}`
  ].join('\n'))
  return running
})
