import { defineStories } from '#layers/ui/app/lib/stories'
import SampleCard from './SampleCard.vue'

// A story file as a project writes one, for the manifest tests
export default defineStories({
  id: 'sample-card',
  title: 'SampleCard',
  group: 'Samples',
  notes: 'A card.',
  component: SampleCard,
  stories: {
    'plain': { title: 'Plain', props: { heading: 'Hello' } },
    'loud-with-body': { title: 'Loud', props: { heading: 'Hey', tone: 'loud' }, slots: { default: 'Body text' } }
  }
})
