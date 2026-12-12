import { useQuery, useQueryClient } from '@tanstack/vue-query'
import { computed, inject, provide, toValue, type ComputedRef, type InjectionKey, type MaybeRefOrGetter } from 'vue'
import { projectsQuery, pullRequestsQuery } from '#layers/factory/app/queries/projects'

// The project behind every /projects/:slug route. pages/projects/[slug].vue
// holds it, so moving between tabs keeps its observers; SSE keeps them current.
// Another project gets a new parent, so nothing carries over.
function projectList() {
  return useQuery(projectsQuery())
}

// Until the list loads, nothing counts as missing. The project being removed
// here is about to be left, not missing.
export function useProjectMissing(slug: MaybeRefOrGetter<string | null>): ComputedRef<boolean> {
  const { data: projects } = projectList()
  const removing = useRemovingProject()
  return computed(() => {
    const current = toValue(slug)
    return current !== null && removing.value !== current && (projects.value?.every(p => p.slug !== current) ?? false)
  })
}

export function provideProject(slug: ComputedRef<string>, overviewOpen: () => boolean) {
  const { data: projects } = projectList()
  const project = computed(() => projects.value?.find(p => p.slug === slug.value) ?? null)
  const known = computed(() => project.value?.slug ?? '')
  const lists = useProjectLists(known)
  // Warm the tab once without an observer: GitHub polling and event refetches
  // belong to the Pull requests page, not to a project open on the Board.
  const client = useQueryClient()
  watch(known, (current) => {
    if (current) void client.prefetchQuery(pullRequestsQuery(current))
  }, { immediate: true })
  const overview = useProjectOverview({ slug, project, ...lists, open: overviewOpen })
  const context = { slug, projects, project, ...lists, overview }
  provide(PROJECT, context)
  return context
}

const PROJECT: InjectionKey<ReturnType<typeof provideProject>> = Symbol('project')

export const useProject = () => inject(PROJECT)!
