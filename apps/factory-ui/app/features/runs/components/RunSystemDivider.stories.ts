import { defineStories } from '#layers/ui/app/lib/stories'
import RunSystemDivider from './RunSystemDivider.vue'

export default defineStories({
  id: 'run-system-divider',
  title: 'RunSystemDivider',
  group: 'Runs',
  notes: 'A system line between an agent\'s messages: a session resumed, a model changed.',
  component: RunSystemDivider,
  stories: {
    resumed: { title: 'Session resumed', props: { text: 'Session resumed on home-server', class: 'w-80' } }
  }
})
