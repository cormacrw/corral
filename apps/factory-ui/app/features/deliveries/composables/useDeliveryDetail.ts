import { errorText } from '@corral/core'
import { taskNumber, deliveryWithLiveCounts } from '#layers/factory/app/utils/labels'
import { useMutation, useQuery } from '@tanstack/vue-query'
import type { PatchDeliveryInput } from '@corral/contracts'
import { useSavedNote } from '#layers/factory/app/composables/useSavedNote'
import { deliveryActivityQuery, deliveryQuery, patchDelivery } from '#layers/factory/app/queries/deliveries'
import { taskHistoryQuery } from '#layers/factory/app/queries/tasks'

// A delivery and what its screen needs around it: its project and parent task, the
// deliveries it relates to, the activity feed, and saving an edit.
export function useDeliveryDetail(parentId: () => string) {
  const shell = useShell()
  const toast = useToast()
  const patchMutation = useMutation(patchDelivery)
  const deliveryResult = useQuery(computed(() => deliveryQuery(parentId())))
  const activityResult = useQuery(computed(() => deliveryActivityQuery(parentId())))
  const delivery = computed(() => deliveryResult.data.value ?? null)
  // A failed background refetch leaves what's cached on screen
  const error = computed(() => deliveryResult.isLoadingError.value ? deliveryResult.error.value?.message ?? null : null)
  const project = computed(() => shell.projects.find(p => p.id === delivery.value?.projectId) ?? null)
  const parent = computed(() => {
    const ref = delivery.value?.taskRef
    return ref && project.value ? { slug: project.value.slug, number: taskNumber(ref), ref } : null
  })

  // The delivery record's history with the parent task's own
  const parentHistory = useQuery(computed(() => ({
    ...taskHistoryQuery(parent.value ?? { slug: '', number: Number.NaN, ref: '' }),
    enabled: parent.value !== null
  })))
  const activity = computed(() => [...activityResult.data.value ?? [], ...parentHistory.data.value ?? []].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))

  const { tasks: projectTasks, deliveries: deliveryList } = useProjectLists(() => project.value?.slug ?? '')
  // Task events update the shared task list, not the delivery's aggregate counts.
  // Grouped once, so each delivery counts only its own tasks
  const related = computed(() => {
    const byParent = new Map<string, typeof projectTasks.value>()
    for (const task of projectTasks.value) {
      if (!task.parentId) continue
      const list = byParent.get(task.parentId)
      if (list) list.push(task)
      else byParent.set(task.parentId, [task])
    }
    return deliveryList.value.map(e => deliveryWithLiveCounts(e, byParent.get(e.id) ?? []))
  })
  const prerequisites = computed(() => related.value.filter(e => delivery.value?.dependsOn.includes(e.id)))
  const blockedDeliveries = computed(() => related.value.filter(e => delivery.value?.blocks.includes(e.id)))
  const waiting = computed(() => prerequisites.value.filter(e => e.mergedCount < e.taskCount))
  const choices = computed(() => related.value.filter(e => e.id !== delivery.value?.id && !delivery.value?.dependsOn.includes(e.id)).map(e => ({ label: e.title, value: e.id })))

  const { saved, flash: flashSaved } = useSavedNote()
  // Resolves false when not saved, so an edit in progress stays open
  async function patch(input: PatchDeliveryInput): Promise<boolean> {
    if (!delivery.value) return false
    try {
      await patchMutation.mutateAsync({ id: delivery.value.id, input })
      flashSaved()
      return true
    } catch (e) {
      toast.add({ title: 'Not saved', description: errorText(e), color: 'error' })
      return false
    }
  }

  return { deliveryResult, activityResult, delivery, error, project, parent, activity, prerequisites, blockedDeliveries, waiting, choices, saved, patch }
}
