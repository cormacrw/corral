import { loadConfig } from './config.ts'
import { startStable } from './service.ts'

// Node's default is to exit. One rejection that gets through must not drop
// every runner and app connected here.
process.on('unhandledRejection', (reason) => {
  console.error('Unhandled rejection', reason)
})

const config = loadConfig()
const stable = await startStable(config)
const [internal, external] = stable.urls
console.log([
  'Stable ready',
  `  Runners and apps  ${internal!.replace(/^http/, 'ws')}`,
  ...(external ? [`  Remote runners    ${external.replace(/^http/, 'ws')}/runner`] : []),
  `  Machines          ${config.databaseUrl ? 'the Corral database (stable schema)' : 'in memory: set CORRAL_DATABASE_URL to keep them'}`
].join('\n'))

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    void stable.stop().finally(() => process.exit(0))
    setTimeout(() => process.exit(0), 5000).unref()
  })
}
