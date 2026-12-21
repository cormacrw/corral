import { defineStories } from '#layers/ui/app/lib/stories'
import AppTabs from './AppTabs.vue'

const TABS = [{ label: 'Overview', value: 'overview' }, { label: 'Evidence', value: 'evidence', badge: 4 }, { label: 'Activity', value: 'activity' }]

export default defineStories({
  id: 'app-tabs',
  title: 'AppTabs',
  group: 'Base',
  notes: 'Tabs for the sections of one page. Pills sit in toolbars; links sit under a page header.',
  component: AppTabs,
  stories: {
    pill: { title: 'Pill', props: { items: TABS, content: false, modelValue: 'overview' } },
    link: { title: 'Link', props: { items: TABS, content: false, variant: 'link', modelValue: 'evidence' } }
  }
})
