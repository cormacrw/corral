import { partialMatchKey, queryOptions } from '@tanstack/vue-query'
import type { CreateProjectInput, FlowMetricsQuery, PatchProjectInput, Project } from '@corral/contracts'
import { POLL_STALE_MS } from '#layers/ui/app/lib/query-client'
import { api } from '#layers/factory/app/queries/api'
import { clearProject, defineMutation, removedProjectStale } from './dependencies'
import { keys } from './keys'

export const PULL_REQUESTS_POLL_MS = 30_000
export const DEFAULT_FLOW_WINDOW = '30d' satisfies FlowMetricsQuery['window']

export const projectsQuery = () => queryOptions({ queryKey: keys.projects.list(), queryFn: () => api.projects.list() })
// One attempt, without the query's retries: a cold launch can't wait them out
export const fetchProjectsOnce = () => api.projects.list()
// Keeps the chart on screen while another window loads, but not another project's
export const flowQuery = (slug: string, window: FlowMetricsQuery['window']) => queryOptions({
  queryKey: keys.projects.flow(slug, window),
  queryFn: () => api.projects.flow(slug, window),
  placeholderData: (previous, query) => query && partialMatchKey(query.queryKey, keys.projects.flow(slug)) ? previous : undefined
})
// A project's Drafts, by the Reins conversation whose plan proposed them
export const draftsQuery = (slug: string) => queryOptions({ queryKey: keys.drafts.project(slug), queryFn: () => api.projects.drafts(slug) })
export const workspaceFlowQuery = (window: FlowMetricsQuery['window']) => queryOptions({
  queryKey: keys.projects.workspaceFlow(window),
  queryFn: () => api.projects.workspaceFlow(window)
})
// CI and the base branch move on GitHub without an event, so this polls, only
// while the tab is visible (refetchIntervalInBackground defaults to false), and
// is the one query that refreshes on return
export const pullRequestsQuery = (slug: string) => queryOptions({
  queryKey: keys.projects.pullRequests(slug),
  queryFn: () => api.projects.pullRequests(slug),
  staleTime: POLL_STALE_MS,
  refetchInterval: PULL_REQUESTS_POLL_MS,
  refetchOnWindowFocus: true
})

export const createProject = defineMutation<Project, CreateProjectInput>({
  mutationFn: input => api.projects.create(input),
  invalidates: [keys.projects.list(), keys.setup.repos()]
})
export const setProjectThumbnail = defineMutation<Project, { slug: string, image: File | null }>({
  mutationFn: ({ slug, image }) => image ? api.projects.setThumbnail(slug, image) : api.projects.clearThumbnail(slug),
  invalidates: (_, { slug }) => [keys.projects.list(), keys.projects.detail(slug)]
})
export const removeProject = defineMutation<unknown, { id: string, slug: string, confirm: string }>({
  mutationFn: ({ slug, confirm }) => api.projects.remove(slug, confirm),
  write: (client, _, { id }) => clearProject(client, id),
  invalidates: removedProjectStale
})
export const patchProject = defineMutation<Project, { slug: string, input: PatchProjectInput }>({
  mutationFn: ({ slug, input }) => api.projects.patch(slug, input),
  // detail(slug) prefixes flow and pull requests, which settings like requiredChecks change
  invalidates: (_, { slug }) => [keys.projects.list(), keys.projects.detail(slug)]
})
