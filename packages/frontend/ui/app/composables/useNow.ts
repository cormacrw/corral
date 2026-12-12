import { getCurrentScope, onScopeDispose, readonly, shallowRef } from 'vue'
import type { ShallowRef } from 'vue'

// One shared clock per interval, ticking only while an active scope reads it.
// Read it in a small leaf (TimeAgo, ElapsedTime), not a page: every reader
// re-renders on each tick.
export const NOW_TICK_MS = 30_000

interface Clock {
  now: ShallowRef<number>
  view: Readonly<ShallowRef<number>>
  readers: number
  timer: ReturnType<typeof setInterval> | undefined
}

const clocks = new Map<number, Clock>()

function clockFor(intervalMs: number): Clock {
  let clock = clocks.get(intervalMs)
  if (!clock) {
    const now = shallowRef(Date.now())
    clock = { now, view: readonly(now), readers: 0, timer: undefined }
    clocks.set(intervalMs, clock)
  }
  return clock
}

export function useNow(intervalMs = NOW_TICK_MS) {
  const clock = clockFor(intervalMs)
  if (clock.readers === 0) clock.now.value = Date.now()
  if (getCurrentScope()) {
    if (clock.readers++ === 0) {
      clock.timer = setInterval(() => {
        clock.now.value = Date.now()
      }, intervalMs)
    }
    onScopeDispose(() => {
      if (--clock.readers === 0) {
        clearInterval(clock.timer)
        clock.timer = undefined
      }
    })
  }
  return clock.view
}
