import { runService } from '@corral/stable/service-runtime'
import { loadConfig } from './config.ts'
import { startDesign } from './service.ts'

runService(async () => {
  const config = loadConfig()
  const running = await startDesign(config)
  console.log([
    'Design ready',
    `  API      ${running.url}/api/design`,
    `  Stable   ${config.stableUrl}`,
    `  Bundles  ${config.dataDir}`,
    `  Builds   ${config.builds ? 'placed on runners taking design' : 'off (CORRAL_DESIGN_BUILDS=1 once runners have Design\'s capability)'}`,
    `  Refresh  ${config.refreshMinutes ? `every ${config.refreshMinutes} min` : 'on request'}`
  ].join('\n'))
  return running
})
