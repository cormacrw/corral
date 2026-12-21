import { defineStories } from '#layers/ui/app/lib/stories'
import AppBadge from './AppBadge.vue'

export default defineStories({
  id: 'app-badge',
  title: 'AppBadge',
  group: 'Base',
  notes: 'A short label with a tone. Subtle is the default in lists; solid is for counts that need attention.',
  component: AppBadge,
  stories: {
    'solid': { title: 'Solid', props: { label: 'New' } },
    'subtle-success': { title: 'Subtle, success', props: { label: 'Merged', color: 'success', variant: 'subtle' } },
    'subtle-warning': { title: 'Subtle, warning', props: { label: 'Needs you', color: 'warning', variant: 'subtle' } },
    'outline': { title: 'Outline', props: { label: 'Draft', color: 'neutral', variant: 'outline' } }
  }
})
