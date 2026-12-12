import { defineAsyncComponent, type Component } from 'vue'

const RELOAD_KEY = 'corral.chunk-reload'
const RELOAD_COOLDOWN_MS = 15_000

function safeReload(): void {
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0)
    if (Date.now() - last < RELOAD_COOLDOWN_MS) return
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()))
  } catch {
    // Storage unavailable; still attempt reload once
  }
  reloadNuxtApp()
}

// A heavy part of a page (the task's rich text editor, the delivery graph), loaded
// when it is first shown. Doesn't hold up the page around it, as a Lazy
// component would: the page shows and this part fills in. A chunk that fails has usually been replaced by a
// deploy, and reloading gets the new one (guarded against reload loops).
export const asyncChunk = (loader: () => Promise<{ default: Component }>, loadingComponent: Component) => defineAsyncComponent({
  loader: () => loader().catch((error) => {
    safeReload()
    throw error
  }),
  loadingComponent,
  delay: 0,
  suspensible: false
})
