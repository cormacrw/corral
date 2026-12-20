<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { stableStatusQuery } from '#layers/stable/app/queries/machines'

definePageMeta({ layout: 'stable', middleware: to => to.params.id ? undefined : navigateTo('/stable', { replace: true }) })
const status = useQuery(stableStatusQuery())
</script>

<template>
  <div class="mx-auto w-full max-w-4xl space-y-4 p-4 sm:p-6">
    <NuxtLink
      to="/stable"
      class="text-sm text-muted-foreground hover:underline"
    >← Machines</NuxtLink>
    <AppLoadError
      v-if="status.error.value && !status.data.value"
      title="Could not load the machine"
      :description="status.error.value.message"
      :retry="() => status.refetch()"
    />
    <NuxtPage
      v-else-if="status.data.value"
      :status="status.data.value"
    />
    <UiSkeleton
      v-else
      class="h-24 w-full"
    />
  </div>
</template>
