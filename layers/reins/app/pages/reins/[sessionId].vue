<script setup lang="ts">
definePageMeta({ key: 'plan-session', layout: 'reins' })

const route = useRoute()
</script>

<template>
  <AppPanel>
    <PlanConversation :session-id="String(route.params.sessionId)" />
  </AppPanel>
</template>
