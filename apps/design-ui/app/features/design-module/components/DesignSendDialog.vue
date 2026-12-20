<script setup lang="ts">
import { useMutation } from '@tanstack/vue-query'
import { errorText } from '@corral/core'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { usePlanRunner } from '#layers/reins/app/features/plan/composables/usePlanRunner'
import { sendToFactory } from '#layers/design/app/queries/design'
import type { DesignSession, DesignVersion } from '#layers/design/app/queries/types'

// Send to Factory (D41): freezes the session's bundle as the next immutable
// version and opens a Plan session in Chat with it. Human only. The same
// dialog then confirms what was frozen and where the Plan session is.
const props = defineProps<{ session: DesignSession }>()
const open = defineModel<boolean>('open', { default: false })
const send = useMutation(sendToFactory)
const { pm } = usePlanRunner()
const note = ref('')
const error = ref<string | null>(null)
const sent = ref<DesignVersion | null>(null)
watch(open, (now) => {
  if (now) return
  sent.value = null
  error.value = null
  note.value = ''
})

const next = computed(() => props.session.versions.length + 1)
const covers = computed(() => {
  const byComponent = new Map<string, { title: string, stories: { id: string, title: string, change: string }[] }>()
  for (const s of props.session.stories) {
    if (!byComponent.has(s.componentId)) byComponent.set(s.componentId, { title: s.componentTitle, stories: [] })
    byComponent.get(s.componentId)!.stories.push({ id: s.storyId, title: s.story.title, change: s.change })
  }
  return [...byComponent.entries()].map(([id, c]) => ({ id, ...c }))
})
// Only a preview that shows the branch's latest turn can be frozen
const lastTurn = computed(() => props.session.turns.at(-1) ?? null)
const blocked = computed(() => {
  if (props.session.status !== 'idle') return 'Wait for the turn and its rebuild to finish.'
  if (!props.session.preview) return 'There is no preview to freeze yet.'
  if (lastTurn.value?.status === 'build_failed') return `The last turn's preview didn't build, so the version would not match the branch. Ask ${props.session.designer} for a fix first.`
  return null
})

async function confirm() {
  error.value = null
  try {
    sent.value = await send.mutateAsync({ id: props.session.id, note: note.value.trim() })
  } catch (e) {
    error.value = errorText(e)
  }
}
</script>

<template>
  <AppModal
    v-model:open="open"
    :title="sent ? `v${sent.number} sent to Factory` : 'Send to Factory'"
    :description="sent ? 'The version is frozen and a Plan session is open for its build.' : `Freezes v${next} of this session and opens a Plan session to build it.`"
    content-class="sm:max-w-lg"
  >
    <template #body>
      <div
        v-if="sent"
        class="flex flex-col gap-4 text-sm"
        data-testid="design-send-done"
      >
        <div class="flex items-start gap-3 rounded-lg border border-border bg-muted/50 p-3">
          <Icon
            name="i-hugeicons-checkmark-circle-02"
            class="mt-0.5 size-5 shrink-0 text-success"
          />
          <div class="min-w-0">
            <p class="font-medium">
              Plan session opened in Chat
            </p>
            <p class="text-muted-foreground">
              {{ pm?.name ?? 'The PM' }} reads v{{ sent.number }} and proposes the build tasks. Each task pins this version and the stories it covers. Nothing is built until you approve the plan.
            </p>
          </div>
        </div>
        <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5">
          <dt class="text-muted-foreground">
            Version
          </dt>
          <dd>v{{ sent.number }} · {{ sent.screenshots }} screenshot{{ sent.screenshots === 1 ? '' : 's' }}</dd>
          <dt class="text-muted-foreground">
            Frozen at
          </dt>
          <dd class="truncate font-mono text-xs/5">
            {{ sent.branch }} @ {{ sent.commit }}
          </dd>
          <dt class="text-muted-foreground">
            Covers
          </dt>
          <dd>{{ sent.covers.map(c => `${c.title} (${c.stories.length})`).join(', ') }}</dd>
        </dl>
      </div>
      <div
        v-else
        class="flex flex-col gap-4 text-sm"
        data-testid="design-send-confirm"
      >
        <AppAlert
          v-if="blocked"
          color="warning"
          variant="subtle"
          icon="i-hugeicons-alert-02"
          title="Can't send yet"
          :description="blocked"
        />
        <section class="flex flex-col gap-2">
          <h3 class="text-xs font-medium text-muted-foreground">
            What v{{ next }} freezes
          </h3>
          <ul class="flex flex-col gap-2 rounded-lg border border-border p-3">
            <li
              v-for="component in covers"
              :key="component.id"
              class="flex flex-col gap-1"
            >
              <span class="font-medium">{{ component.title }}</span>
              <span class="flex flex-wrap gap-1">
                <AppBadge
                  v-for="story in component.stories"
                  :key="story.id"
                  :label="`${story.title} · ${story.change}`"
                  color="neutral"
                  variant="subtle"
                  size="sm"
                />
              </span>
            </li>
          </ul>
          <p class="text-xs text-muted-foreground">
            The bundle, its design.md and a screenshot per story, from <span class="font-mono">{{ session.branch }}</span><template v-if="session.preview">
              @ <span class="font-mono">{{ session.preview.commit }}</span>
            </template>. A version never changes; send again later for v{{ next + 1 }}.
          </p>
        </section>
        <AppFormField
          label="Note for the build (optional)"
          name="note"
        >
          <AppTextarea
            v-model="note"
            :rows="3"
            placeholder="What to build first, what to leave out…"
            class="w-full"
          />
        </AppFormField>
        <p
          v-if="error"
          role="alert"
          class="text-destructive"
        >
          {{ error }}
        </p>
      </div>
    </template>
    <template #footer>
      <template v-if="sent">
        <AppButton
          label="Stay in the session"
          color="neutral"
          variant="outline"
          @click="open = false"
        />
        <AppButton
          label="Open the Plan session"
          icon="i-hugeicons-bubble-chat"
          :to="planThreadPath(sent.planSessionId)"
          data-testid="design-send-open-plan"
        />
      </template>
      <template v-else>
        <AppButton
          label="Cancel"
          color="neutral"
          variant="outline"
          @click="open = false"
        />
        <AppButton
          :label="`Freeze v${next} and send`"
          icon="i-hugeicons-sent"
          :loading="send.isPending.value"
          :disabled="Boolean(blocked)"
          data-testid="design-send-confirm-button"
          @click="confirm"
        />
      </template>
    </template>
  </AppModal>
</template>
