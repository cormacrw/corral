<script setup lang="ts">
import { errorText } from '@corral/core'
import type { CreatedMcpToken, McpSettings } from '@corral/contracts'
import { useMutation } from '@tanstack/vue-query'
import { createMcpToken } from '#layers/factory/app/queries/mcp'

// A new MCP token (D37): its name and toolsets, then its secret, shown once
// with the command that connects Claude Code
const props = defineProps<{ settings: McpSettings | null }>()
const open = defineModel<boolean>('open', { required: true })
const create = useMutation(createMcpToken)
const toast = useToast()
const copy = useCopy()
const device = useDevice()
const AppDrawer = resolveComponent('AppDrawer')
const AppModal = resolveComponent('AppModal')

const name = ref('')
const picked = ref<string[]>([])
const created = ref<CreatedMcpToken | null>(null)
watch(open, (isOpen) => {
  if (!isOpen) return
  name.value = ''
  picked.value = []
  created.value = null
})

const toolsets = computed(() => props.settings?.toolsets ?? [])
const canSave = computed(() => name.value.trim().length > 0 && picked.value.length > 0)
const url = computed(() => props.settings?.url ?? '<Corral MCP address>')
const command = computed(() => created.value
  ? `claude mcp add --transport http corral ${url.value} --header "Authorization: Bearer ${created.value.secret}"`
  : '')

function toggle(toolset: string, on: boolean | 'indeterminate') {
  picked.value = on === true ? [...new Set([...picked.value, toolset])] : picked.value.filter(t => t !== toolset)
}

async function save() {
  if (!canSave.value) return
  try {
    created.value = await create.mutateAsync({ name: name.value.trim(), toolsets: picked.value })
  } catch (e) {
    toast.add({ title: 'Not made', description: errorText(e), color: 'error' })
  }
}
</script>

<template>
  <component
    :is="device.isMobile.value ? AppDrawer : AppModal"
    v-model:open="open"
    content-class="sm:max-w-xl"
    :title="created ? `${created.token.name} is ready` : 'New MCP token'"
    :description="created ? 'Copy the token now. Corral keeps only a fingerprint of it, so it can\'t be shown again.' : 'For one agent or machine outside Corral. It gets only the toolsets you pick.'"
  >
    <template #body>
      <div
        v-if="created"
        class="flex min-w-0 flex-col gap-4"
        data-testid="mcp-created"
      >
        <AppFormField label="Token">
          <div class="flex min-w-0 items-center gap-2">
            <code
              class="min-w-0 flex-1 break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs"
              data-testid="mcp-secret"
            >{{ created.secret }}</code>
            <AppButton
              icon="i-hugeicons-copy-01"
              variant="outline"
              size="sm"
              label="Copy"
              @click="copy(created.secret, 'Token copied')"
            />
          </div>
        </AppFormField>
        <AppFormField
          label="Connect Claude Code"
          help="Agents reaching Corral through Cloudflare Access also send its service token's CF-Access-Client-Id and CF-Access-Client-Secret headers."
        >
          <div class="flex min-w-0 items-start gap-2">
            <code class="min-w-0 flex-1 break-all rounded-md bg-muted px-2 py-1.5 font-mono text-xs">{{ command }}</code>
            <AppButton
              icon="i-hugeicons-copy-01"
              variant="outline"
              size="sm"
              aria-label="Copy the command"
              @click="copy(command, 'Command copied')"
            />
          </div>
        </AppFormField>
      </div>
      <form
        v-else
        id="new-mcp-token"
        class="flex flex-col gap-4"
        data-testid="mcp-token-form"
        @submit.prevent="save"
      >
        <AppFormField
          label="Name"
          required
          help="Who uses it, e.g. the machine and the agent."
        >
          <AppInput
            v-model="name"
            :maxlength="80"
            placeholder="e.g. Laptop Claude Code"
            autofocus
            class="w-full"
            data-testid="mcp-token-name"
          />
        </AppFormField>
        <fieldset class="flex flex-col gap-2">
          <legend class="mb-1 text-sm font-medium">
            Toolsets
          </legend>
          <p
            v-if="!toolsets.length"
            class="text-xs text-muted-foreground"
          >
            No app offers tools to agents outside Corral yet.
          </p>
          <label
            v-for="set in toolsets"
            :key="set.toolset"
            class="flex cursor-pointer items-start gap-3 rounded-lg border border-border p-3 has-[[data-state=checked]]:border-primary"
          >
            <AppCheckbox
              :model-value="picked.includes(set.toolset)"
              :data-testid="`mcp-toolset-${set.toolset}`"
              class="mt-0.5"
              @update:model-value="on => toggle(set.toolset, on)"
            />
            <span class="flex min-w-0 flex-col gap-0.5">
              <span class="font-mono text-sm">{{ set.toolset }}</span>
              <span class="text-xs text-muted-foreground">{{ set.tools.map(tool => tool.name).join(', ') }}</span>
            </span>
          </label>
        </fieldset>
      </form>
    </template>
    <template #footer>
      <div class="flex w-full justify-end gap-2 pb-[env(safe-area-inset-bottom)]">
        <template v-if="created">
          <AppButton
            label="Done"
            data-testid="mcp-done"
            @click="open = false"
          />
        </template>
        <template v-else>
          <AppButton
            label="Cancel"
            variant="ghost"
            @click="open = false"
          />
          <AppButton
            type="submit"
            form="new-mcp-token"
            label="Make token"
            :disabled="!canSave"
            :loading="create.isPending.value"
            data-testid="mcp-token-save"
          />
        </template>
      </div>
    </template>
  </component>
</template>
