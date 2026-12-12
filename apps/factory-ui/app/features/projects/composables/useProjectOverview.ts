import { completedAt, isTaskDone } from '@corral/core'
import type { AuditEntry, Delivery, Project, Run, Task } from '@corral/contracts'
import { useQueries, useQuery } from '@tanstack/vue-query'
import type { ComputedRef } from 'vue'
import { inboxQuery } from '#layers/factory/app/queries/inbox'
import { runsQuery } from '#layers/factory/app/queries/runs'
import { taskHistoryQuery } from '#layers/factory/app/queries/tasks'
import { deliveryTitle, deliveryWithLiveCounts } from '#layers/factory/app/utils/labels'
import { projectNeedsYou } from '#layers/factory/app/features/projects/utils/projects'

interface OverviewSource {
  slug: ComputedRef<string>
  project: ComputedRef<Project | null>
  tasks: ComputedRef<Task[]>
  deliveries: ComputedRef<Delivery[]>
  loading: ComputedRef<boolean>
  error: ComputedRef<string | null>
  open: () => boolean
}

// Project overview data (design/project-overview.md), for both the web and
// mobile layouts of ProjectOverview. The project parent route holds its observers, so
// going back to Overview shows it at once. They load once for the project, stay
// live while open, and catch up on return only if something changed in between.
export function useProjectOverview({ slug, project, tasks, deliveries: deliveryList, loading, error: listError, open }: OverviewSource) {
  const shell = useShell()
  // The shell keeps the Inbox current, so mounting here never asks again
  const inboxState = useQuery({ ...inboxQuery(), refetchOnMount: false })

  // Preload once to keep the first Overview visit free of requests and an
  // empty-activity flash. After that an event only marks these stale while
  // another tab is open, and opening Overview fetches what it marked.
  const ready = computed(() => Boolean(project.value) && !loading.value)
  const preloaded = ref(false)
  const held = computed(() => ({ staleTime: Infinity, enabled: ready.value && (open() || !preloaded.value) }))
  // Recent activity: the newest audit entries of this project's tasks
  const recent = shallowRef<Task[]>([])
  watch([tasks, ready, open, preloaded], () => {
    if (ready.value && (open() || !preloaded.value)) {
      recent.value = [...tasks.value].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 5)
    }
  }, { immediate: true })
  const activeRuns = useQuery(computed(() => ({ ...runsQuery({ active: true }), ...held.value })))
  const taskHistories = useQueries({
    queries: computed(() => recent.value.map(task => ({ ...taskHistoryQuery({ slug: slug.value, number: task.number, ref: task.ref }), ...held.value }))),
    shallow: true
  })
  const taskRuns = useQueries({
    queries: computed(() => recent.value.map(task => ({ ...runsQuery({ taskId: task.id }), ...held.value }))),
    shallow: true
  })
  watch(() => ready.value && !activeRuns.isPending.value && [...taskHistories.value, ...taskRuns.value].every(query => !query.isPending), (settled) => {
    if (settled) preloaded.value = true
  }, { immediate: true })

  const inbox = computed(() => inboxState.data.value ?? null)
  const runs = computed(() => (activeRuns.data.value ?? []).filter(run => run.projectId === project.value?.id))
  const history = computed(() => taskHistories.value.flatMap(query => query.data ?? []).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 12))
  const runAgents = computed(() => new Map([...taskRuns.value.flatMap(query => query.data ?? []), ...runs.value].map(run => [run.id, run.agentName])))
  // A failed background refetch keeps its data and shows no error
  const failed = computed(() => [inboxState, activeRuns].flatMap(query => query.data.value === undefined && query.error.value ? [query] : []))
  const failedActivity = computed(() => [...taskHistories.value, ...taskRuns.value].filter(query => query.data === undefined && query.error))
  const error = computed(() => listError.value ?? failed.value[0]?.error.value?.message ?? failedActivity.value[0]?.error?.message ?? null)
  async function load() {
    await Promise.all([...failed.value, ...failedActivity.value].map(query => query.refetch()))
  }

  const count = (status: Task['status']) => tasks.value.filter(t => t.status === status).length
  const needsYou = computed(() => projectNeedsYou(inbox.value, project.value?.id))
  const weekAgo = Date.now() - 7 * 86_400_000
  const mergedThisWeek = computed(() => tasks.value.filter((t) => {
    const at = completedAt(t)
    return isTaskDone(t) && at !== null && new Date(at).getTime() > weekAgo
  }))
  const firstPass = computed(() => {
    const merged = tasks.value.filter(t => t.status === 'merged')
    if (merged.length === 0) return null
    return Math.round(100 * merged.filter(t => t.reviewRounds === 0).length / merged.length)
  })
  const waitingOnDependency = computed(() => tasks.value.filter(t => t.status === 'ready' && (t.waitingOnDeliveries.length > 0 || t.dependsOn.some(ref => !tasks.value.some(x => x.ref === ref && isTaskDone(x))))).length)
  // The agents of the active runs, e.g. "Atlas working" or "Atlas and Bolt
  // reviewing"; tasks aren't assigned ahead of time (D15)
  const activeAgents = (role: 'developer' | 'reviewer') => {
    const names = [...new Set(runs.value.filter(r => r.role === role).map(r => r.agentName))]
    return names.length === 0 ? null : names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  }
  const developer = computed(() => activeAgents('developer'))
  const reviewer = computed(() => activeAgents('reviewer'))
  const pmName = computed(() => shell.agents.find(a => a.role === 'pm')?.name ?? 'the PM')
  const deliveries = computed(() => {
    const groups = new Map<string, { id: string, title: string, merged: number, total: number, delivery?: Delivery }>()
    const list = deliveryList.value
    for (const task of tasks.value) {
      const delivering = list.find(e => e.id === task.parentId && e.branch)
      const id = task.parentTask || delivering ? task.parentId! : 'none'
      const found = list.find(e => e.id === id)
      const group = groups.get(id) ?? { id, title: id === 'none' ? 'On their own' : deliveryTitle(list, id, groups.size), merged: 0, total: 0, delivery: found && deliveryWithLiveCounts(found, tasks.value) }
      group.total++
      if (isTaskDone(task)) group.merged++
      groups.set(id, group)
    }
    for (const delivery of list) {
      if ((delivery.taskId || delivery.branch) && !groups.has(delivery.id)) groups.set(delivery.id, { id: delivery.id, title: delivery.title, merged: 0, total: 0, delivery: deliveryWithLiveCounts(delivery, tasks.value) })
    }
    return [...groups.values()]
  })
  const taskOf = (run: Run) => tasks.value.find(t => t.id === run.taskId)
  const actorName = (entry: AuditEntry) => entry.actor.kind === 'human' ? 'You' : entry.actor.kind === 'agent' ? (entry.actor.role === 'pm' ? shell.agents.find(a => a.role === 'pm')?.name ?? 'PM' : runAgents.value.get(entry.actor.runId) ?? (entry.actor.role === 'developer' ? 'Developer' : entry.actor.role === 'designer' ? 'Designer' : 'Reviewer')) : entry.actor.kind === 'external' ? entry.actor.tokenName : 'Corral'
  const taskRefOf = (entry: AuditEntry) => tasks.value.find(t => t.id === entry.taskId)?.ref ?? ''
  const activityText = (entry: AuditEntry) => {
    const d = entry.detail
    if (entry.action === 'task.transition') return `${String(d.from).replaceAll('_', ' ')} → ${String(d.to).replaceAll('_', ' ')}`
    if (entry.action === 'review.recorded') return String(d.verdict).replaceAll('_', ' ')
    if (entry.action === 'task.claimed') return 'claimed'
    if (entry.action === 'run.ended') return `run ended ${String(d.state)}`
    return entry.action.replace('task.', '').replaceAll('.', ' ')
  }

  return { project, tasks, loading, inboxLoading: inboxState.isPending, inbox, runs, history, error, load, count, needsYou, mergedThisWeek, firstPass, waitingOnDependency, developer, reviewer, pmName, deliveries, taskOf, actorName, taskRefOf, activityText }
}

export type ProjectOverview = ReturnType<typeof useProjectOverview>
