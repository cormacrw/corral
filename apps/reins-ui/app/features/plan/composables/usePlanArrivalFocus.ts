import { nextTick, onMounted, ref, watch, type Ref } from 'vue'

interface ArrivalFocusOptions {
  // What was arrived at: a thread's id, or one constant for a page
  id: () => string
  // Whether enough has loaded to tell what `overlay` will answer
  ready?: () => boolean
  // A flyout is open or about to open beside the composer, so focus is left alone
  overlay?: () => boolean
}

// Puts the cursor in Chat's composer on arrival (Library: architecture/reins/chat-ui):
// once per id, on desktop only, since on a phone it would open the keyboard
// over the thread. It never focuses later (a turn ending, a flyout closing),
// which would take focus from wherever the human has moved it since.
export function usePlanArrivalFocus(composer: Ref<{ focus: (options?: FocusOptions) => void } | null>, options: ArrivalFocusOptions) {
  const device = useDevice()
  const mounted = ref(false)
  onMounted(() => {
    mounted.value = true
  })
  // What had focus when we arrived: the link that was clicked, usually
  let before: Element | null = null
  watch(options.id, () => {
    before = document.activeElement
  }, { immediate: true, flush: 'sync' })

  let arrived: string | null = null
  watch(() => [options.id(), mounted.value && (options.ready?.() ?? true)] as const, async ([id, ready]) => {
    if (!ready || arrived === id) return
    arrived = id
    // A thread's composer is remounted for the new id in this render
    await nextTick()
    if (options.id() !== id || device.isMobile.value || options.overlay?.()) return
    const active = document.activeElement
    if (active && active !== document.body && active !== before) return
    // The thread restores its own scroll position (usePlanThreadScroll)
    composer.value?.focus({ preventScroll: true })
  }, { immediate: true })
}
