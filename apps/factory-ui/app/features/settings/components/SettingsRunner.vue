<script setup lang="ts">
import { cliLoginCommand, GH_LOGIN_COMMAND } from '@corral/contracts/client'
import { STABLE_PATH } from '#layers/stable/app/utils/stable-routes'

const { isMobile } = useDevice()
</script>

<template>
  <div>
    <template v-if="isMobile">
      <MobilePageHeader />
      <SettingsRunnerMobile />
    </template>
    <AppCard v-else>
      <template #header>
        <h2 class="font-medium">
          Runners
        </h2>
      </template>
      <div class="flex flex-col gap-4 text-sm">
        <!-- Machines, their slots and updates are Stable's; logins stay here,
             because Factory is what scans them -->
        <div
          class="flex flex-wrap items-center gap-3"
          data-testid="runner-machines"
        >
          <p class="min-w-0 flex-1 text-muted-foreground">
            Machines, their slots and updates are in Stable.
          </p>
          <AppButton
            label="Open Stable"
            trailing-icon="i-hugeicons-arrow-right-01"
            color="neutral"
            variant="outline"
            size="sm"
            :to="STABLE_PATH"
          />
        </div>
        <div>
          <RunnerLogins
            title="Logins"
            list-class="flex flex-col gap-1"
            skeleton-class="h-5 w-48"
          >
            <template #default="{ cli }">
              <li
                class="flex flex-wrap items-center gap-2"
                :data-testid="`cli-${cli.id}`"
              >
                <AppBadge
                  :label="cli.signedIn ? 'Signed in' : 'Not signed in'"
                  :color="cli.signedIn ? 'success' : 'warning'"
                  variant="subtle"
                  size="xs"
                />
                <span>{{ cli.name }} {{ cli.version ?? '(not found)' }}</span>
                <code
                  v-if="cli.version && !cli.signedIn"
                  class="font-mono text-xs text-muted-foreground"
                >{{ cliLoginCommand(cli.id) }}</code>
              </li>
            </template>
          </RunnerLogins>
          <p class="mt-2 text-xs text-muted-foreground">
            Sign in inside the runner container: <code class="font-mono">{{ cliLoginCommand('claude') }}</code>, <code class="font-mono">{{ cliLoginCommand('codex') }}</code>, <code class="font-mono">{{ cliLoginCommand('antigravity') }}</code> and <code class="font-mono">{{ GH_LOGIN_COMMAND }}</code>. Corral shows the state only and never reads the credentials.
          </p>
        </div>
      </div>
    </AppCard>
  </div>
</template>
