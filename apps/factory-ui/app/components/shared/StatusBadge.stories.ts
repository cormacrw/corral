import { defineStories } from '#layers/ui/app/lib/stories'
import StatusBadge from './StatusBadge.vue'

export default defineStories({
  id: 'status-badge',
  title: 'StatusBadge',
  group: 'Shared',
  notes: 'A task\'s status in the shared vocabulary, with its tone. Never write a status label by hand.',
  component: StatusBadge,
  stories: {
    'ready': { title: 'Ready', props: { status: 'ready' } },
    'in-progress': { title: 'In progress', props: { status: 'in_progress' } },
    'agent-review': { title: 'Agent review', props: { status: 'agent_review' } },
    'merged': { title: 'Merged', props: { status: 'merged' } }
  }
})
