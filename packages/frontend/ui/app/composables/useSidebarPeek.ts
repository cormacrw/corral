// A collapsed module sidebar shows only the module rail; hovering the rail
// slides the sidebar out over the page, and it goes again once the pointer
// has left both (.corral/wiki/frontend-structure.md). Shared between the
// shell's rail and each module's sidebar.
const LEAVE_DELAY_MS = 200
let timer: ReturnType<typeof setTimeout> | null = null

export function useSidebarPeek() {
  const peeking = useState('module-sidebar-peek', () => false)
  const hold = () => {
    if (timer) clearTimeout(timer)
    timer = null
  }
  return {
    peeking: readonly(peeking),
    peek() {
      hold()
      peeking.value = true
    },
    hold,
    release() {
      hold()
      timer = setTimeout(() => {
        peeking.value = false
        timer = null
      }, LEAVE_DELAY_MS)
    },
    close() {
      hold()
      peeking.value = false
    }
  }
}
