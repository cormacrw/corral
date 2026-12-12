import { useQuery } from '@tanstack/vue-query'
import { startOfLocalDay } from '#layers/ui/app/lib/chart'
import { todayStats } from '#layers/factory/app/features/agents/utils/agents'
import { formatDuration, homeColumn, isInProgress, mergedByDay, openWork, recentDeliveries, weekOverWeek } from '#layers/factory/app/features/home/utils/figures'
import { workspaceFlowQuery } from '#layers/factory/app/queries/projects'
import { isWorking, projectColor, tokens } from '#layers/factory/app/utils/labels'
import { sameDay } from '#layers/factory/app/utils/days'

// The web Home (design/home.md): every project at a glance. Tasks and deliveries
// come from the lists the shell loads, runs from the shared history, and
// cycle time from the server, pooled across projects.
export function useHomeOverview() {
  const shell = useShell()
  const lists = useAllProjectLists(() => shell.projects)
  const history = useRunHistory()
  const flow = useQuery(workspaceFlowQuery('7d'))

  const projects = computed(() => shell.projects.map(p => ({ ...p, color: projectColor(p) })))
  const loading = computed(() => !shell.loaded || shell.projects.some(p => lists.pending.value[p.id] ?? true))

  const dayStart = computed(() => startOfLocalDay(history.now.value))
  const merged30 = computed(() => mergedByDay(shell.projects, lists.tasks.value, 30, dayStart.value))
  const week = computed(() => weekOverWeek(merged30.value))

  const allTasks = computed(() => shell.projects.flatMap(p => lists.tasks.value[p.id] ?? []))
  const inFlight = computed(() => allTasks.value.filter(t => isInProgress(t.status)).length)
  const blocked = computed(() => allTasks.value.filter(t => homeColumn(t.status) === 'blocked').length)
  const working = computed(() => shell.agents.filter(isWorking).length)

  const today = computed(() => {
    const stats = todayStats(history.runs.value, dayStart.value)
    const failed = history.runs.value.filter(r => r.state === 'failed' && sameDay(r.queuedAt, dayStart.value)).length
    return { ...stats, failed }
  })

  const cycle = computed(() => {
    const data = flow.data.value
    if (!data || data.current.mergedTaskCount === 0) return null
    const current = data.current.cycleTime.medianMs
    const previous = data.previous.mergedTaskCount ? data.previous.cycleTime.medianMs : null
    return {
      value: formatDuration(current),
      // Shown as a signed duration; negative is an improvement
      delta: previous === null ? undefined : current - previous,
      deltaLabel: previous === null ? undefined : `${current < previous ? '−' : '+'}${formatDuration(Math.abs(current - previous))}`,
      count: data.current.mergedTaskCount
    }
  })

  const kpis = computed(() => ({
    needsYou: shell.inboxCount,
    blocked: blocked.value,
    inFlight: inFlight.value,
    working: working.value,
    agents: shell.agents.length,
    mergedThisWeek: week.value.thisWeek,
    mergedDelta: week.value.thisWeek - week.value.lastWeek,
    mergedSpark: merged30.value.slice(-14).map(d => d.total),
    cycle: cycle.value,
    runsToday: today.value.runs,
    runsHint: `${tokens(today.value.tokens)} tokens${today.value.failed ? ` · ${today.value.failed} failed` : ''}`
  }))

  return {
    loading,
    projects,
    kpis,
    throughput: merged30,
    openWork: computed(() => openWork(projects.value, lists.tasks.value)),
    deliveries: computed(() => recentDeliveries(projects.value, lists.deliveries.value, lists.tasks.value, 6)),
    runs: history.runs,
    runsLoading: history.loading,
    now: history.now,
    runsFailed: history.failed,
    runsError: history.error,
    retryRuns: history.retry
  }
}
