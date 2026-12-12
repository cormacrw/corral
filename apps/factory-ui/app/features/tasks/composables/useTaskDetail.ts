import { computed } from 'vue'
import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { seededTaskQuery, taskCommentsQuery, taskEvidenceQuery, taskHistoryQuery, taskReviewsQuery, type TaskAddress } from '#layers/factory/app/queries/tasks'
import { runsQuery } from '#layers/factory/app/queries/runs'

// Everything the task detail shows, loaded for the task open now
export function useTaskDetail(taskRef: () => string) {
  const shell = useShell()
  const client = useQueryClient()
  const taskResult = useQuery(computed(() => seededTaskQuery(client, taskRef())))
  const task = computed(() => taskResult.data.value ?? null)
  const project = computed(() => shell.projects.find(p => p.id === task.value?.projectId) ?? null)
  const slug = computed(() => project.value?.slug ?? '')
  const { tasks: listed, deliveries } = useProjectLists(slug)
  const projectTasks = computed(() => project.value ? listed.value : [])
  const address = computed((): TaskAddress => ({ slug: slug.value, number: task.value?.number ?? 0, ref: taskRef() }))
  const taskDelivery = computed(() => deliveries.value.find(e => e.id === task.value?.parentId) ?? null)
  // A task delivering alone is top-level, so it shows no parent, and its delivery is its own
  // The parent's delivery a subtask is part of
  const parentDelivery = computed(() => task.value?.parentTask ? taskDelivery.value : null)
  const delivery = computed(() => task.value?.parentTask ? null : taskDelivery.value)

  // Each part of the task is its own query, so an event refetches only its part.
  // Drafts have no activity, comments, history, evidence or reviews yet.
  function side<T>(query: (task: TaskAddress) => T) {
    return computed(() => ({ ...query(address.value), enabled: Boolean(task.value && project.value && task.value.status !== 'draft') }))
  }
  const commentsResult = useQuery(side(taskCommentsQuery))
  const historyResult = useQuery(side(taskHistoryQuery))
  const evidenceResult = useQuery(side(taskEvidenceQuery))
  const reviewsResult = useQuery(side(taskReviewsQuery))
  // The task's runs, so activity names the agent that acted
  const runsResult = useQuery(computed(() => ({ ...runsQuery({ taskId: task.value?.id }), enabled: Boolean(task.value) })))
  const results = [taskResult, commentsResult, historyResult, evidenceResult, reviewsResult, runsResult]
  // A failed background refetch leaves what's cached on screen
  const error = computed(() => results.find(r => r.isLoadingError.value)?.error.value?.message ?? null)
  const retry = () => Promise.all(results.filter(r => r.isLoadingError.value).map(r => r.refetch()))

  return {
    task,
    project,
    slug,
    address,
    parentDelivery,
    delivery,
    projectTasks,
    pending: taskResult.isPending,
    error,
    retry,
    comments: computed(() => commentsResult.data.value ?? []),
    history: computed(() => historyResult.data.value ?? []),
    evidence: computed(() => evidenceResult.data.value ?? []),
    reviews: computed(() => reviewsResult.data.value ?? []),
    runs: computed(() => runsResult.data.value ?? [])
  }
}
