// Opening a task loads TaskDetail; Tiptap/ProseMirror (TaskDescription) loads
// on demand only when the user opens an editor field, not on passive hover.
export const loadTaskDetail = () => import('#layers/factory/app/features/tasks/components/TaskDetail.vue')
export const loadTaskDescription = () => import('#layers/factory/app/features/tasks/components/TaskDescription.vue')

export function preloadTaskChunks(): void {
  loadTaskDetail().catch(() => {
    // Opening it tries again
  })
}
