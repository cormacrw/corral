// Factory as apps/demo-svc composes it: its server with the other services
// embedded, and the demo seeder that drives it
export { loadConfig, type ServerConfig } from './config.ts'
export type { Embeds } from './embeds.ts'
export { serveFactory } from './serve.ts'
export { Seeder } from './demo/harness.ts'
export { seedDemo } from './demo/scenarios.ts'
