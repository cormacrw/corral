<script setup lang="ts">
import type { Delivery, Project } from '@corral/contracts'
import { deliveryPath } from '#layers/factory/app/utils/routes'

// The parent tasks touched most recently, across projects
// On a phone (`mobile`) each row is one tap target to its task
defineProps<{ deliveries: { delivery: Delivery, project: Project & { color: string } }[], mobile?: boolean }>()
</script>

<template>
  <ul
    v-if="deliveries.length"
    :class="['flex flex-col', mobile ? 'gap-2' : 'gap-4']"
    data-testid="home-recent-deliveries"
  >
    <li
      v-for="{ delivery, project } in deliveries"
      :key="delivery.id"
      :class="['flex flex-col gap-1', mobile && 'relative -mx-2 min-h-11 rounded-lg px-2 py-1.5 active:bg-muted']"
    >
      <p class="flex items-center gap-1.5 text-xs text-muted-foreground">
        <span
          class="size-2 shrink-0 rounded-full"
          :style="{ background: project.color }"
          aria-hidden="true"
        />
        <span class="truncate">{{ project.name }}</span>
        <span
          v-if="delivery.taskRef"
          class="font-mono"
        >· {{ delivery.taskRef }}</span>
        <span class="ms-auto shrink-0"><TimeAgo :at="delivery.updatedAt" /></span>
      </p>
      <DeliveryProgressRow
        :id="delivery.id"
        :title="delivery.title"
        :merged="delivery.mergedCount"
        :total="delivery.taskCount"
        :delivery="delivery"
      />
      <NuxtLink
        v-if="mobile"
        :to="deliveryPath(delivery.id)"
        :aria-label="delivery.title"
        class="absolute inset-0 rounded-lg"
        data-testid="home-delivery-link"
      />
    </li>
  </ul>
  <p
    v-else
    class="text-sm text-muted-foreground"
  >
    No tasks with subtasks yet.
  </p>
</template>
