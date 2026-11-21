import { describe, expect, it } from 'vitest'
import { moduleFor, sortModules, type AppModule } from './modules'

const factory: AppModule = { id: 'factory', label: 'Factory', icon: 'i-hugeicons-factory-01', to: '/home', match: '/', order: 0 }
const stable: AppModule = { id: 'stable', label: 'Stable', icon: 'i-hugeicons-barns', to: '/stable', match: '/stable', order: 10 }
const docs: AppModule = { id: 'docs', label: 'Docs', icon: 'i-hugeicons-book-02', to: '/docs', match: '/docs', order: 20 }

describe('modules', () => {
  it('lists modules by their order, whichever layer registered first', () => {
    expect(sortModules([docs, stable, factory]).map(m => m.id)).toEqual(['factory', 'stable', 'docs'])
  })

  it('gives a path to the module with the longest matching prefix', () => {
    const modules = [factory, stable, docs]
    expect(moduleFor('/', modules)?.id).toBe('factory')
    expect(moduleFor('/projects/corral/board', modules)?.id).toBe('factory')
    expect(moduleFor('/stable', modules)?.id).toBe('stable')
    expect(moduleFor('/stable/machines/x', modules)?.id).toBe('stable')
    expect(moduleFor('/docs', modules)?.id).toBe('docs')
  })

  it('matches whole path segments only', () => {
    expect(moduleFor('/stables', [factory, stable])?.id).toBe('factory')
  })

  it('has no module for a path nobody claims', () => {
    expect(moduleFor('/stable', [docs])).toBeUndefined()
  })
})
