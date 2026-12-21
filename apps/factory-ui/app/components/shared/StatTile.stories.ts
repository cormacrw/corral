import { defineStories } from '#layers/ui/app/lib/stories'
import StatTile from './StatTile.vue'

export default defineStories({
  id: 'stat-tile',
  title: 'StatTile',
  group: 'Shared',
  notes: 'One number on a dashboard, with its change against the window before and an optional sparkline.',
  component: StatTile,
  stories: {
    plain: { title: 'Plain', props: { label: 'Merged this week', value: 12, hint: 'Across 2 projects', class: 'w-56' } },
    trend: { title: 'With trend', props: { label: 'Cycle time', value: '3h 12m', delta: -18, deltaLabel: 'vs last week', goodWhen: 'down', spark: [8, 7, 7, 5, 6, 4, 3], class: 'w-56' } }
  }
})
