<script setup lang="ts">
import { h } from 'vue'
import type { Component } from 'vue'
import type { Stories } from '#layers/ui/app/lib/stories'
import { catalogComponent } from '~~/shared/catalog'

// The catalog viewer (D41): the root component of `pnpm catalog`'s bundle, in
// place of the app shell. A story page (stories/<component>/<story>/index.html)
// names its story in a meta tag and renders only that component, with the
// story's props and slots; the root page lists every story.
const modules = import.meta.glob<Stories<Component>>('../../../../{apps/factory-ui,packages/frontend/ui}/app/**/*.stories.ts', { eager: true, import: 'default' })
const catalog = Object.entries(modules)
  .map(([path, stories]) => ({ stories, entry: catalogComponent({ file: path.replace(/^(\.\.\/)+/, ''), stories }) }))
  .sort((a, b) => a.entry.title.localeCompare(b.entry.title))

const [componentId, storyId] = document.querySelector<HTMLMetaElement>('meta[name="corral-story"]')?.content.split('/') ?? []
const shown = catalog.find(c => c.entry.id === componentId)
const story = storyId ? shown?.stories.stories[storyId] : undefined

// A story that sets `modelValue` keeps working as a control
const model = ref(story?.props.modelValue)
const slots = Object.fromEntries(Object.entries(story?.slots ?? {}).map(([name, text]) => [name, () => text]))
const Shown = () => shown && story
  ? h(shown.stories.component, { ...story.props, ...('modelValue' in story.props && { 'modelValue': model.value, 'onUpdate:modelValue': (value: unknown) => { model.value = value } }) }, slots)
  : null

const groups = computed(() => {
  const byGroup = new Map<string, typeof catalog[number]['entry'][]>()
  for (const { entry } of catalog) byGroup.set(entry.group, [...byGroup.get(entry.group) ?? [], entry])
  return [...byGroup].sort(([a], [b]) => a.localeCompare(b))
})
useHead({ title: story ? `${shown?.entry.title}: ${story.title}` : 'Component catalog', htmlAttrs: { lang: 'en' } })
</script>

<template>
  <UiTooltipProvider>
    <main
      v-if="story"
      class="flex min-h-svh items-center justify-center p-6"
      data-testid="catalog-story"
    >
      <Shown />
    </main>
    <main
      v-else-if="componentId"
      class="p-6 text-sm text-muted-foreground"
      data-testid="catalog-missing"
    >
      No story {{ componentId }}/{{ storyId }} in this catalog.
    </main>
    <main
      v-else
      class="mx-auto flex max-w-3xl flex-col gap-8 p-6"
      data-testid="catalog-index"
    >
      <h1 class="text-xl font-semibold">
        Component catalog
      </h1>
      <section
        v-for="[group, components] in groups"
        :key="group"
        class="flex flex-col gap-3"
      >
        <h2 class="text-sm font-medium text-muted-foreground">
          {{ group }}
        </h2>
        <div
          v-for="component in components"
          :key="component.id"
          class="rounded-lg border border-border p-4"
        >
          <div class="font-medium">
            {{ component.title }}
          </div>
          <div class="font-mono text-xs text-muted-foreground">
            {{ component.source }}
          </div>
          <ul class="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
            <li
              v-for="item in component.stories"
              :key="item.id"
            >
              <a
                :href="item.path"
                class="text-primary underline-offset-4 hover:underline"
              >{{ item.title }}</a>
            </li>
          </ul>
        </div>
      </section>
    </main>
  </UiTooltipProvider>
</template>
