// A count on a module's rail button, such as the Inbox's items needing you.
// The module that owns the number keeps it current; the rail only shows it.
export function useModuleBadges() {
  return useState<Record<string, number>>('module-badges', () => ({}))
}
