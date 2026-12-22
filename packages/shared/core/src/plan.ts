import { checkDeliveryDependencies, type DeliveryDependencyProblem, type DeliveryDependencyTask } from './delivery-dependencies.ts'
import { checkDependencies, type DependencyProblem } from './dependencies.ts'
import type { DesignVersionStatus } from './design.ts'
import type { ReviewMode } from './project.ts'
import { checkDefinitionOfReady, type ReadyProblem } from './ready.ts'
import { isNotStarted, type TaskStatus } from './status.ts'
import { TASK_REF_PATTERN, type TaskPriority, type TaskType } from './task.ts'

// A plan version's lifecycle (design/plan.md)
export const PLAN_STATUSES = ['proposed', 'approved', 'superseded', 'discarded'] as const
export type PlanStatus = typeof PLAN_STATUSES[number]

// What the PM proposes with `propose_plan` (D9). Keys are the PM's own
// handles for deliveries and tasks inside one plan, so dependencies and
// revisions can refer to them before anything exists.
interface ProposedDelivery {
  key: string
  title: string
  summary: string
  dependsOn?: string[] | undefined
  // How its tasks reach the target branch (D27); the project's default
  // when left out
  reviewMode?: ReviewMode | undefined
  // An existing parent, or the task to make one (D31)
  ref?: string | undefined
  // Proposed as a parent, which needs two or more sub-tasks; `deliveries` from an
  // older runner may hold one
  asParent?: boolean | undefined
}

export interface PlanTaskContent {
  title: string
  // Markdown: a short summary for people
  description: string
  // Markdown: the approach for agents. Left out or empty, the task has none,
  // so a revision clears a plan it leaves out, as it does the description.
  implementationPlan?: string | undefined
  type: TaskType
  priority: TaskPriority
  humanReview: boolean
  acceptanceCriteria: (string | { text: string, checkedByHuman?: boolean | undefined })[]
}

export interface ProposedTask extends PlanTaskContent {
  key: string
  // The ref of an existing task this one revises (e.g. COR-4), instead of
  // creating a new one
  ref?: string | undefined
  // The key of the delivery it belongs to, or its existing id when reconstructing
  // edited Drafts for approval
  delivery?: string | undefined
  dependsOn: string[]
  // The approved design version this task builds, and the screens (ids
  // from its design.md) it covers (D20)
  design?: DesignPin | undefined
}

// A build task builds either a design task's approved version and some of
// its screens (D20), or a Design session's frozen component version and
// some of the components and stories it covers (D41)
export type DesignPin = DesignTaskPin | SessionDesignPin

export interface DesignTaskPin {
  // The design task, e.g. COR-70
  taskRef: string
  version: number
  screens: string[]
}

export interface SessionDesignPin {
  // The Design session it was sent from
  sessionId: string
  version: number
  components: { componentId: string, storyIds: string[] }[]
}

export function isSessionPin(pin: DesignPin): pin is SessionDesignPin {
  return 'sessionId' in pin
}

export interface ProposedPlan {
  title: string
  summary: string
  deliveries: ProposedDelivery[]
  tasks: ProposedTask[]
}

type PlanProblem =
  | DeliveryDependencyProblem
  | { code: 'no_tasks' }
  | { code: 'duplicate_delivery_key', key: string }
  | { code: 'missing_delivery_title', key: string }
  | { code: 'empty_delivery', key: string }
  | { code: 'unknown_delivery', key: string, delivery: string }
  | { code: 'duplicate_key', key: string }
  | { code: 'key_shaped_like_ref', key: string, message: string }
  | { code: ReadyProblem, key: string }
  | { code: 'dependency', problem: DependencyProblem }
  | { code: 'duplicate_ref', key: string, ref: string }
  | { code: 'unknown_ref', key: string, ref: string, message: string }
  | { code: 'deleted_ref', key: string, ref: string, message: string }
  | { code: 'ref_in_other_project', key: string, ref: string, project: string, message: string }
  | { code: 'ref_not_revisable', key: string, ref: string, status: TaskStatus, message: string }
  | { code: 'design_not_found', key: string, design: string, message: string }
  | { code: 'design_not_approved', key: string, design: string, status: DesignVersionStatus, message: string }
  | { code: 'design_without_screens', key: string, design: string, message: string }
  | { code: 'design_not_covered', key: string, design: string, message: string }

// What an existing task's ref points at, looked up by the server before
// checkPlan runs. `pickedUp` means it holds a lease or has had a run.
export type PlanRef =
  | { kind: 'task', status: TaskStatus, pickedUp: boolean }
  | { kind: 'unknown' }
  | { kind: 'deleted' }
  | { kind: 'other_project', project: string }

// What a design pin points at, looked up by the server before checkPlan
// runs. Keyed by designPinKey.
export type DesignPinTarget =
  | { kind: 'version', status: DesignVersionStatus }
  | { kind: 'not_design', status: TaskStatus }
  // A session's version and the components and stories it covers (D41)
  | { kind: 'session_version', covers: { componentId: string, storyIds: string[] }[] }
  | { kind: 'unknown' }

export function designPinKey(pin: Pick<DesignTaskPin, 'taskRef' | 'version'> | Pick<SessionDesignPin, 'sessionId' | 'version'>): string {
  return 'sessionId' in pin ? `session ${pin.sessionId}@v${pin.version}` : `${pin.taskRef.toUpperCase()}@v${pin.version}`
}

// Identity maps match proposed keys to rows reused by a revision.
export interface PlanDependencyContext {
  deliveries: ReadonlyMap<string, readonly string[]>
  titles: ReadonlyMap<string, string>
  tasks: readonly DeliveryDependencyTask[]
  parentIds: ReadonlyMap<string, string>
  taskIds: ReadonlyMap<string, string>
  refIds: ReadonlyMap<string, string>
}

// D9: a plan is saved only if the dependencies form a DAG and every task
// has acceptance criteria. Returns every problem, so the PM can fix them all.
// `refs` holds every existing-task ref the plan names, in `ref` or
// `dependsOn`; a task may revise only a Backlog task, an unclaimed Ready task
// or a Draft, but may depend on any task in the project. `designs` holds
// every design pin's target by designPinKey; a task may pin only an approved
// version (D20).
export function checkPlan(plan: ProposedPlan, refs: ReadonlyMap<string, PlanRef> = new Map(), designs: ReadonlyMap<string, DesignPinTarget> = new Map(), context?: PlanDependencyContext): PlanProblem[] {
  const problems: PlanProblem[] = []
  const normalizedRefs = caseInsensitiveRefs(refs)
  if (plan.tasks.length === 0) return [{ code: 'no_tasks' }]
  const deliveryKeys = new Set<string>()
  for (const delivery of plan.deliveries) {
    if (deliveryKeys.has(delivery.key)) problems.push({ code: 'duplicate_delivery_key', key: delivery.key })
    deliveryKeys.add(delivery.key)
    if (!delivery.title.trim()) problems.push({ code: 'missing_delivery_title', key: delivery.key })
    if (!plan.tasks.some(t => t.delivery === delivery.key)) problems.push({ code: 'empty_delivery', key: delivery.key })
  }
  const seen = new Set<string>()
  for (const task of plan.tasks) {
    if (task.delivery && !deliveryKeys.has(task.delivery)) problems.push({ code: 'unknown_delivery', key: task.key, delivery: task.delivery })
    if (seen.has(task.key)) problems.push({ code: 'duplicate_key', key: task.key })
    seen.add(task.key)
    if (TASK_REF_PATTERN.test(task.key)) problems.push({
      code: 'key_shaped_like_ref', key: task.key,
      message: `Task key "${task.key}" looks like a task ref. Choose a key such as "task-setup" so dependencies on existing tasks stay unambiguous.`
    })
    for (const code of checkDefinitionOfReady({ ...task, acceptanceCriteria: task.acceptanceCriteria.map(c => typeof c === 'string' ? c : c.text) })) problems.push({ code, key: task.key })
    if (task.ref) {
      const problem = revisionProblem(task.key, task.ref, normalizedRefs.get(task.ref.toUpperCase()) ?? { kind: 'unknown' })
      if (problem) problems.push(problem)
      if (plan.tasks.some(t => t !== task && t.ref?.toUpperCase() === task.ref!.toUpperCase()) && !problems.some(p => p.code === 'duplicate_ref' && p.ref.toUpperCase() === task.ref!.toUpperCase())) {
        problems.push({ code: 'duplicate_ref', key: task.key, ref: task.ref })
      }
    }
    if (task.design) {
      const problem = designProblem(task.key, task.design, designs.get(designPinKey(task.design)) ?? { kind: 'unknown' })
      if (problem) problems.push(problem)
    }
  }
  // A dependency names a key in the plan, the ref of a task the plan
  // revises (the same node), or any other existing task (outside the graph)
  const keyOfRef = new Map(plan.tasks.filter(t => t.ref).map(t => [t.ref!.toUpperCase(), t.key]))
  const keys = new Set(plan.tasks.map(t => t.key))
  const graph = new Map(plan.tasks.map(t => [t.key, t.dependsOn.flatMap((dep) => {
    if (keys.has(dep)) return [dep]
    const key = keyOfRef.get(dep.toUpperCase())
    if (key) return [key]
    const found = normalizedRefs.get(dep.toUpperCase())
    if (!found) return [dep]
    const problem = refProblem(t.key, dep, found, false)
    if (problem) problems.push(problem)
    return []
  })]))
  for (const problem of checkDependencies(graph)) problems.push({ code: 'dependency', problem })
  const taskCycle = problems.some(p => p.code === 'dependency' && p.problem.code === 'cycle')
  problems.push(...checkPlanDeliveryDependencies(plan, context).filter(p => !taskCycle || p.code !== 'delivery_task_deadlock'))
  return problems
}

// Overlay the proposal on the complete project graph. Approval uses this
// separately because Drafts may have been edited directly since proposing.
export function checkPlanDeliveryDependencies(plan: ProposedPlan, context?: PlanDependencyContext): DeliveryDependencyProblem[] {
  const refIds = caseInsensitiveRefs(context?.refIds ?? new Map<string, string>())
  const deliveryKeys = new Set(plan.deliveries.map(e => e.key))
  const parentId = (key: string) => context?.parentIds.get(key) ?? (deliveryKeys.has(key) ? `plan-delivery:${key}` : key)
  const taskId = (task: ProposedTask) => (task.ref ? refIds.get(task.ref.toUpperCase()) : undefined) ?? context?.taskIds.get(task.key) ?? `plan-task:${task.key}`
  const deliveryGraph = new Map(context?.deliveries)
  const titles = new Map(context?.titles)
  for (const delivery of plan.deliveries) {
    titles.set(parentId(delivery.key), delivery.title)
    deliveryGraph.set(parentId(delivery.key), (delivery.dependsOn ?? []).map(dep => deliveryKeys.has(dep) ? parentId(dep) : dep))
  }
  const proposedIds = new Map(plan.tasks.map(t => [t.key, taskId(t)]))
  const proposedRefs = new Map(plan.tasks.filter(t => t.ref).map(t => [t.ref!.toUpperCase(), taskId(t)]))
  const effectiveTasks = new Map((context?.tasks ?? []).map(t => [t.id, t]))
  for (const task of plan.tasks) {
    const id = taskId(task)
    effectiveTasks.set(id, {
      id, type: task.type, parentId: task.delivery ? parentId(task.delivery) : null,
      // Validate as board work even though proposed tasks are stored as Drafts.
      status: 'ready',
      dependsOn: task.dependsOn.map(dep => proposedIds.get(dep) ?? proposedRefs.get(dep.toUpperCase()) ?? refIds.get(dep.toUpperCase()) ?? dep)
    })
  }
  return checkDeliveryDependencies(deliveryGraph, [...effectiveTasks.values()], titles).filter(p => p.code !== 'delivery_task_deadlock' || p.deliveries.length > 0)
}

// Core callers need not pre-normalize either map keys or proposed refs.
function caseInsensitiveRefs<T>(refs: ReadonlyMap<string, T>): Map<string, T> {
  return new Map([...refs].map(([ref, target]) => [ref.toUpperCase(), target]))
}

// Why a plan can't revise what `ref` points at, if so. Approval asks again,
// since the task may have moved on since the plan was proposed.
export function revisionProblem(key: string, ref: string, found: PlanRef): PlanProblem | null {
  return refProblem(key, ref, found, true)
}

function refProblem(key: string, ref: string, found: PlanRef, revising: boolean): PlanProblem | null {
  switch (found.kind) {
    case 'unknown':
      return { code: 'unknown_ref', key, ref, message: `There is no task ${ref} in this project. Check the ref with list_tasks.` }
    case 'deleted':
      return { code: 'deleted_ref', key, ref, message: `${ref} was deleted. ${revising ? 'Leave out its ref to propose it as a new task.' : 'Remove it from dependsOn.'}` }
    case 'other_project':
      return { code: 'ref_in_other_project', key, ref, project: found.project, message: `${ref} belongs to the project "${found.project}", not this one.` }
    case 'task':
      if (!revising) return null
      if (found.status === 'ready' && found.pickedUp) return { code: 'ref_not_revisable', key, ref, status: found.status, message: `${ref} has already been picked up, so a plan can't revise it. Use update_task to edit it directly, or depend on it instead.` }
      if (isNotStarted(found.status)) return null
      return { code: 'ref_not_revisable', key, ref, status: found.status, message: `${ref} is ${found.status}; only Backlog and unclaimed Ready tasks can be revised by a plan. Leave out its ref to propose a new task, or depend on it instead.` }
  }
}

function designProblem(key: string, pin: DesignPin, found: DesignPinTarget): PlanProblem | null {
  const design = designPinKey(pin).replace('@', ' ')
  if (isSessionPin(pin)) return sessionPinProblem(key, design, pin, found)
  switch (found.kind) {
    case 'session_version':
    case 'unknown':
      return { code: 'design_not_found', key, design, message: `There is no design ${design} in this project. Check the version with get_design.` }
    case 'not_design':
      return { code: 'design_not_found', key, design, message: `${pin.taskRef} isn't a design task, so it has no versions to pin.` }
    case 'version':
      if (found.status !== 'approved') return { code: 'design_not_approved', key, design, status: found.status, message: `Design ${design} is ${found.status}; pin only the approved version.` }
      if (pin.screens.length === 0 || pin.screens.some(s => !s.trim())) return { code: 'design_without_screens', key, design, message: 'List the screen ids (from design.md) the task covers.' }
      return null
  }
}

// A session pin names only components and stories its version covers (D41)
function sessionPinProblem(key: string, design: string, pin: SessionDesignPin, found: DesignPinTarget): PlanProblem | null {
  if (found.kind !== 'session_version') return { code: 'design_not_found', key, design, message: `There is no ${design} in this project. Check the session and version with get_design.` }
  if (pin.components.length === 0 || pin.components.some(c => c.storyIds.length === 0)) {
    return { code: 'design_without_screens', key, design, message: 'List the components and, for each, the story ids (from design.md) the task covers.' }
  }
  const missing: string[] = []
  for (const c of pin.components) {
    const covered = found.covers.find(x => x.componentId === c.componentId)
    if (!covered) {
      missing.push(c.componentId)
      continue
    }
    for (const story of c.storyIds) if (!covered.storyIds.includes(story)) missing.push(`${c.componentId}/${story}`)
  }
  if (!missing.length) return null
  const covers = found.covers.map(c => c.storyIds.map(s => `${c.componentId}/${s}`).join(', ')).join(', ')
  return { code: 'design_not_covered', key, design, message: `${design} doesn't cover ${missing.join(', ')}. It covers: ${covers}.` }
}

// Approving a plan puts its Drafts on the board (Ready) or in the Backlog
export const PLAN_APPROVAL_TARGETS = ['ready', 'backlog'] as const satisfies readonly TaskStatus[]
export type PlanApprovalTarget = typeof PLAN_APPROVAL_TARGETS[number]

export const PLAN_CHANGES = ['added', 'changed', 'unchanged', 'removed'] as const
export type PlanChange = typeof PLAN_CHANGES[number]

// Where an approved plan's tasks are, not where they were sent: a revised
// Ready task stays in Ready even when the plan goes to the Backlog
export function approvedPlanSummary(tasks: readonly { change: PlanChange, status: string | null }[]): string {
  const kept = tasks.filter(t => t.change !== 'removed' && t.status)
  const backlog = kept.filter(t => t.status === 'backlog').length
  const board = kept.length - backlog
  const count = (n: number) => `${n} task${n === 1 ? '' : 's'}`
  if (backlog === 0) return `${count(board)} on the board`
  return board === 0 ? `${count(backlog)} in the Backlog` : `${count(backlog)} in the Backlog, ${board} on the board`
}

// How a revised plan differs from the previous version, by key (design/plan.md)
export function diffPlans(previous: readonly ProposedTask[], next: readonly ProposedTask[]): { key: string, change: PlanChange }[] {
  const before = new Map(previous.map(t => [t.key, t]))
  const result: { key: string, change: PlanChange }[] = next.map((task) => {
    const old = before.get(task.key)
    if (!old) return { key: task.key, change: 'added' }
    return { key: task.key, change: sameTask(old, task) ? 'unchanged' : 'changed' }
  })
  for (const task of previous) {
    if (!next.some(t => t.key === task.key)) result.push({ key: task.key, change: 'removed' })
  }
  return result
}

// Required even for optional fields: extending ProposedTask must add an equality
// rule here. Keys are compared too, though diffPlans uses them for identity.
const taskComparisons: { [K in keyof ProposedTask]-?: (a: ProposedTask, b: ProposedTask) => boolean } = {
  key: (a, b) => a.key === b.key,
  ref: (a, b) => a.ref?.toUpperCase() === b.ref?.toUpperCase(),
  delivery: (a, b) => (a.delivery || undefined) === (b.delivery || undefined),
  title: (a, b) => a.title === b.title,
  description: (a, b) => a.description === b.description,
  implementationPlan: (a, b) => (a.implementationPlan ?? '') === (b.implementationPlan ?? ''),
  type: (a, b) => a.type === b.type,
  priority: (a, b) => a.priority === b.priority,
  humanReview: (a, b) => a.humanReview === b.humanReview,
  acceptanceCriteria: (a, b) => a.acceptanceCriteria.length === b.acceptanceCriteria.length && a.acceptanceCriteria.every((c, i) => {
    const left = typeof c === 'string' ? { text: c, checkedByHuman: false } : { text: c.text, checkedByHuman: Boolean(c.checkedByHuman) }
    const other = b.acceptanceCriteria[i]!
    const right = typeof other === 'string' ? { text: other, checkedByHuman: false } : { text: other.text, checkedByHuman: Boolean(other.checkedByHuman) }
    return left.text === right.text && left.checkedByHuman === right.checkedByHuman
  }),
  dependsOn: (a, b) => sameMembers(a.dependsOn, b.dependsOn),
  design: (a, b) => samePin(a.design, b.design)
}

function sameTask(a: ProposedTask, b: ProposedTask): boolean {
  return Object.values(taskComparisons).every(compare => compare(a, b))
}

// Dependencies and screens are unordered multisets: preserve duplicate counts
// so edits to duplicate entries remain visible, while reordering is a no-op.
function sameMembers(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false
  const sortedA = [...a].sort()
  const sortedB = [...b].sort()
  return sortedA.every((value, i) => value === sortedB[i])
}

function samePin(a: DesignPin | undefined, b: DesignPin | undefined): boolean {
  if (!a || !b) return !a && !b
  if (designPinKey(a) !== designPinKey(b)) return false
  if (isSessionPin(a) || isSessionPin(b)) return isSessionPin(a) && isSessionPin(b) && sameMembers(storiesOf(a), storiesOf(b))
  return sameMembers(a.screens, b.screens)
}

const storiesOf = (pin: SessionDesignPin) => pin.components.flatMap(c => c.storyIds.map(s => `${c.componentId}/${s}`))
