import type { ComputedRef, Ref } from 'vue'
import type { DeviceMode, DeviceOverride } from '#layers/ui/app/utils/device'
import { NARROW_TOUCH_QUERY, parseOverride, resolveDevice, STANDALONE_QUERY } from '#layers/ui/app/utils/device'

// Which layout this device gets (D17, design/mobile.md). The root picks
// layouts/mobile.vue from it, and pages use it to choose mobile components.
// Re-evaluated when the viewport or display mode changes.
const OVERRIDE_KEY = 'corral.device.layout'

interface DeviceStore {
  mode: ComputedRef<DeviceMode>
  isMobile: ComputedRef<boolean>
  override: Readonly<Ref<DeviceOverride>>
  setOverride: (next: DeviceOverride) => void
}

// One store per app. Keyed on the app, not the useState ref: useState hands
// back a fresh ref on every call, so a ref key would never hit
const stores = new WeakMap<object, DeviceStore>()

function readOverride(): DeviceOverride {
  try {
    return parseOverride(localStorage.getItem(OVERRIDE_KEY))
  } catch {
    // Storage can be unavailable in private windows
    return 'auto'
  }
}

export function useDevice(): DeviceStore {
  const app = useNuxtApp()
  const cached = stores.get(app)
  if (cached) return cached

  const override = useState<DeviceOverride>('device.override', () => import.meta.client ? readOverride() : 'auto')
  const media = useState('device.media', () => ({ narrowTouch: false, standalone: false }))

  if (import.meta.client) {
    const narrowTouch = window.matchMedia(NARROW_TOUCH_QUERY)
    const standalone = window.matchMedia(STANDALONE_QUERY)
    const update = () => {
      media.value = {
        narrowTouch: narrowTouch.matches,
        standalone: standalone.matches || (navigator as { standalone?: boolean }).standalone === true
      }
    }
    update()
    narrowTouch.addEventListener('change', update)
    standalone.addEventListener('change', update)
  }

  const scope = effectScope(true)
  const store = scope.run((): DeviceStore => {
    const mode = computed<DeviceMode>(() => resolveDevice(override.value, media.value))
    const isMobile = computed(() => mode.value === 'mobile')
    const readonlyOverride = readonly(override)

    function setOverride(next: DeviceOverride): void {
      override.value = next
      try {
        if (next === 'auto') localStorage.removeItem(OVERRIDE_KEY)
        else localStorage.setItem(OVERRIDE_KEY, next)
      } catch {
        // The choice applies now but won't survive a reload
      }
    }

    return { mode, isMobile, override: readonlyOverride, setOverride }
  })!

  stores.set(app, store)
  return store
}
