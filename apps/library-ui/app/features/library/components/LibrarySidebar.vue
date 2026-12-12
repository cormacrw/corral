<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { computed, watch } from 'vue'
import type { LibraryPageSummary } from '@corral/contracts'
import { useLocalStorage } from '#layers/ui/app/composables/useLocalStorage'
import { ancestors, pageTree } from '#layers/library/app/features/library/utils/library'
import { libraryPagesQuery, libraryProjectsQuery } from '#layers/library/app/queries/library'
import { LIBRARY_SECTIONS, libraryProjectPath } from '#layers/library/app/utils/library-routes'

// Library's sidebar beside the module rail: its places, then the docs as a
// tree. Each project is a branch of folders and pages to any depth; the few
// top-level pages across projects come first. Which branches are open is
// kept per device, and the way to the page you're on always opens.
const route = useRoute()
const projects = useQuery(libraryProjectsQuery())
const pages = useQuery(libraryPagesQuery())
const opened = useLocalStorage<string[]>('corral.device.libraryTree', [])
const open = computed(() => new Set(opened.value))
const isOpen = (key: string) => open.value.has(key)
function toggle(key: string) {
  opened.value = isOpen(key) ? opened.value.filter(k => k !== key) : [...opened.value, key]
}

const trees = computed(() => {
  const byProject = new Map<string | null, LibraryPageSummary[]>()
  for (const page of pages.data.value ?? []) {
    let list = byProject.get(page.project)
    if (!list) {
      list = []
      byProject.set(page.project, list)
    }
    list.push(page)
  }
  return {
    top: pageTree(byProject.get(null) ?? []),
    projects: (projects.data.value ?? []).map(project => ({ ...project, tree: pageTree(byProject.get(project.key) ?? []) }))
  }
})

// Where the route points: a project and a page path within it
const here = computed(() => {
  const segments = ([] as string[]).concat(route.params.path ?? [])
  const project = typeof route.params.project === 'string' ? route.params.project : route.path.startsWith('/library/doc/') ? null : undefined
  return { project, path: segments.join('/') }
})
// Again when pages first load (a folder's own page needs them), but not on
// later refetches, which would re-open what the user collapsed
watch([here, () => pages.data.value], ([{ project, path }, allPages], previous) => {
  if (previous && previous[0] === here.value && previous[1] !== undefined) return
  if (project === undefined) return
  const keys = [project ? `p:${project}` : 'p:', ...ancestors(path).map(folder => `f:${project ?? ''}:${folder}`)]
  // A folder's own page opens that folder too
  if (path && allPages?.some(page => page.project === project && page.path.startsWith(`${path}/`))) keys.push(`f:${project ?? ''}:${path}`)
  const missing = keys.filter(key => !isOpen(key))
  if (missing.length) opened.value = [...opened.value, ...missing]
}, { immediate: true })

const isActive = (section: typeof LIBRARY_SECTIONS[number]) => route.path === section.to || (!section.exact && route.path.startsWith(`${section.to}/`))
</script>

<template>
  <AppModuleSidebar>
    <UiSidebarContent>
      <UiSidebarGroup>
        <nav aria-label="Library">
          <UiSidebarMenu class="gap-0.5">
            <UiSidebarMenuItem
              v-for="section in LIBRARY_SECTIONS"
              :key="section.to"
            >
              <UiSidebarMenuButton
                as-child
                :tooltip="section.label"
                :is-active="isActive(section)"
              >
                <NuxtLink
                  :to="section.to"
                  :aria-current="isActive(section) ? 'page' : undefined"
                >
                  <Icon :name="section.icon" />
                  <span>{{ section.label }}</span>
                </NuxtLink>
              </UiSidebarMenuButton>
            </UiSidebarMenuItem>
          </UiSidebarMenu>
        </nav>
      </UiSidebarGroup>
      <UiSidebarGroup v-if="trees.top.length || trees.projects.length">
        <UiSidebarGroupLabel>Docs</UiSidebarGroupLabel>
        <nav
          aria-label="Docs"
          class="flex flex-col gap-px"
          data-testid="library-tree"
        >
          <template v-if="trees.top.length">
            <LibraryTreeRow
              :depth="0"
              label="Across projects"
              icon="i-hugeicons-globe-02"
              :expanded="isOpen('p:')"
              expandable
              strong
              @toggle="toggle('p:')"
            />
            <LibraryTreeNodes
              v-if="isOpen('p:')"
              :nodes="trees.top"
              :project="null"
              :depth="1"
              :is-open="isOpen"
              :active-path="route.path"
              @toggle="toggle"
            />
          </template>
          <template
            v-for="project in trees.projects"
            :key="project.key"
          >
            <LibraryTreeRow
              :depth="0"
              :label="project.name"
              icon="i-hugeicons-folder-library"
              :to="libraryProjectPath(project.key)"
              :active="route.path === libraryProjectPath(project.key)"
              :expanded="isOpen(`p:${project.key}`)"
              :expandable="project.tree.length > 0"
              :count="project.pages"
              strong
              data-testid="library-tree-project"
              @toggle="toggle(`p:${project.key}`)"
            />
            <LibraryTreeNodes
              v-if="isOpen(`p:${project.key}`)"
              :nodes="project.tree"
              :project="project.key"
              :depth="1"
              :is-open="isOpen"
              :active-path="route.path"
              @toggle="toggle"
            />
          </template>
        </nav>
      </UiSidebarGroup>
    </UiSidebarContent>
  </AppModuleSidebar>
</template>
