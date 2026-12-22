import { defineStories } from '#layers/ui/app/lib/stories'
import AppAlert from './AppAlert.vue'

export default defineStories({
  id: 'app-alert',
  title: 'AppAlert',
  group: 'Base',
  notes: 'An inline message with a tone, an optional icon and actions. Errors that can be retried carry a Retry action.',
  component: AppAlert,
  stories: {
    'info': { title: 'Info', props: { title: 'A newer design version was sent', description: 'Two build tasks pinned to v1 haven\'t started. Review them before they do.', color: 'info', icon: 'i-hugeicons-information-circle' } },
    'error-retry': { title: 'Error with retry', props: { title: 'Could not load the board', description: 'The server didn\'t answer.', color: 'error', icon: 'i-hugeicons-alert-circle', actions: [{ label: 'Retry' }] } },
    'compact': { title: 'Compact', props: { title: 'Runner offline', color: 'warning', icon: 'i-hugeicons-alert-02', orientation: 'horizontal', actions: [{ label: 'Open Stable', color: 'neutral', variant: 'outline' }] } }
  }
})
