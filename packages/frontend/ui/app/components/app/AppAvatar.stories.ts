import { defineStories } from '#layers/ui/app/lib/stories'
import AppAvatar from './AppAvatar.vue'

export default defineStories({
  id: 'app-avatar',
  title: 'AppAvatar',
  group: 'Base',
  notes: 'A picture, or initials when there is none.',
  component: AppAvatar,
  stories: {
    initials: { title: 'Initials', props: { text: 'CW' } },
    large: { title: 'Large', props: { text: 'IR', size: 'xl' } }
  }
})
