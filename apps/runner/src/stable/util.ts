import { readFile, stat } from 'node:fs/promises'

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
