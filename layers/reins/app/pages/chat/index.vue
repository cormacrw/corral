<script setup lang="ts">
import { pickPlanTagline } from '#layers/reins/app/features/plan/utils/plan-taglines'

// Chat (Reins), a new conversation (design/plan.md)
definePageMeta({ layout: 'reins' })

const route = useRoute()
useSeoMeta({ title: 'Chat · Corral' })
// One tagline per visit. Crossing the phone breakpoint swaps the layout and
// remounts this page, so the pick lives in state until the route is left. A
// plain string, so clearing it on the way out can't change the heading.
const nextTagline = useState<string | null>('plan.tagline', () => null)
const tagline = nextTagline.value ??= pickPlanTagline()
onBeforeRouteLeave(() => {
  nextTagline.value = null
})
const initialProjectId = typeof route.query.project === 'string' ? route.query.project : undefined
</script>

<template>
  <AppPanel>
    <PlanNewSession
      :tagline="tagline"
      :initial-project-id="initialProjectId"
    />
  </AppPanel>
</template>
