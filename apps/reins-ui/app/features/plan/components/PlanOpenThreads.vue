<script setup lang="ts">
import { planAttention } from '#layers/reins/app/features/plan/utils/plan-attention'
import { planThreadPath } from '#layers/factory/app/utils/routes'
import type { PlanSession } from '@corral/contracts'
import { errorText } from '@corral/core'
import { useMutation } from '@tanstack/vue-query'
import { computed, ref, watch } from 'vue'
import { closePlanThread } from '#layers/reins/app/queries/conversations'
import PlanCloseDialog from './PlanCloseDialog.vue'
import PlanSessionRow from '#layers/reins/app/features/plan/components/PlanSessionRow.vue'

// The scope's open threads on the Plan tab, above its Drafts
// (design/plan.md). The parent passes the scope's sessions; closed ones
// drop out here, so a plan.session close leaves the list live.
const props = defineProps<{ sessions: PlanSession[], mobile?: boolean }>()
const open = computed(() => props.sessions
  .filter(s => !s.closed)
  .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt)))

const threads = usePlanThreads()
const toast = useToast()
const closing = useMutation(closePlanThread)
const confirming = ref(false)
const closingCount = ref(0)

watch(open, (sessions) => {
  if (!sessions.length) confirming.value = false
})

function threadCount(count: number) {
  return `${count} ${count === 1 ? 'thread' : 'threads'}`
}

async function closeAll() {
  if (closingCount.value || !open.value.length) return
  // Live updates can shrink the list while the requests are in flight.
  const sessions = open.value
  closingCount.value = sessions.length
  const results = await Promise.allSettled(sessions.map(async ({ id }) => {
    await closing.mutateAsync(id)
    threads.remove(id)
  }))
  closingCount.value = 0
  confirming.value = false
  const failures = results.filter(result => result.status === 'rejected')
  if (failures[0]) {
    toast.add({ title: `Could not close ${threadCount(failures.length)}`, description: errorText(failures[0].reason), color: 'error' })
  } else {
    toast.add({ title: `Closed ${threadCount(sessions.length)}` })
  }
}
</script>

<template>
  <section
    v-if="open.length > 0"
    class="flex flex-col gap-3"
    data-testid="plan-open-threads"
  >
    <div class="flex items-center justify-between">
      <h2 class="text-sm font-semibold text-foreground">
        Open threads
      </h2>
      <AppButton
        label="Close all"
        variant="ghost"
        color="neutral"
        size="sm"
        :class="{ 'min-h-11': mobile }"
        data-testid="plan-close-all-threads"
        @click="confirming = true"
      />
    </div>
    <PlanCloseDialog
      v-model:open="confirming"
      :count="closingCount || open.length"
      :busy="closingCount > 0"
      @confirm="closeAll"
    />
    <AppCard
      class="gap-0 py-0"
      content-class="px-0"
    >
      <ul class="divide-y divide-border">
        <li
          v-for="session in open"
          :key="session.id"
        >
          <PlanSessionRow
            :to="planThreadPath(session.id)"
            :title="session.title"
            :updated-at="session.updatedAt"
            :unread="session.unread"
            :badge="planAttention(session)"
            :mobile="mobile"
            data-testid="plan-open-thread"
          />
        </li>
      </ul>
    </AppCard>
  </section>
</template>
