import { runService } from '@corral/stable/service-runtime'
import { loadConfig } from './config.ts'
import { startReins } from './service.ts'

runService(async () => {
  const config = loadConfig()
  const running = await startReins(config)
  console.log([
    'Reins ready',
    `  API      ${running.url}/api/reins`,
    `  Stable   ${config.stableUrl}`,
    `  Factory  ${config.factoryUrl}`
  ].join('\n'))
  return running
})
