import { runService } from '@corral/stable/service-runtime'
import { loadConfig } from './config.ts'
import { startStable } from './service.ts'

runService(async () => {
  const config = loadConfig()
  const stable = await startStable(config)
  const [internal, external] = stable.urls
  console.log([
    'Stable ready',
    `  Runners and apps  ${internal!.replace(/^http/, 'ws')}`,
    ...(external ? [`  Remote runners    ${external.replace(/^http/, 'ws')}/runner`] : []),
    `  Machines          ${config.databaseUrl ? 'the Corral database (stable schema)' : 'in memory: set CORRAL_DATABASE_URL to keep them'}`
  ].join('\n'))
  return stable
})
