import { designDeclarationSchema, type DesignDeclaration } from '@corral/contracts'

// Where a project may declare its catalog build, first match wins (D41)
export const DECLARATION_FILES = ['.corral/agents/designer.md', 'CLAUDE.md', 'CORRAL.md']

// A project declares its catalog in a fenced block of its docs:
//
//   ```corral-catalog
//   stories: apps/**/*.stories.ts
//   command: pnpm --filter web catalog
//   folder: apps/web-ui/.output/catalog
//   ```
//
// Not declared, not guessed (D41): anything short of all three valid fields
// is no declaration.
export function parseDeclaration(text: string, declaredIn: string): DesignDeclaration | null {
  const block = /^```corral-catalog[ \t]*\r?\n([\s\S]*?)^```/m.exec(text)
  if (!block) return null
  const fields: Record<string, string> = {}
  for (const line of block[1]!.split(/\r?\n/)) {
    const match = /^\s*(stories|command|folder)\s*:\s*(.+?)\s*$/.exec(line)
    if (match) fields[match[1]!] = match[2]!
  }
  const parsed = designDeclarationSchema.safeParse({ ...fields, declaredIn })
  return parsed.success ? parsed.data : null
}
