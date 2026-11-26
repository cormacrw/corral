import { loadConfig } from './config.ts'
import { startLibrary } from './service.ts'

// Node's default is to exit. One rejection that gets through must not stop
// the librarian mid-turn.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection', reason)
})

const config = loadConfig()
const running = await startLibrary(config)
console.log([
  'Library ready',
  `  API      ${running.url}/api/library`,
  `  Stable   ${config.stableUrl}`,
  `  Sync     ${config.syncMinutes ? `every ${config.syncMinutes} min` : 'on request'}`
].join('\n'))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void running.stop().finally(() => process.exit(0))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
