<script setup lang="ts">
import type { DesignSession, DesignVersion } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { errorText } from '@corral/core'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import { usePlanRunner } from '#layers/reins/app/features/plan/composables/usePlanRunner'
import { sendDesignVersion } from '#layers/design/app/queries/design'
import { blockedText, coverage, nextVersion, sendBlocked } from '#layers/design/app/features/design-module/utils/send'

// Send to Factory (D41 Handoff): what the next version freezes, a note for
// the build, then, once sent, what was frozen and the Plan session it opened
const props = defineProps<{ session: DesignSession }>()
const open = defineModel<boolean>('open', { default: false })

const toast = useToast()
const router = useRouter()
const { pm } = usePlanRunner()
const pmName = computed(() => pm.value?.name ?? 'The PM')

const note = ref('')
const sent = ref<DesignVersion | null>(null)
const send = useMutation(sendDesignVersion)

const number = computed(() => sent.value?.number ?? nextVersion(props.session))
const blocked = computed(() => sent.value ? null : sendBlocked(props.session))
const covers = computed(() => coverage(props.session))
const commit = computed(() => props.session.preview?.commit ?? null)
const short = (c: string) => c.slice(0, 7)

// A new open starts over: the note and the done state belong to one send
watch(open, (now) => {
  if (now) {
    note.value = ''
    sent.value = null
  }
})

async function confirm() {
  if (blocked.value || send.isPending.value) return
  try {
    sent.value = await send.mutateAsync({ id: props.session.id, note: note.value })
  } catch (error) {
    toast.add({ title: 'Could not send to Factory', description: errorText(error), color: 'error' })
  }
}
async function openPlan() {
  if (!sent.value) return
  const path = planThreadPath(sent.value.planSessionId)
  open.value = false
  await router.push(path)
}
</script>

<template>
  <AppModal
    v-model:open="open"
    :title="sent ? `v${sent.number} sent to Factory` : 'Send to Factory'"
    :description="sent ? 'The version is frozen and a Plan session is open for its build.' : `Freezes v${number} of this session and opens a Plan session to build it.`"
  >
    <template #body>
      <div
        v-if="sent"
        class="flex flex-col gap-4"
        data-testid="design-send-done"
      >
        <div class="flex gap-3 rounded-lg border border-border bg-muted/40 p-3">
          <Icon
            name="i-hugeicons-checkmark-circle-02"
            class="mt-0.5 size-5 shrink-0 text-success"
          />
          <div class="flex min-w-0 flex-col gap-0.5 text-sm">
            <p class="font-medium">
              Plan session opened in Chat
            </p>
            <p class="text-muted-foreground">
              {{ pmName }} reads v{{ sent.number }} and proposes the build tasks. Each task pins this version and the stories it covers. Nothing is built until you approve the plan.
            </p>
          </div>
        </div>
        <dl class="grid grid-cols-[auto_1fr] gap-x-6 gap-y-1.5 text-sm">
          <dt class="text-muted-foreground">
            Version
          </dt>
          <dd>v{{ sent.number }} · {{ sent.screenshots }} {{ sent.screenshots === 1 ? 'screenshot' : 'screenshots' }}</dd>
          <dt class="text-muted-foreground">
            Frozen at
          </dt>
          <dd class="min-w-0 font-mono text-xs break-all">
            {{ sent.branch }} @ {{ short(sent.commit) }}
          </dd>
          <dt class="text-muted-foreground">
            Covers
          </dt>
          <dd data-testid="design-send-done-covers">
            {{ sent.covers.map(c => `${c.title} (${c.stories.length})`).join(', ') }}
          </dd>
        </dl>
      </div>

      <div
        v-else
        class="flex min-w-0 flex-col gap-3"
      >
        <AppAlert
          v-if="blocked"
          color="warning"
          variant="subtle"
          icon="i-hugeicons-alert-02"
          title="Can't send yet"
          :description="blockedText(blocked, props.session.designer)"
          :data-blocked="blocked"
          data-testid="design-send-blocked"
        />
        <section class="flex flex-col gap-1.5">
          <h3 class="text-xs font-medium text-muted-foreground">
            What v{{ number }} freezes
          </h3>
          <ul
            class="flex flex-col divide-y divide-border rounded-lg border border-border"
            data-testid="design-send-covers"
          >
            <li
              v-for="c in covers"
              :key="c.componentId"
              class="flex min-w-0 flex-col gap-1.5 px-3 py-2.5"
              :data-component-id="c.componentId"
            >
              <span class="text-sm font-medium">{{ c.title }}</span>
              <span class="flex flex-wrap gap-1.5">
                <span
                  v-for="s in c.stories"
                  :key="s.id"
                  class="rounded-md bg-muted px-1.5 py-0.5 text-xs"
                  :title="`${c.componentId}/${s.id}`"
                  :data-story-id="`${c.componentId}/${s.id}`"
                  :data-change="s.change"
                >{{ s.title }} · {{ s.change }}</span>
              </span>
            </li>
            <li
              v-if="!covers.length"
              class="px-3 py-2.5 text-sm text-muted-foreground"
            >
              No stories added or changed yet.
            </li>
          </ul>
          <p class="text-xs text-muted-foreground">
            The bundle, its design.md and a screenshot per story, from <span class="font-mono break-all">{{ props.session.branch }}</span><template v-if="commit">
              @ <span
                class="font-mono"
                data-testid="design-send-commit"
              >{{ short(commit) }}</span>
            </template>. A version never changes; send again later for v{{ number + 1 }}.
          </p>
        </section>
        <AppFormField label="Note for the build (optional)">
          <AppTextarea
            v-model="note"
            :rows="3"
            placeholder="What to build first, what to leave out…"
            class="w-full"
            data-testid="design-send-note"
          />
        </AppFormField>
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
          icon="i-hugeicons-message-01"
          data-testid="design-send-open-plan"
          @click="openPlan"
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
          :label="`Freeze v${number} and send`"
          icon="i-hugeicons-sent"
          :disabled="Boolean(blocked)"
          :loading="send.isPending.value"
          data-testid="design-send-confirm"
          @click="confirm"
        />
      </template>
    </template>
  </AppModal>
</template>
