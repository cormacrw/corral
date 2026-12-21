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
})
