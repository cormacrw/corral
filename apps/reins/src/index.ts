import { loadConfig } from './config.ts'
import { startReins } from './service.ts'

// Node's default is to exit. One rejection that gets through must not drop
// every turn in flight.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection', reason)
})

const config = loadConfig()
const running = await startReins(config)
console.log([
  'Reins ready',
  `  API      ${running.url}/api/reins`,
  `  Stable   ${config.stableUrl}`,
  `  Factory  ${config.factoryUrl}`
].join('\n'))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void running.stop().finally(() => process.exit(0))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
