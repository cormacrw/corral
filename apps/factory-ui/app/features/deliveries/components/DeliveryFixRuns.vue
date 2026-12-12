<script setup lang="ts">
import { richBlocksToText } from '@corral/core'
import { runPath } from '#layers/factory/app/utils/routes'
import type { DeliveryFixRun } from '@corral/contracts'
import { DELIVERY_FIX, deliveryFixResult } from '#layers/factory/app/utils/labels'

// The developer runs this delivery has had, newest first (D29)
defineProps<{ runs: DeliveryFixRun[] }>()
</script>

<template>
  <section>
    <h3 class="mb-1 text-xs font-medium text-muted-foreground">
      Past fixes
    </h3>
    <ol
      class="flex flex-col gap-2 text-xs"
      data-testid="delivery-fix-runs"
    >
      <li
        v-for="run in runs"
        :key="run.runId"
        class="rounded-md border border-border p-2"
      >
        <div class="flex flex-wrap items-baseline justify-between gap-x-2">
          <span class="font-medium text-foreground">{{ DELIVERY_FIX[run.fix].past }}</span>
          <NuxtLink
            :to="runPath(run.developer, run.runId)"
            class="text-brand hover:underline"
          >
            {{ run.developer }} · run #{{ run.runNumber }}
          </NuxtLink>
        </div>
        <p
          v-if="run.reason"
          class="mt-1 line-clamp-3 whitespace-pre-line break-words text-muted-foreground"
        >
          {{ run.reason }}
        </p>
        <p
          v-if="run.summary"
          class="mt-1 line-clamp-3 break-words"
        >
          {{ richBlocksToText(run.summary) }}
        </p>
        <p class="mt-1 font-medium text-muted-foreground">
          {{ deliveryFixResult(run).join(' · ') }}
        </p>
      </li>
    </ol>
  </section>
</template>
