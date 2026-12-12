import { describe, expect, it } from 'vitest'
import { checkDeliveryDependencies, type DeliveryDependencyTask } from './delivery-dependencies.ts'

const titles = new Map([['a', 'Foundation'], ['b', 'Application'], ['c', 'Release']])
const task = (id: string, parentId: string | null, dependsOn: string[] = []): DeliveryDependencyTask => ({ type: 'task', id, parentId, dependsOn, status: 'ready' })

describe('delivery dependency validation', () => {
  it('names deliveries in cycles and self dependencies', () => {
    expect(checkDeliveryDependencies(new Map([['a', ['b']], ['b', ['a']]]), [], titles))
      .toContainEqual(expect.objectContaining({ deliveries: ['Foundation', 'Application', 'Foundation'] }))
    expect(checkDeliveryDependencies(new Map([['a', ['a']]]), [], titles)[0]?.deliveries).toEqual(['Foundation'])
  })

  it('rejects mixed task and delivery deadlocks, including indirect task paths', () => {
    const graph = new Map([['a', []], ['b', ['a']], ['c', []]])
    for (const tasks of [
      [task('one', 'a', ['two']), task('two', 'b')],
      [task('one', 'a', ['middle']), task('middle', null, ['two']), task('two', 'b')]
    ]) {
      const [problem] = checkDeliveryDependencies(graph, tasks, titles)
      expect(problem?.code).toBe('delivery_task_deadlock')
      expect(problem?.deliveries).toEqual(expect.arrayContaining(['Foundation', 'Application']))
    }
  })

  it('allows task edges between deliveries when the actual wait graph has no cycle', () => {
    expect(checkDeliveryDependencies(new Map([['a', []], ['b', []]]), [
      task('a1', 'a', ['b1']), task('b1', 'b'), task('b2', 'b', ['a2']), task('a2', 'a')
    ])).toEqual([])
  })

  it('ignores deleted and merged tasks and excludes Draft and Backlog from completion', () => {
    const graph = new Map([['a', []], ['b', ['a']]])
    for (const override of [{ status: 'draft' }, { status: 'backlog' }, { status: 'merged' }, { type: 'design', status: 'approved' }, { deleted: true }] as const) {
      expect(checkDeliveryDependencies(graph, [{ ...task('one', 'a', ['two']), ...override }, task('two', 'b')])).toEqual([])
    }
    expect(checkDeliveryDependencies(graph, [task('two', 'b')])).toEqual([])
  })
})
