import { loadConfig, serveFactory } from '@corral/factory-svc'
import { demoEmbeds } from './embeds.ts'

// `pnpm dev:demo`: every service in one process on the seeded demo data, with
// a saved fake GitHub and a demo runner (CORRAL_DEMO=1, .corral/wiki/demo-data.md)
await serveFactory(loadConfig(), demoEmbeds)
