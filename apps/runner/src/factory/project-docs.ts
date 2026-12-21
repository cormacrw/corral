import { DEFAULT_ROLE_INSTRUCTIONS } from '@corral/contracts'
import type { AgentRole } from '@corral/core'
import { readdir, stat } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { MAX_BRIEF_CHARS, PROJECT_DOC_FILES } from '../stable/util.ts'
import { readIfExists } from './layout.ts'

export { MAX_BRIEF_CHARS, PROJECT_DOC_FILES }

// What the runner reads from a project's checkout for an agent's system prompt

// Role instructions live in the repo so each project can set its own rules
// (D13); the built-in text applies when the file is missing
export async function readRoleInstructions(worktree: string, role: AgentRole): Promise<string> {
  const text = await readIfExists(join(worktree, '.corral', 'agents', `${role}.md`))
  return text?.trim() || DEFAULT_ROLE_INSTRUCTIONS[role]
}

// A project may keep notes in .corral/wiki/. Corral's own repository doesn't
// (D38), so a checkout without the folder gets no mention of one.
async function readWiki(worktree: string): Promise<{ exists: boolean, pages: string[] }> {
  const wiki = join(worktree, '.corral', 'wiki')
  try {
    const entries = await readdir(wiki, { recursive: true, withFileTypes: true })
    return {
      exists: true,
      pages: entries
        .filter(entry => entry.isFile())
        .map(entry => relative(wiki, join(entry.parentPath, entry.name)).split(sep).join('/'))
        .sort()
    }
  } catch {
    return { exists: false, pages: [] }
  }
}

// Always includes worktree status, even when no project docs exist. The wiki
// is named only when the checkout has one.
export async function readProjectBrief(worktree: string): Promise<string> {
  let doc: { name: string, text: string } | null = null
  for (const name of PROJECT_DOC_FILES) {
    const text = await readIfExists(join(worktree, name))
    if (text?.trim()) {
      doc = { name: name.split(sep).join('/'), text: text.trim() }
      break
    }
  }
  const [wiki, hasDependencies] = await Promise.all([
    readWiki(worktree),
    stat(join(worktree, 'node_modules')).then(s => s.isDirectory(), () => false)
  ])
  const { exists: hasWiki, pages } = wiki

  const parts: string[] = []
  if (doc) parts.push(`### ${doc.name}`, '', doc.text, '')
  if (pages.length > 0) parts.push('### Wiki pages in .corral/wiki/', '', ...pages.map(page => `- ${page}`), '')
  let body = parts.join('\n').trim()
  if (body.length > MAX_BRIEF_CHARS) {
    body = `${body.slice(0, MAX_BRIEF_CHARS)}\n\n[Brief truncated: it is longer than ${MAX_BRIEF_CHARS.toLocaleString('en')} characters. Read ${doc ? doc.name : 'the files above'} for the rest if you need it.]`
  }
  const listed = [doc?.name, pages.length > 0 ? 'the .corral/wiki/ file list' : null].filter(Boolean).join(' and ')
  return [
    '## Project brief',
    '',
    `Worktree status: ${hasWiki ? '.corral/wiki/ exists; ' : ''}dependencies (node_modules) are ${hasDependencies ? 'installed' : 'not installed'} in this worktree.`,
    '',
    listed ? `The runner has already read ${listed} from your checkout and included it below, so don't read ${doc ? 'that file' : 'it'} again. Open other files${pages.length > 0 ? ', including individual wiki pages,' : ''} only when a request needs them.` : 'No project brief file (CORRAL.md, .corral/CORRAL.md or CLAUDE.md) was found.',
    '',
    body
  ].join('\n')
}
