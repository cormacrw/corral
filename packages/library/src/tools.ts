import { defineTool, type AppTool, type AppToolContext } from '@corral/app-tools'
import { LIBRARY_CURATE_TOOLSET, LIBRARY_READ_TOOLSET } from '@corral/contracts'
import { z } from 'zod'
import { LibraryError, PAGE_PATH, pageName, PROJECT_KEY, writePageInput, type Pages, type Project } from './pages.ts'
import { LIBRARIAN_APP, type Reads } from './reads.ts'
import type { Sources } from './sources.ts'

// Library's tools (D37, D38): reading, for every agent, and curating, for
// the librarian. Every read is logged with its caller (reads.ts).

interface ToolDeps {
  pages: Pages
  sources: Sources
  reads: Reads
  now(): Date
}

const path = z.string().regex(PAGE_PATH).describe('A page path within its project, e.g. architecture/runner-network')
const project = z.string().regex(PROJECT_KEY).nullable().describe('The project\'s key, e.g. corral, as search results and library_list give it; null for a top-level page, across projects')

// The librarian's turn making a call, for a page's history
function turnOf(context: AppToolContext): string | null {
  return context.caller.kind === 'run' && context.caller.app === LIBRARIAN_APP ? context.caller.runId : null
}

// Where a curating call writes: the project it names, or else the project of
// the repository the librarian's turn is working on
function projectFor(given: Project | undefined, context: AppToolContext): Project {
  if (given !== undefined) return given
  if (turnOf(context) && context.projectId) return context.projectId
  throw new LibraryError('Say which project: its key, or null for a top-level page')
}

async function refusals<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof LibraryError) throw new Error(error.message, { cause: error })
    throw error
  }
}

export function libraryTools({ pages, sources, reads, now }: ToolDeps): AppTool[] {
  return [
    defineTool({
      name: 'library_search',
      description: 'Search Corral\'s Library: living documentation of each project\'s code, architecture and work in flight, kept current by the librarian from the code and pull requests, plus a few top-level pages across projects. Returns the best pages for the query, each with its project and a short summary; read one with library_read. Search before reading the code to learn how something works or why.',
      input: z.object({
        query: z.string().trim().min(1).max(300).describe('Words or a question, e.g. "how runners reconnect"'),
        project: z.string().regex(PROJECT_KEY).optional().describe('Only this project\'s pages and the top level, e.g. corral'),
        limit: z.number().int().min(1).max(25).default(8)
      }),
      confirm: 'never',
      toolset: LIBRARY_READ_TOOLSET,
      run: async input => ({ hits: await pages.search(input.query, input.limit, input.project) })
    }),
    defineTool({
      name: 'library_read',
      description: 'Read one Library page: its sections, each marked established (what the default branch does), in_progress (open pull requests, not merged yet), proposed or superseded, and the pull requests and commits it came from.',
      input: z.object({ project, path }),
      confirm: 'never',
      toolset: LIBRARY_READ_TOOLSET,
      run: async (input) => {
        const page = await pages.get(input.project, input.path)
        if (!page) throw new Error(`No page at ${pageName(input.project, input.path)}. Search with library_search, or list with library_list.`)
        return page
      }
    }),
    defineTool({
      name: 'library_list',
      description: 'List the Library: without a project, its projects and the top-level pages across them; with one, that project\'s pages by path, under a folder when given.',
      input: z.object({
        project: z.string().regex(PROJECT_KEY).optional().describe('A project\'s key, e.g. corral'),
        prefix: z.string().regex(/^[a-z0-9/-]*$/).optional().describe('A folder, e.g. architecture')
      }),
      confirm: 'never',
      toolset: LIBRARY_READ_TOOLSET,
      run: async (input) => {
        const listed = (await pages.list(input.project ?? null, input.prefix)).map(({ project, path, title, summary, statuses }) => ({ project, path, title, summary, statuses }))
        if (input.project) return { project: input.project, pages: listed }
        return { projects: (await pages.projects()).map(({ key, name, repository, pages: count }) => ({ key, name, repository, pages: count })), topLevelPages: listed }
      }
    }),
    defineTool({
      name: 'library_feedback',
      description: 'Tell the librarian whether a Library page helped, or what you looked for and couldn\'t find. It reads this to improve the Library.',
      input: z.object({
        project: project.optional(),
        path: path.optional(),
        query: z.string().max(300).optional().describe('What you were looking for'),
        helpful: z.boolean(),
        note: z.string().trim().min(1).max(1000).describe('What was right, wrong or missing')
      }),
      confirm: 'never',
      toolset: LIBRARY_READ_TOOLSET,
      run: async () => ({ ok: true, message: 'Thanks: the librarian will read this.' })
    }),

    defineTool({
      name: 'library_staged',
      description: 'The staged items waiting for you, oldest first: pull requests (with their state, body and changed files) and moves of the default branch (with commits and changed files). Absorb each into the pages, then mark it.',
      input: z.object({ limit: z.number().int().min(1).max(50).default(20), repository: z.string().optional() }),
      confirm: 'never',
      toolset: LIBRARY_CURATE_TOOLSET,
      run: async (input) => {
        const items = await sources.pending(input.limit, input.repository)
        const projects = new Map<string, string | null>()
        for (const item of items) if (!projects.has(item.repository)) projects.set(item.repository, await sources.projectOf(item.repository))
        return {
          remaining: await sources.pendingCount(input.repository),
          items: items.map(item => ({ id: item.id, source: item.sourceKind, repository: item.repository, project: projects.get(item.repository), kind: item.kind, title: item.title, url: item.url, state: item.state, stagedAt: item.stagedAt.toISOString(), ...item.payload }))
        }
      }
    }),
    defineTool({
      name: 'library_mark',
      description: 'Mark staged items done: absorbed (their information is in the pages now) or discarded (nothing worth keeping, e.g. a dependency bump), with a short note.',
      input: z.object({ itemIds: z.array(z.uuid()).min(1).max(100), status: z.enum(['absorbed', 'discarded']), note: z.string().trim().max(500).optional() }),
      confirm: 'never',
      toolset: LIBRARY_CURATE_TOOLSET,
      run: async input => ({ marked: await sources.mark(input.itemIds, input.status, input.note ?? null) })
    }),
    defineTool({
      name: 'library_write_page',
      description: 'Create or replace a Library page, whole. It goes in the project you\'re working on unless you give another project, or null for a top-level page (rare: only what spans projects). Give every section a status (established for what the default branch does; in_progress for open PRs) and the ids of the staged items it came from. Keep pages focused; organise them in folders as you see fit.',
      input: writePageInput.extend({ project: project.optional() }),
      confirm: 'never',
      toolset: LIBRARY_CURATE_TOOLSET,
      run: async (input, context) => refusals(() => pages.write(projectFor(input.project, context), input, turnOf(context)))
    }),
    defineTool({
      name: 'library_move_page',
      description: 'Move or rename a Library page, within its project, to another project, or to or from the top level.',
      input: z.object({ project: project.optional(), from: path, toProject: project.optional().describe('Where it goes; omitted: the same project'), to: path, reason: z.string().trim().min(1).max(500) }),
      confirm: 'never',
      toolset: LIBRARY_CURATE_TOOLSET,
      run: async (input, context) => refusals(() => {
        const from = projectFor(input.project, context)
        return pages.move({ project: from, path: input.from }, { project: input.toProject === undefined ? from : input.toProject, path: input.to }, input.reason, turnOf(context))
      })
    }),
    defineTool({
      name: 'library_delete_page',
      description: 'Delete a Library page that is wrong, empty or merged into another. Its history is kept.',
      input: z.object({ project: project.optional(), path, reason: z.string().trim().min(1).max(500) }),
      confirm: 'never',
      toolset: LIBRARY_CURATE_TOOLSET,
      run: async (input, context) => refusals(async () => {
        const where = projectFor(input.project, context)
        await pages.remove(where, input.path, input.reason, turnOf(context))
        return { deleted: pageName(where, input.path) }
      })
    }),
    defineTool({
      name: 'library_insights',
      description: 'How readers have used the Library: searches that found nothing, the most searched and most read, pages never read, and their feedback. Use it to decide what to write, split, merge or rename.',
      input: z.object({ days: z.number().int().min(1).max(90).default(14) }),
      confirm: 'never',
      toolset: LIBRARY_CURATE_TOOLSET,
      run: async input => reads.insights(input.days, new Date(now().getTime() - input.days * 86_400_000))
    })
  ]
}
