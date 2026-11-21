// The platform's modules (Factory, Stable, ...). Each module layer registers
// itself in its own app.config.ts under `modules`; Nuxt concatenates the
// arrays across layers, so the shell lists whatever it extends.
export interface AppModule {
  id: string
  label: string
  // An i-hugeicons-* name, written out in full so the icon bundle finds it
  icon: string
  // Where the rail sends you the first time
  to: string
  // The path prefix the module owns. The longest match wins, so the default
  // module claims '/' and the rest claim their own prefix.
  match: string
  order: number
}

declare module 'nuxt/schema' {
  interface AppConfigInput {
    modules?: AppModule[]
  }
}

const owns = (match: string, path: string) => match === '/' || path === match || path.startsWith(`${match.replace(/\/$/, '')}/`)

export function sortModules(modules: readonly AppModule[]): AppModule[] {
  return [...modules].sort((a, b) => a.order - b.order || a.label.localeCompare(b.label))
}

// The module a path belongs to
export function moduleFor(path: string, modules: readonly AppModule[]): AppModule | undefined {
  return modules.filter(m => owns(m.match, path)).sort((a, b) => b.match.length - a.match.length)[0]
}
