import { defineStories } from '#layers/ui/app/lib/stories'
import AgentAvatar from './AgentAvatar.vue'

export default defineStories({
  id: 'agent-avatar',
  title: 'AgentAvatar',
  group: 'Shared',
  notes: 'An agent\'s avatar, or the human\'s, with the working dot while it has a run.',
  component: AgentAvatar,
  stories: {
    idle: { title: 'Idle', props: { name: 'Iris', size: 'lg' } },
    working: { title: 'Working', props: { name: 'Victor', size: 'lg', working: true } }
  }
})
