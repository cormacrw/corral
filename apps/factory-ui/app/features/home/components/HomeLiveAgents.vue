<script setup lang="ts">
import { isActiveRun, ROLE_LABELS } from '@corral/core'
import { agentPath } from '#layers/factory/app/utils/routes'
import type { Agent, Project, Run } from '@corral/contracts'
import { elapsed, liveRunTitle } from '#layers/factory/app/features/home/utils/figures'
import { agentStatus, runtimeLabel } from '#layers/factory/app/utils/labels'
import { useNow } from '#layers/ui/app/composables/useNow'

// The agents with live runs, and what each run is on. Agents that are paused
// or waiting out a usage limit are listed too, since they hold work back. On
// a phone (`mobile`) the whole row is the one target, so the task ref is text.
const props = defineProps<{ agents: Agent[], runs: Run[], projects: (Project & { color: string })[], mobile?: boolean }>()
const now = useNow()

const projectsById = computed(() => new Map(props.projects.map(p => [p.id, p])))
const activeByAgent = computed(() => {
  const map = new Map<string, Run[]>()
  for (const run of props.runs) {
    if (!isActiveRun(run.state)) continue
    const list = map.get(run.agentId)
    if (list) list.push(run)
    else map.set(run.agentId, [run])
  }
  return map
})
const rows = computed(() => props.agents
  .map(agent => ({
    agent,
    status: agentStatus(agent, now.value),
    runs: activeByAgent.value.get(agent.id) ?? []
  }))
  .filter(row => row.runs.length || row.status))
</script>

<template>
  <ul
    v-if="rows.length"
    class="-mx-2 flex flex-col"
  >
    <li
      v-for="{ agent, status, runs: live } in rows"
      :key="agent.id"
      :class="['relative flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-muted', mobile && 'min-h-11 active:bg-muted']"
    >
      <AgentAvatar
        :name="agent.name"
        :working="live.length > 0"
      />
      <div class="min-w-0 flex-1">
        <div class="flex items-baseline gap-2 text-sm">
          <span class="font-medium">{{ agent.name }}</span>
          <span class="text-xs text-muted-foreground">{{ ROLE_LABELS[agent.role] }} · {{ runtimeLabel(agent.runtime) }}</span>
          <AppBadge
            v-if="status"
            :label="status.label"
            color="warning"
            variant="soft"
            size="sm"
            class="ms-auto"
          />
        </div>
        <p
          v-for="run in live"
          :key="run.id"
          class="flex items-center gap-1.5 text-xs text-muted-foreground"
        >
          <span
            v-if="run.projectId && projectsById.get(run.projectId)"
            class="size-1.5 shrink-0 rounded-full"
            :style="{ background: projectsById.get(run.projectId)!.color }"
            aria-hidden="true"
          />
          <span
            v-if="run.taskRef && mobile"
            class="shrink-0 font-mono"
          >{{ run.taskRef }}</span>
          <TaskLink
            v-else-if="run.taskRef"
            :task-ref="run.taskRef"
            class="relative z-10 shrink-0 font-mono"
          />
          <span class="truncate">{{ liveRunTitle(run, null) }}</span>
          <span class="ms-auto shrink-0 tabular-nums">{{ elapsed(run.startedAt ?? run.queuedAt, now) }}</span>
        </p>
      </div>
      <NuxtLink
        :to="agentPath(agent.name)"
        :aria-label="agent.name"
        class="absolute inset-0 rounded-lg"
      />
    </li>
  </ul>
  <p
    v-else
    class="text-sm text-muted-foreground"
  >
    No agent is working right now.
  </p>
</template>
