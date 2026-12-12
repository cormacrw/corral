<script setup lang="ts">
import { runPath } from '#layers/factory/app/utils/routes'
import type { Agent, Delivery } from '@corral/contracts'
import { DELIVERY_CONFLICT_PENDING, DELIVERY_FIX, deliveryStoppedLabel } from '#layers/factory/app/utils/labels'
import { markdownToPlainText } from '#layers/factory/app/utils/markdown'

// A delivery on the Board: its title and progress, with a blocked icon while
// prerequisite deliveries are unfinished (COR-154). The card is a div so the icon
// can be a real button; the title button is the keyboard way in, and its click
// bubbles to the card. Everything else stays in the delivery flyout.
const props = defineProps<{ delivery: Delivery, waitingOn: Delivery[], workingAgents: Agent[] }>()
const flyout = useTaskFlyout()
const selected = computed(() => flyout.delivery.value === props.delivery.id)
const popover = ref(false)
const summary = computed(() => props.delivery.description ? markdownToPlainText(props.delivery.description) : '')

function openPrerequisite(id: string) {
  popover.value = false
  flyout.openDelivery(id)
}
</script>

<template>
  <BorderGlow
    :active="workingAgents.length > 0"
    :glow-radius="8"
    class="shrink-0"
  >
    <div
      :data-delivery-card="delivery.id"
      :class="[
        'flex w-full shrink-0 cursor-pointer flex-col gap-2 rounded-md border bg-background p-3 text-sm hover:border-input has-[[data-card]:focus-visible]:outline-2 has-[[data-card]:focus-visible]:outline-primary',
        selected ? 'border-primary ring-1 ring-primary' : workingAgents.length ? 'border-primary/60' : 'border-border'
      ]"
      @click="flyout.toggleDelivery(delivery.id)"
    >
      <span class="flex min-w-0 items-start gap-2">
        <button
          type="button"
          data-card
          :aria-pressed="selected"
          class="min-w-0 flex-1 cursor-pointer break-words text-start font-medium text-foreground outline-none"
        >
          {{ delivery.title }}
        </button>
        <span
          v-if="waitingOn.length"
          class="flex shrink-0"
          @click.stop
        >
          <AppPopover
            v-model:open="popover"
            :content="{ side: 'top', align: 'end' }"
          >
            <button
              type="button"
              :aria-label="`Waiting on ${waitingOn.length} ${waitingOn.length === 1 ? 'task' : 'tasks'}`"
              class="flex size-5 cursor-pointer items-center justify-center rounded text-warning hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
            >
              <Icon
                name="i-hugeicons-unavailable"
                class="size-4"
              />
            </button>
            <template #content>
              <div
                data-blockers
                class="w-64 max-w-[calc(100vw-2rem)] p-1"
              >
                <p class="px-2 py-1.5 text-xs font-medium text-muted-foreground">
                  Waiting on
                </p>
                <button
                  v-for="prerequisite in waitingOn"
                  :key="prerequisite.id"
                  type="button"
                  class="flex w-full min-w-0 flex-col gap-0.5 rounded px-2 py-1.5 text-start text-sm hover:bg-muted focus-visible:outline-2 focus-visible:outline-primary"
                  @click="openPrerequisite(prerequisite.id)"
                >
                  <span class="truncate font-medium text-foreground">{{ prerequisite.title }}</span>
                  <span class="text-xs text-muted-foreground">{{ prerequisite.mergedCount }} of {{ prerequisite.taskCount }} merged</span>
                </button>
              </div>
            </template>
          </AppPopover>
        </span>
      </span>
      <p
        v-if="summary"
        class="line-clamp-2 min-w-0 text-xs break-words text-muted-foreground"
        data-testid="delivery-card-summary"
      >
        {{ summary }}
      </p>
      <TaskCardMeta
        :task-ref="delivery.taskRef"
        :pr-number="delivery.prNumber"
        :at="delivery.updatedAt"
      />
      <div
        role="meter"
        :aria-label="`${delivery.title}: ${delivery.mergedCount} of ${delivery.taskCount} tasks merged`"
        :aria-valuenow="delivery.mergedCount"
        aria-valuemin="0"
        :aria-valuemax="delivery.taskCount"
        class="flex h-1.5 gap-0.5"
      >
        <span
          class="rounded-full bg-primary"
          :style="{ flex: delivery.mergedCount }"
        />
        <span
          class="rounded-full bg-input"
          :style="{ flex: delivery.taskCount - delivery.mergedCount }"
        />
      </div>
      <div
        v-if="delivery.sync?.state === 'fixing'"
        class="min-w-0 text-xs"
        data-testid="delivery-card-fix"
      >
        <p class="font-medium text-info">
          {{ DELIVERY_FIX[delivery.sync.fix].active }}
        </p>
        <NuxtLink
          v-if="delivery.sync.developer"
          :to="runPath(delivery.sync.developer.name, delivery.sync.developer.runId)"
          class="font-medium text-brand hover:underline"
          @click.stop
        >
          {{ delivery.sync.developer.name }}
        </NuxtLink>
        <span
          v-else
          class="text-muted-foreground"
        >Waiting for a developer</span>
        <p class="mt-0.5 line-clamp-2 break-words text-muted-foreground">
          {{ delivery.sync.reason }}
        </p>
      </div>
      <div
        v-else-if="delivery.sync?.state === 'failed'"
        class="min-w-0 text-xs"
        data-testid="delivery-card-stopped"
      >
        <p class="font-medium text-destructive">
          {{ deliveryStoppedLabel(delivery.sync.fix) }}
        </p>
        <p class="mt-0.5 line-clamp-2 break-words text-muted-foreground">
          {{ delivery.sync.error }}
        </p>
      </div>
      <p
        v-else-if="delivery.sync?.state === 'conflict_pending'"
        class="min-w-0 break-words text-xs text-muted-foreground"
        data-testid="delivery-card-conflict-pending"
      >
        {{ DELIVERY_CONFLICT_PENDING }}
      </p>
      <div class="flex items-center justify-between gap-2">
        <span class="text-xs text-muted-foreground">{{ delivery.mergedCount }} of {{ delivery.taskCount }} merged</span>
        <div
          v-if="workingAgents.length"
          role="group"
          :aria-label="`Agents working on ${delivery.title}: ${workingAgents.map(agent => agent.name).join(', ')}`"
          class="flex items-center -space-x-2"
        >
          <AppTooltip
            v-for="agent in workingAgents.slice(0, 3)"
            :key="agent.id"
            :text="agent.name"
          >
            <span
              role="img"
              :aria-label="agent.name"
              tabindex="0"
              class="relative flex rounded-full ring-2 ring-border focus-visible:z-10 focus-visible:outline-2 focus-visible:outline-primary"
              @click.stop
            >
              <AgentAvatar
                :name="agent.name"
                :src="agent.avatarUrl"
                size="xs"
                aria-hidden="true"
              />
            </span>
          </AppTooltip>
          <span
            v-if="workingAgents.length > 3"
            aria-hidden="true"
            class="relative flex size-6 items-center justify-center rounded-full bg-muted text-xs font-medium text-muted-foreground ring-2 ring-border"
          >+{{ workingAgents.length - 3 }}</span>
        </div>
      </div>
    </div>
  </BorderGlow>
</template>
