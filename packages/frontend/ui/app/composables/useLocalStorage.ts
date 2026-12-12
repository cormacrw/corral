import type { MaybeRefOrGetter, Ref } from 'vue'
import { useStorage } from '@vueuse/core'

// A ref kept in localStorage, for per-user UI preferences only (sidebar
// state, flyout width, drafts). Wraps VueUse so callers share reactive keys,
// cross-tab sync, and safe private-window error handling with uniform JSON storage.
export function useLocalStorage<T>(key: MaybeRefOrGetter<string>, fallback: T): Ref<T> {
  // No storage argument: useStorage then resolves localStorage inside its own
  // try/catch, so a blocked-storage SecurityError keeps the fallback instead
  // of throwing during setup
  return useStorage<T>(key, fallback, undefined, {
    onError: () => {},
    serializer: {
      read: (raw: string) => {
        try {
          return JSON.parse(raw) as T
        } catch {
          return fallback
        }
      },
      write: (value: T) => JSON.stringify(value)
    }
  })
}
