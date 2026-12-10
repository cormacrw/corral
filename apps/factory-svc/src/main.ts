import { loadConfig } from './config.ts'
import { serveFactory } from './serve.ts'

// Factory on its own: Reins, Library and the MCP gateway are services of
// their own (pnpm dev, Compose). apps/demo-svc runs them all in one process.
await serveFactory(loadConfig())
