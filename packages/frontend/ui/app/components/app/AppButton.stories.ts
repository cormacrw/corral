import { defineStories } from '#layers/ui/app/lib/stories'
import AppButton from './AppButton.vue'

export default defineStories({
  id: 'app-button',
  title: 'AppButton',
  group: 'Base',
  notes: 'Every button in the product: a shadcn Button with icon, loading, tone and link handling in one place. Defaults to a compact solid primary button.\n\n- Use `color="neutral" variant="outline"` for the secondary action beside a primary one.\n- `loading` keeps the label and swaps the icon for a spinner, so the button doesn\'t change width.',
  component: AppButton,
  stories: {
    'primary': { title: 'Primary', props: { label: 'Save changes' } },
    'secondary': { title: 'Secondary', props: { label: 'Cancel', color: 'neutral', variant: 'outline' } },
    'with-icon': { title: 'With icon', props: { label: 'New task', icon: 'i-hugeicons-add-01' } },
    'loading': { title: 'Loading', props: { label: 'Saving', loading: true } },
    'destructive': { title: 'Destructive', props: { label: 'Delete project', color: 'error', icon: 'i-hugeicons-delete-02' } },
    'ghost': { title: 'Ghost', props: { label: 'Dismiss', color: 'neutral', variant: 'ghost' } },
    'slot-label': { title: 'Label in the slot', props: { color: 'neutral', variant: 'soft' }, slots: { default: 'Open the board' } }
  }
})
