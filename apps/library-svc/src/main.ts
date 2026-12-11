import { runService } from '@corral/stable/service-runtime'
import { loadConfig } from './config.ts'
import { startLibrary } from './service.ts'

runService(async () => {
  const config = loadConfig()
  const running = await startLibrary(config)
  console.log([
    'Library ready',
    `  API      ${running.url}/api/library`,
    `  Stable   ${config.stableUrl}`,
    `  Sync     ${config.syncMinutes ? `every ${config.syncMinutes} min` : 'on request'}`
  ].join('\n'))
  return running
})
