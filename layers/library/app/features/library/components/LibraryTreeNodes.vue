<script setup lang="ts">
import type { LibraryTreeNode } from '#layers/library/app/features/library/utils/library'
import { folderLabel } from '#layers/library/app/features/library/utils/library'
import { libraryPagePath } from '#layers/library/app/utils/library-routes'

// A level of the docs tree, and every level under it that's open
const props = defineProps<{
  nodes: LibraryTreeNode[]
  project: string | null
  depth: number
  isOpen: (key: string) => boolean
  activePath: string
}>()
const emit = defineEmits<{ toggle: [key: string] }>()
const folderKey = (path: string) => `f:${props.project ?? ''}:${path}`
</script>

<template>
  <template
    v-for="node in nodes"
    :key="node.kind === 'page' ? `page:${node.page.path}` : folderKey(node.path)"
  >
    <LibraryTreeRow
      v-if="node.kind === 'page'"
      :depth="depth"
      :label="folderLabel(node.page.path.split('/').at(-1)!)"
      :title="node.page.title"
      icon="i-hugeicons-file-02"
      :to="libraryPagePath(project, node.page.path)"
      :active="activePath === libraryPagePath(project, node.page.path)"
      data-testid="library-tree-page"
    />
    <template v-else>
      <LibraryTreeRow
        :depth="depth"
        :label="folderLabel(node.name)"
        :title="node.page?.title"
        :icon="isOpen(folderKey(node.path)) ? 'i-hugeicons-folder-open' : 'i-hugeicons-folder-01'"
        :to="node.page ? libraryPagePath(project, node.page.path) : undefined"
        :active="!!node.page && activePath === libraryPagePath(project, node.page.path)"
        :expanded="isOpen(folderKey(node.path))"
        expandable
        data-testid="library-tree-folder"
        @toggle="emit('toggle', folderKey(node.path))"
      />
      <LibraryTreeNodes
        v-if="isOpen(folderKey(node.path))"
        :nodes="node.children"
        :project="project"
        :depth="depth + 1"
        :is-open="isOpen"
        :active-path="activePath"
        @toggle="key => emit('toggle', key)"
      />
    </template>
  </template>
</template>
