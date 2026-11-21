import { loadConfig } from './config.ts'
import { startMcp } from './service.ts'

// Node's default is to exit. One rejection that gets through must not drop
// every session.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection', reason)
})

const config = loadConfig()
const running = await startMcp(config)
console.log([
  'Corral MCP gateway ready',
  `  MCP      ${running.url}/mcp`,
  `  Stable   ${config.stableUrl}`
].join('\n'))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void running.stop().finally(() => process.exit(0))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
