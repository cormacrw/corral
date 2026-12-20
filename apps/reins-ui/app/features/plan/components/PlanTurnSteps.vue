<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { turnTranscriptQuery } from '#layers/reins/app/queries/conversations'
import { countSteps, withoutMessages } from '#layers/factory/app/features/runs/utils/tool-steps'

// A finished PM turn's work, collapsed above its reply (design/plan.md).
// `steps` is the count Reins sent with the conversation, so a turn that took
// none shows nothing; the transcript loads the first time it's opened, unless
// it's here already from watching the turn live. `replies` are the turn's
// messages already in the log, left out so they aren't shown twice.
const props = defineProps<{ runId: string, replies: string[], agentName: string, steps?: number | null, setupCount?: number }>()

const open = ref(false)
const transcript = useQuery(computed(() => ({ ...turnTranscriptQuery(props.runId), enabled: open.value })))
const events = transcript.data
const loading = computed(() => open.value && transcript.isPending.value)
const error = computed(() => transcript.error.value?.message ?? null)
const load = () => transcript.refetch()
// Older Factory runs have no setup summary. Leave their lines in the transcript.
const shown = computed(() => events.value ? withoutMessages(events.value.slice(props.setupCount ?? 0), props.replies) : [])
// Unknown for a turn from before Reins counted them: offered, and counted once opened
const count = computed(() => events.value ? countSteps(events.value) : props.steps ?? null)
const label = computed(() => count.value === null ? 'Steps' : count.value === 1 ? '1 step' : `${count.value} steps`)

function toggle() {
  open.value = !open.value
}

// Opens and closes by its height, quickly; no motion when the reader asks for none
const still = () => typeof window === 'undefined' || !('animate' in Element.prototype) || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
let activeAnimation: Animation | null = null
function slide(el: Element, done: () => void, opening: boolean) {
  activeAnimation?.cancel()
  activeAnimation = null
  const box = el as HTMLElement
  if (still()) return done()
  const shut = { height: '0px', opacity: 0 }
  const full = { height: `${box.scrollHeight}px`, opacity: 1 }
  box.style.overflow = 'hidden'
  const anim = box.animate(opening ? [shut, full] : [full, shut], { duration: opening ? 180 : 140, easing: 'cubic-bezier(0.2, 0, 0, 1)' })
  activeAnimation = anim
  const finish = () => {
    if (activeAnimation === anim) activeAnimation = null
    box.style.overflow = ''
    done()
  }
  anim.onfinish = finish
  anim.oncancel = finish
}
</script>

<template>
  <div
    v-if="count !== 0 || error"
    class="flex min-w-0 flex-col"
  >
    <button
      type="button"
      class="flex items-center gap-1.5 self-start rounded-md py-0.5 ps-1 pe-2 text-xs text-muted-foreground hover:bg-muted"
      :aria-expanded="open"
      @click="toggle"
    >
      <Icon
        name="i-hugeicons-arrow-right-01"
        :class="['size-3.5 shrink-0 text-muted-foreground/70 transition-transform duration-150 ease-out motion-reduce:transition-none', open && 'rotate-90']"
      />
      {{ label }}
      <Icon
        v-if="loading"
        name="i-hugeicons-loading-03"
        class="size-3.5 shrink-0 animate-spin text-muted-foreground/70 motion-reduce:animate-none"
      />
    </button>
    <Transition
      :css="false"
      @enter="(el, done) => slide(el, done, true)"
      @leave="(el, done) => slide(el, done, false)"
    >
      <div
        v-if="open && (events || error)"
        class="min-w-0"
      >
        <div class="ms-2.5 mt-2 min-w-0 border-s border-border ps-3.5">
          <AppLoadError
            v-if="error"
            :title="error"
            :retry="load"
          />
          <RunTranscript
            v-else
            :events="shown"
            :live="false"
            :agent-name="props.agentName"
            inline
          />
        </div>
      </div>
    </Transition>
  </div>
</template>
