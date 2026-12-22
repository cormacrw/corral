import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseDeclaration } from './declaration.ts'

const block = (lines: string[]) => ['# Designer', '', '```corral-catalog', ...lines, '```', '', 'More notes'].join('\n')

describe('parseDeclaration', () => {
  it('reads the three fields and where they were declared', () => {
    const declared = parseDeclaration(block(['stories: src/**/*.stories.ts', 'command: pnpm --filter web catalog', 'folder: apps/web/dist/catalog']), 'CLAUDE.md')
    expect(declared).toEqual({ stories: 'src/**/*.stories.ts', command: 'pnpm --filter web catalog', folder: 'apps/web/dist/catalog', declaredIn: 'CLAUDE.md' })
  })

  it('is not a declaration without the block, with a field missing or with a folder outside the repository', () => {
    expect(parseDeclaration('command: pnpm catalog\nfolder: dist\nstories: src', 'CLAUDE.md')).toBeNull()
    expect(parseDeclaration(block(['stories: src/**/*.stories.ts', 'command: pnpm catalog']), 'CLAUDE.md')).toBeNull()
    expect(parseDeclaration(block(['stories: src/**/*.stories.ts', 'command: pnpm catalog', 'folder: ../elsewhere']), 'CLAUDE.md')).toBeNull()
  })

  it('reads Corral\'s own declaration from its designer.md', () => {
    const file = '.corral/agents/designer.md'
    const declared = parseDeclaration(readFileSync(resolve(import.meta.dirname, '../../..', file), 'utf8'), file)
    expect(declared).toEqual({
      stories: '{apps/factory-ui,packages/frontend/ui}/app/**/*.stories.ts',
      command: 'pnpm --filter @corral/web-ui catalog',
      folder: 'apps/web-ui/catalog-dist',
      declaredIn: file
    })
  })
})
