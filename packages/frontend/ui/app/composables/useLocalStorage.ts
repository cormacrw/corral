import type { MaybeRefOrGetter, Ref } from 'vue'
import { useLocalStorage as useVueUseLocalStorage } from '@vueuse/core'

// A ref kept in localStorage, for per-user UI preferences only (sidebar
// state, flyout width, drafts). Wraps VueUse so callers share reactive keys,
// cross-tab sync, and safe private-window error handling with uniform JSON storage.
export function useLocalStorage<T>(key: MaybeRefOrGetter<string>, fallback: T): Ref<T> {
  return useVueUseLocalStorage<T>(key, fallback, {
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
