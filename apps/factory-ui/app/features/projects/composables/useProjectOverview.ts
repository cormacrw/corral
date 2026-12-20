import { completedAt, isTaskDone } from '@corral/core'
import type { AuditEntry, Delivery, Project, Run, Task } from '@corral/contracts'
import { useQueries, useQuery } from '@tanstack/vue-query'
import type { ComputedRef } from 'vue'
import { startOfLocalDay } from '#layers/ui/app/lib/chart'
import { useNow } from '#layers/ui/app/composables/useNow'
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
  const inboxState = useQuery(inboxQuery())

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

  const now = useNow()
  const dayStart = computed(() => startOfLocalDay(now.value))
  const tasksById = computed(() => new Map(tasks.value.map(t => [t.id, t])))
  const count = (status: Task['status']) => tasks.value.filter(t => t.status === status).length
  const needsYou = computed(() => projectNeedsYou(inbox.value, project.value?.id))
  const weekAgo = computed(() => dayStart.value - 6 * 86_400_000)
  const mergedThisWeek = computed(() => tasks.value.filter((t) => {
    const at = completedAt(t)
    return isTaskDone(t) && at !== null && new Date(at).getTime() > weekAgo.value
  }))
  const firstPass = computed(() => {
    const merged = tasks.value.filter(t => t.status === 'merged')
    if (merged.length === 0) return null
    return Math.round(100 * merged.filter(t => t.reviewRounds === 0).length / merged.length)
  })
  const waitingOnDependency = computed(() => {
    const doneRefs = new Set<string>()
    for (const task of tasks.value) {
      if (isTaskDone(task)) doneRefs.add(task.ref)
    }
    return tasks.value.filter(t => t.status === 'ready' && (t.waitingOnDeliveries.length > 0 || t.dependsOn.some(ref => !doneRefs.has(ref)))).length
  })
  // The agents of the active runs, e.g. "Atlas working" or "Atlas and Bolt
  // reviewing"; tasks aren't assigned ahead of time (D15)
  const activeAgents = (role: 'developer' | 'reviewer') => {
    const names = [...new Set(runs.value.filter(r => r.role === role).map(r => r.agentName))]
    return names.length === 0 ? null : names.length === 1 ? names[0]! : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
  }
  const developer = computed(() => activeAgents('developer'))
  const reviewer = computed(() => activeAgents('reviewer'))
  const pmAgentName = computed(() => shell.agents.find(a => a.role === 'pm')?.name ?? null)
  const pmName = computed(() => pmAgentName.value ?? 'the PM')
  const deliveries = computed(() => {
    const list = deliveryList.value
    const byId = new Map(list.map(e => [e.id, e]))
    const tasksByDelivery = new Map<string, Task[]>()
    for (const task of tasks.value) {
      if (!task.parentId) continue
      const bucket = tasksByDelivery.get(task.parentId)
      if (bucket) bucket.push(task)
      else tasksByDelivery.set(task.parentId, [task])
    }
    const groups = new Map<string, { id: string, title: string, merged: number, total: number, delivery?: Delivery }>()
    for (const task of tasks.value) {
      const delivering = task.parentId ? byId.get(task.parentId)?.branch : undefined
      const id = task.parentTask || delivering ? task.parentId! : 'none'
      let group = groups.get(id)
      if (!group) {
        const found = id === 'none' ? undefined : byId.get(id)
        group = { id, title: id === 'none' ? 'On their own' : deliveryTitle(list, id, groups.size), merged: 0, total: 0, delivery: found && deliveryWithLiveCounts(found, tasksByDelivery.get(id) ?? []) }
        groups.set(id, group)
      }
      group.total++
      if (isTaskDone(task)) group.merged++
    }
    for (const delivery of list) {
      if ((delivery.taskId || delivery.branch) && !groups.has(delivery.id)) {
        groups.set(delivery.id, { id: delivery.id, title: delivery.title, merged: 0, total: 0, delivery: deliveryWithLiveCounts(delivery, tasksByDelivery.get(delivery.id) ?? []) })
      }
    }
    return [...groups.values()]
  })
  const taskOf = (run: Run) => run.taskId ? tasksById.value.get(run.taskId) : undefined
  const actorName = (entry: AuditEntry) => entry.actor.kind === 'human' ? 'You' : entry.actor.kind === 'agent' ? (entry.actor.role === 'pm' ? pmAgentName.value ?? 'PM' : entry.agentName ?? runAgents.value.get(entry.actor.runId) ?? (entry.actor.role === 'developer' ? 'Developer' : entry.actor.role === 'designer' ? 'Designer' : 'Reviewer')) : entry.actor.kind === 'external' ? entry.actor.tokenName : 'Corral'
  const taskRefOf = (entry: AuditEntry) => entry.taskId ? tasksById.value.get(entry.taskId)?.ref ?? '' : ''
  const activityText = (entry: AuditEntry) => {
    const d = entry.detail
    if (entry.action === 'task.transition') return `${String(d.from).replaceAll('_', ' ')} → ${String(d.to).replaceAll('_', ' ')}`
    if (entry.action === 'review.recorded') return String(d.verdict).replaceAll('_', ' ')
    if (entry.action === 'task.claimed') return 'claimed'
    if (entry.action === 'run.ended') return entry.actor.kind === 'agent' ? 'finished a run' : `run ended ${String(d.state)}`
    return entry.action.replace('task.', '').replaceAll('.', ' ')
  }

  return { project, tasks, loading, inboxLoading: inboxState.isPending, inbox, runs, history, error, load, count, needsYou, mergedThisWeek, firstPass, waitingOnDependency, developer, reviewer, pmName, deliveries, taskOf, actorName, taskRefOf, activityText }
}

export type ProjectOverview = ReturnType<typeof useProjectOverview>
