<script setup lang="ts">
import { useQuery } from '@tanstack/vue-query'
import { profileQuery, runnerQuery } from '#layers/factory/app/queries/system'
import { runnerSummary } from '#layers/factory/app/utils/labels'
import { settingsPath, settingsSection } from '#layers/factory/app/utils/routes'

// Settings on mobile (design/settings.md, design/mobile.md): one screen that
// lists the sections, each opening its own screen, with Appearance (colour
// mode and the layout override) set right here
const { data: profile } = useQuery(profileQuery())
const { data: runner } = useQuery(runnerQuery())
const install = useInstall()
const name = computed(() => profile.value?.name || 'You')
const row = (section: 'profile' | 'runner' | 'performance' | 'mcp') => {
  const { label, icon } = settingsSection(section)!
  return { to: settingsPath(section), label, icon }
}
// A phone has no module rail, so the other modules are listed here
const { modules, active } = useModules()
const otherModules = computed(() => modules.value.filter(module => module.id !== active.value?.id))
const runnerStatus = computed(() => `${runner.value?.online ? 'Online' : 'Offline'} · ${runnerSummary(runner.value ?? null)}`)
</script>

<template>
  <div class="flex flex-col gap-2 pb-8">
    <NuxtLink
      :to="settingsPath('profile')"
      class="flex items-center gap-4 px-4 pt-4 pb-2"
    >
      <AgentAvatar
        :name="name"
        :src="profile?.avatarUrl ?? null"
        size="3xl"
      />
      <span class="min-w-0 flex-1">
        <span class="block truncate text-lg font-semibold text-foreground">{{ name }}</span>
        <span class="block text-sm text-muted-foreground">How agents address you, and the author on approvals</span>
      </span>
    </NuxtLink>

    <ul class="divide-y divide-border border-y border-border">
      <li>
        <SettingsRow
          v-bind="row('profile')"
        />
      </li>
      <li>
        <SettingsRow
          v-bind="row('runner')"
          :description="runnerStatus"
          data-testid="settings-runner"
        >
          <template #trailing>
            <span
              :class="['size-2.5 shrink-0 rounded-full', runner?.online ? 'bg-success' : 'bg-destructive']"
              aria-hidden="true"
            />
          </template>
        </SettingsRow>
      </li>
      <li>
        <SettingsRow
          v-bind="row('performance')"
          data-testid="settings-performance"
        />
      </li>
      <li>
        <SettingsRow
          v-bind="row('mcp')"
          description="Tokens for agents outside Corral"
          data-testid="settings-mcp"
        />
      </li>
    </ul>

    <template v-if="otherModules.length">
      <h2 class="px-4 pt-4 text-sm font-semibold text-foreground">
        Modules
      </h2>
      <ul
        class="divide-y divide-border border-y border-border"
        data-testid="settings-modules"
      >
        <li
          v-for="module in otherModules"
          :key="module.id"
        >
          <SettingsRow
            :to="module.to"
            :icon="module.icon"
            :label="module.label"
          />
        </li>
      </ul>
    </template>

    <h2 class="px-4 pt-4 text-sm font-semibold text-foreground">
      Appearance
    </h2>
    <div class="flex flex-col gap-3 px-4">
      <SettingsColorMode />
      <div>
        <p class="mb-1.5 text-sm text-foreground">
          Dark background
        </p>
        <DarkNeutralPicker />
        <p class="mt-1.5 text-xs text-muted-foreground">
          Dark mode only. Saved for this device only.
        </p>
      </div>
      <div>
        <p class="mb-1.5 text-sm text-foreground">
          Layout
        </p>
        <SettingsLayoutMode />
        <p class="mt-1.5 text-xs text-muted-foreground">
          Auto uses the mobile layout on a phone or the installed app. Saved for this device only.
        </p>
      </div>
    </div>

    <!-- Only where the browser can install it, and not once installed -->
    <template v-if="install.mode.value">
      <h2 class="px-4 pt-4 text-sm font-semibold text-foreground">
        App
      </h2>
      <ul class="divide-y divide-border border-y border-border">
        <li>
          <SettingsInstallRow />
        </li>
      </ul>
    </template>
  </div>
</template>
