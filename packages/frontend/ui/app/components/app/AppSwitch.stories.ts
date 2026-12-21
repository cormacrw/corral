import { defineStories } from '#layers/ui/app/lib/stories'
import AppSwitch from './AppSwitch.vue'

export default defineStories({
  id: 'app-switch',
  title: 'AppSwitch',
  group: 'Base',
  notes: 'An on/off setting that applies as soon as it is flipped.',
  component: AppSwitch,
  stories: {
    off: { title: 'Off', props: { label: 'Pause this project' } },
    on: { title: 'On', props: { label: 'Require human review', modelValue: true } },
    disabled: { title: 'Disabled', props: { label: 'Auto-merge', disabled: true } }
  }
})
