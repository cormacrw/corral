<script setup lang="ts">
const { isMobile } = useDevice()
const settings = useAgentSettings()
const { clis, cliError } = settings
const adding = ref(false)
</script>

<template>
  <div>
    <template v-if="isMobile">
      <MobilePageHeader>
        <template #actions>
          <AppButton
            label="Add agent"
            icon="i-hugeicons-add-01"
            data-testid="add-agent"
            @click="adding = true"
          />
        </template>
      </MobilePageHeader>
      <SettingsAgentsMobile :settings="settings" />
    </template>
    <div
      v-else
      class="mx-auto flex w-full max-w-7xl flex-col gap-6 p-6"
    >
      <SettingsAgentsDesktop
        :settings="settings"
        @add="adding = true"
      />
      <SettingsKillSwitch :settings="settings" />
    </div>
    <AgentForm
      v-model:open="adding"
      :clis="clis"
      :cli-error="cliError"
    />
  </div>
</template>
