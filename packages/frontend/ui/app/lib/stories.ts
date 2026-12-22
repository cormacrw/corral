// Corral's story format (D41): a `<Component>.stories.ts` file beside the
// `.vue` file default-exports `defineStories({ … })`. The catalog build
// (`pnpm --filter @corral/web-ui catalog`) reads these files twice: in Node,
// with the component stubbed, to write `catalog.json`, and in the viewer, to
// render one story. So a story file holds plain data only: JSON props, text
// slots, mock values, and no imports beyond its component and this helper.

export interface Story<Props = Record<string, unknown>> {
  title: string
  // What the component renders with. Attributes it passes through (`class`,
  // `placeholder`) go here too
  props: Props
  // Text for a slot, by slot name
  slots?: Record<string, string>
}

export interface Stories<C = unknown> {
  // Stable: build tasks and sent versions name a component by it (D41), so it
  // never follows a rename. Lower-case words joined by hyphens
  id: string
  title: string
  // The catalog's section. Without one, the component's folder name
  group?: string
  // Markdown shown beside the component
  notes?: string
  component: C
  // By story id, stable like the component's and unique within it
  stories: Record<string, Story<Partial<PropsOf<C>> & Record<string, unknown>>>
}

type PropsOf<C> = C extends abstract new (...args: never) => { $props: infer P } ? P : Record<string, unknown>

// Types a story's props against its component
export const defineStories = <C>(stories: Stories<C>): Stories<C> => stories
