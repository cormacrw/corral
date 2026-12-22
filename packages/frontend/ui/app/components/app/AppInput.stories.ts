import { defineStories } from '#layers/ui/app/lib/stories'
import AppInput from './AppInput.vue'

export default defineStories({
  id: 'app-input',
  title: 'AppInput',
  group: 'Base',
  notes: 'A one-line text field. Inside `AppFormField` it takes the field\'s id and label.',
  component: AppInput,
  stories: {
    empty: { title: 'Empty', props: { placeholder: 'Project name', class: 'w-64' } },
    search: { title: 'Search', props: { placeholder: 'Search tasks…', icon: 'i-hugeicons-search-01', class: 'w-64' } },
    filled: { title: 'Filled', props: { modelValue: 'Corral', class: 'w-64' } }
  }
})
