<script setup lang="ts">
import { DialogClose, DialogContent, DialogDescription, DialogPortal, DialogRoot, DialogTitle } from 'reka-ui'

// A dialog that fills the viewport on a dark backdrop, for looking at one
// thing large: a slim bar (title, `#actions`, close), the default slot as the
// stage under it, and an optional `#footer` strip. It traps focus, closes on
// Esc and gives focus back, like AppModal. The stage is all backdrop: whoever
// fills it decides which clicks close it.
defineProps<{ title?: string, description?: string }>()
const open = defineModel<boolean>('open', { default: false })
// The backdrop is dark in both themes, so what's on it takes the dark tokens
const theme = 'dark'
</script>

<template>
  <DialogRoot v-model:open="open">
    <DialogPortal>
      <DialogContent
        data-slot="lightbox"
        :class="theme"
        class="fixed inset-0 z-50 flex flex-col bg-black pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pb-[env(safe-area-inset-bottom)] pl-[env(safe-area-inset-left)] text-sm text-white outline-none data-closed:animate-out data-closed:fade-out-0 data-open:animate-in data-open:fade-in-0 duration-100"
      >
        <header class="flex h-12 shrink-0 items-center gap-2 pr-1.5 pl-4">
          <div class="min-w-0 flex-1">
            <DialogTitle class="truncate font-medium">
              {{ title }}
            </DialogTitle>
            <DialogDescription class="sr-only">
              {{ description || title }}
            </DialogDescription>
          </div>
          <slot name="actions" />
          <DialogClose
            class="flex size-10 shrink-0 items-center justify-center rounded-full text-white/80 hover:bg-white/15 hover:text-white focus-visible:ring-2 focus-visible:ring-white focus-visible:outline-none"
            aria-label="Close"
          >
            <Icon
              name="i-hugeicons-cancel-01"
              class="size-5"
            />
          </DialogClose>
        </header>
        <div class="relative min-h-0 flex-1">
          <slot />
        </div>
        <footer
          v-if="$slots.footer"
          class="shrink-0 border-t border-white/15 px-4 py-2.5"
        >
          <slot name="footer" />
        </footer>
      </DialogContent>
    </DialogPortal>
  </DialogRoot>
</template>
