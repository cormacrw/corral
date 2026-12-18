import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export async function exists(path: string): Promise<boolean> {
  return stat(path).then(() => true, () => false)
}

// A file's text, or null when there is no such file. Any other failure is
// raised: an unreadable file must not pass for a missing one.
export async function readIfExists(path: string): Promise<string | null> {
  return readFile(path, 'utf8').catch((error: unknown) => {
    const code = (error as NodeJS.ErrnoException).code
    if (code === 'ENOENT' || code === 'ENOTDIR') return null
    throw new Error(`Could not read ${path}: ${errorText(error)}`, { cause: error })
  })
}

// A project's top-level instruction files, for a CLI that doesn't read them
// itself, and the most of them an agent's instructions carry
export const PROJECT_DOC_FILES = ['CORRAL.md', '.corral/CORRAL.md', 'CLAUDE.md']
export const MAX_BRIEF_CHARS = 20_000

// A CLI that reads one of `selfRead` (e.g. AGENTS.md) from cwd needs nothing
// more. Otherwise the project docs it won't read go in its instructions, as
// Claude would read them.
export async function withProjectDocs(cwd: string, systemPrompt: string, selfRead: readonly string[]): Promise<string> {
  for (const name of selfRead) if (await exists(join(cwd, name))) return systemPrompt
  const parts = [systemPrompt]
  for (const name of PROJECT_DOC_FILES) {
    const text = (await readIfExists(join(cwd, name)))?.trim()
    if (!text) continue
    const body = text.length > MAX_BRIEF_CHARS ? `${text.slice(0, MAX_BRIEF_CHARS)}\n\n[Truncated: read ${name} for the rest.]` : text
    // The PM's project brief may already carry it (full or truncated)
    if (systemPrompt.includes(text) || systemPrompt.includes(body)) continue
    parts.push(`## ${name} (project instructions)\n\n${body}`)
  }
  return parts.join('\n\n')
}
