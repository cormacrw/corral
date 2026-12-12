<script setup lang="ts">
import { errorText } from '@corral/core'
import type { McpToken } from '@corral/contracts'
import { useMutation, useQuery } from '@tanstack/vue-query'
import { mcpSettingsQuery, mcpTokensQuery, revokeMcpToken } from '#layers/factory/app/queries/mcp'
import { timeAgo } from '#layers/factory/app/utils/labels'

// Settings → MCP (D37, docs/mcp.md): tokens that let agents outside Corral,
// such as Claude Code on a laptop, use Corral's tools. Each grants only the
// toolsets picked for it; its secret is shown once.
const { isMobile } = useDevice()
const settings = useQuery(mcpSettingsQuery())
const tokens = useQuery(mcpTokensQuery())
const revoke = useMutation(revokeMcpToken)
const toast = useToast()
const copy = useCopy()
const creating = ref(false)
const revoking = ref<McpToken | null>(null)
const error = computed(() => tokens.error.value?.message ?? settings.error.value?.message ?? null)

function used(token: McpToken): string {
  if (!token.lastUsedAt) return 'Never connected'
  return `Connected ${timeAgo(token.lastUsedAt)}${token.lastClient ? ` from ${token.lastClient}` : ''}`
}

async function confirmRevoke() {
  const token = revoking.value
  if (!token) return
  try {
    await revoke.mutateAsync(token.id)
    toast.add({ title: `Revoked ${token.name}`, color: 'success' })
    revoking.value = null
  } catch (e) {
    toast.add({ title: 'Not revoked', description: errorText(e), color: 'error' })
  }
}
</script>

<template>
  <div class="flex flex-col gap-6">
    <MobilePageHeader v-if="isMobile">
      <template #actions>
        <AppButton
          label="New token"
          icon="i-hugeicons-add-01"
          data-testid="mcp-new-token"
          @click="creating = true"
        />
      </template>
    </MobilePageHeader>
    <div :class="['flex flex-col gap-6', isMobile && 'p-4']">
      <AppCard data-testid="settings-mcp-card">
        <template #header>
          <div class="flex flex-wrap items-start gap-3">
            <div class="min-w-48 flex-1">
              <h2 class="font-medium">
                MCP
              </h2>
              <p class="text-xs text-muted-foreground">
                Agents outside Corral, such as Claude Code on your laptop, can use Corral's tools with a token. Each token gets only the toolsets you pick. They can read Factory but not change it, and can't confirm anything.
              </p>
            </div>
            <AppButton
              v-if="!isMobile"
              label="New token"
              icon="i-hugeicons-add-01"
              data-testid="mcp-new-token"
              @click="creating = true"
            />
          </div>
        </template>

        <AppLoadError
          v-if="error"
          title="Could not load MCP settings"
          :description="error"
          :retry="() => { tokens.refetch(); settings.refetch() }"
        />
        <div
          v-else
          class="flex flex-col gap-5"
        >
          <div class="flex flex-col gap-1">
            <span class="text-sm font-medium">Connect at</span>
            <UiSkeleton
              v-if="!settings.data.value"
              class="h-8 w-80"
            />
            <div
              v-else-if="settings.data.value.url"
              class="flex min-w-0 items-center gap-2"
            >
              <code
                class="min-w-0 truncate rounded-md bg-muted px-2 py-1 font-mono text-xs"
                data-testid="mcp-url"
              >{{ settings.data.value.url }}</code>
              <AppButton
                icon="i-hugeicons-copy-01"
                variant="ghost"
                size="sm"
                aria-label="Copy the address"
                @click="copy(settings.data.value.url, 'Address copied')"
              />
            </div>
            <p
              v-else
              class="text-xs text-muted-foreground"
            >
              This Corral doesn't know its MCP address yet. Set <code class="font-mono">CORRAL_MCP_URL</code> on the server.
            </p>
          </div>

          <UiSkeleton
            v-if="!tokens.data.value"
            class="h-24 w-full"
          />
          <p
            v-else-if="!tokens.data.value.length"
            class="rounded-lg border border-dashed border-border p-4 text-sm text-muted-foreground"
            data-testid="mcp-empty"
          >
            No tokens yet. Make one for each agent or machine, so you can revoke it on its own.
          </p>
          <ul
            v-else
            class="divide-y divide-border rounded-lg border border-border"
            data-testid="mcp-tokens"
          >
            <li
              v-for="token in tokens.data.value"
              :key="token.id"
              class="flex flex-wrap items-center gap-3 p-3"
              data-testid="mcp-token"
            >
              <Icon
                name="i-hugeicons-key-01"
                class="size-4 shrink-0 text-muted-foreground"
              />
              <div class="flex min-w-0 flex-1 flex-col gap-1">
                <div class="flex min-w-0 items-baseline gap-2">
                  <span class="truncate text-sm font-medium">{{ token.name }}</span>
                  <span class="font-mono text-xs text-muted-foreground">…{{ token.hint }}</span>
                </div>
                <div class="flex flex-wrap gap-1">
                  <AppBadge
                    v-for="toolset in token.toolsets"
                    :key="toolset"
                    :label="toolset"
                    color="neutral"
                    variant="soft"
                    size="sm"
                  />
                </div>
                <span class="text-xs text-muted-foreground">Made {{ timeAgo(token.createdAt) }} · {{ used(token) }}</span>
              </div>
              <AppButton
                label="Revoke"
                color="error"
                variant="ghost"
                size="sm"
                data-testid="mcp-revoke"
                @click="revoking = token"
              />
            </li>
          </ul>
        </div>
      </AppCard>

      <McpTokenForm
        v-model:open="creating"
        :settings="settings.data.value ?? null"
      />
      <AppModal
        :open="revoking !== null"
        :title="`Revoke ${revoking?.name ?? 'token'}?`"
        description="Agents using it are cut off at once, and it can't be brought back. Make a new token to let them in again."
        @update:open="open => { if (!open) revoking = null }"
      >
        <template #footer>
          <div class="flex w-full justify-end gap-2">
            <AppButton
              label="Cancel"
              variant="ghost"
              @click="revoking = null"
            />
            <AppButton
              label="Revoke"
              color="error"
              :loading="revoke.isPending.value"
              data-testid="mcp-revoke-confirm"
              @click="confirmRevoke"
            />
          </div>
        </template>
      </AppModal>
    </div>
  </div>
</template>
