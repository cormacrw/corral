import type { Task } from '@corral/contracts'
import { isTaskDone } from '@corral/core'

// Use the entire project list, before Board filters or the merged window. Lists
// leave out Drafts, so a dependency that isn't listed is one the scheduler still
// waits on: it comes back as a bare ref in `unlisted`.
export function taskBlockers(task: Pick<Task, 'status' | 'dependsOn' | 'waitingOnEpics'>, tasks: Task[]) {
  if (task.status !== 'ready') return { tasks: [], unlisted: [], epics: [] }
  if (!task.dependsOn.length) return { tasks: [], unlisted: [], epics: task.waitingOnEpics }
  const wanted = new Set(task.dependsOn)
  const byRef = new Map<string, Task>()
  for (const candidate of tasks) {
    if (wanted.has(candidate.ref)) byRef.set(candidate.ref, candidate)
  }
  const blocking: Task[] = []
  const unlisted: string[] = []
  for (const ref of task.dependsOn) {
    const found = byRef.get(ref)
    if (!found) unlisted.push(ref)
    else if (!isTaskDone(found)) blocking.push(found)
  }
  return { tasks: blocking, unlisted, epics: task.waitingOnEpics }
}
