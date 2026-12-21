// Design, each project's component catalog (D41). main.ts runs it on its
// own; apps/demo-svc and Factory's tests embed it (embedDesign).
export { Design, DesignError, type DesignOptions } from './design.ts'
export { designRoutes } from './routes.ts'
export { embedDesign, type EmbeddedDesign, type DesignEmbedContext } from './embed.ts'
export { parseDeclaration } from './declaration.ts'
export type { GitHubReader } from './github.ts'
export { loadConfig, type DesignConfig } from './config.ts'
export { stableApps } from './stable-apps.ts'
