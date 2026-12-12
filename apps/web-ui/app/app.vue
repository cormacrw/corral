<script setup lang="ts">
import { isIos } from '#layers/ui/app/utils/install'

useHead({
  link: [
    // Relative in the prototype, which runs from a sub-path
    { rel: 'icon', href: import.meta.prototype ? 'favicon.ico' : '/favicon.ico', sizes: '32x32' },
    { rel: 'icon', href: import.meta.prototype ? 'icon-192.png' : '/icon-192.png', sizes: '192x192', type: 'image/png' }
  ],
  htmlAttrs: {
    lang: 'en'
  }
})

useSeoMeta({
  title: 'Corral'
})

// The static theme-color tags follow the system. This follows the app's own
// colour mode and dark palette, by the background they actually produced.
const colorMode = useColorMode()
const { palette } = useDarkNeutral()
function matchThemeColor() {
  const background = getComputedStyle(document.body).backgroundColor
  for (const tag of document.querySelectorAll<HTMLMetaElement>('meta[name="theme-color"]')) tag.content = background
}
watch([() => colorMode.value, palette], () => nextTick(matchThemeColor))
onMounted(matchThemeColor)

// Safari on iOS ignores the viewport pinch restriction. Keep this in the
// app shell so navigation never adds more listeners; leave desktop gestures alone.
const preventGestureZoom = (event: Event) => event.preventDefault()
onMounted(() => {
  if (!isIos(navigator.userAgent, navigator.maxTouchPoints)) return
  document.addEventListener('gesturestart', preventGestureZoom, { passive: false })
  document.addEventListener('gesturechange', preventGestureZoom, { passive: false })
})
onUnmounted(() => {
  document.removeEventListener('gesturestart', preventGestureZoom)
  document.removeEventListener('gesturechange', preventGestureZoom)
})

// Mobile or web at the root (D17, design/mobile.md). URLs are the same in
// both; mobile only swaps the shell. Pages that name a layout (onboarding's
// bare one, a module's own) keep it, and lay themselves out for phones.
const device = useDevice()
const route = useRoute()
const layout = computed(() => device.isMobile.value && route.meta.layout === undefined ? 'mobile' : undefined)
// The header and the module rail frame every module's own sidebar on the web.
// Phones switch modules from each module's menu instead, and onboarding has no chrome.
const rail = computed(() => !device.isMobile.value && route.meta.layout !== 'bare')
const MOBILE_TOAST_OFFSET = { top: 'calc(env(safe-area-inset-top) + 1rem)' }
</script>

<template>
  <UiTooltipProvider :delay-duration="200">
    <!-- One tree whether or not the chrome shows, so showing it never remounts the page -->
    <div :class="['flex flex-col', rail && 'h-svh']">
      <PlatformHeader v-if="rail" />
      <div class="flex min-h-0 flex-1">
        <ModuleRail v-if="rail" />
        <!-- Clips a collapsed module sidebar, which waits just off its left edge -->
        <div :class="['min-w-0 flex-1', rail && 'relative min-h-0 overflow-hidden']">
          <NuxtLayout :name="layout">
            <NuxtPage />
          </NuxtLayout>
        </div>
      </div>
    </div>
    <InstallSheet />
    <UiToaster
      rich-colors
      :position="device.isMobile.value ? 'top-center' : 'bottom-right'"
      :offset="device.isMobile.value ? MOBILE_TOAST_OFFSET : undefined"
    />
  </UiTooltipProvider>
</template>
