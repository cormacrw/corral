<script setup lang="ts">
import { deliveryPath, taskPath } from '#layers/factory/app/utils/routes'
import type { DetailMode } from '#layers/factory/app/composables/useTaskFlyout'
import { useDeliveryDetail } from '#layers/factory/app/features/deliveries/composables/useDeliveryDetail'
import DetailHeader from '#layers/factory/app/components/shared/DetailHeader.vue'
import DeliveryDependencies from '#layers/factory/app/features/deliveries/components/DeliveryDependencies.vue'
import DeliveryDescription from '#layers/factory/app/features/deliveries/components/DeliveryDescription.vue'
import DeliveryDetailTitle from '#layers/factory/app/features/deliveries/components/DeliveryDetailTitle.vue'
import DeliveryHistory from '#layers/factory/app/features/deliveries/components/DeliveryHistory.vue'
import DeliveryProgress from '#layers/factory/app/features/deliveries/components/DeliveryProgress.vue'
import DeliveryReviewSettings from '#layers/factory/app/features/deliveries/components/DeliveryReviewSettings.vue'
import DeliverySyncAlerts from '#layers/factory/app/features/deliveries/components/DeliverySyncAlerts.vue'
import DeliveryWork from '#layers/factory/app/features/deliveries/components/DeliveryWork.vue'

// A delivery: its title, description and progress, and the dependency tree of
// its tasks. Docked in the flyout, as a page with room for a big tree, or
// as the mobile screen, where tasks open as pages (design/mobile.md).
const props = defineProps<{ parentId: string, mode: DetailMode }>()
const emit = defineEmits<{ close: [] }>()
const { deliveryResult, activityResult, delivery, error, project, parent, activity, prerequisites, blockedDeliveries, waiting, choices, saved, patch } = useDeliveryDetail(() => props.parentId)
</script>

<template>
  <div class="flex h-full min-h-0 flex-col">
    <DetailHeader
      :mode="mode"
      :path="delivery?.taskRef ? taskPath(delivery.taskRef) : deliveryPath(parentId)"
      :saved="saved"
      @close="emit('close')"
    >
      <DeliveryDetailTitle
        :mode="mode"
        :delivery="delivery"
        :project="project"
        :saved="saved"
      />
    </DetailHeader>

    <AppLoadError
      v-if="error"
      :title="error"
      class="m-4"
      :retry="() => deliveryResult.refetch()"
    />
    <div
      v-else-if="!delivery"
      class="flex flex-col gap-3 p-4"
    >
      <UiSkeleton class="h-6 w-2/3" />
      <UiSkeleton class="h-16 w-full" />
      <UiSkeleton class="h-64 w-full" />
    </div>

    <div
      v-else
      :class="['flex min-h-0 flex-1', mode === 'page' ? 'max-[900px]:flex-col' : 'flex-col overflow-y-auto overscroll-contain']"
    >
      <div :class="['flex flex-col gap-5 p-4', mode === 'page' && 'w-[360px] shrink-0 overflow-y-auto overscroll-contain border-e border-border max-[900px]:w-full max-[900px]:border-e-0']">
        <DeliverySyncAlerts
          :parent-id="parentId"
          :waiting="waiting"
          :sync="delivery.sync ?? null"
        />
        <input
          :value="delivery.title"
          class="w-full rounded-md bg-transparent px-1 py-0.5 text-lg font-semibold text-foreground hover:bg-muted focus:ring-2 focus:ring-primary focus:outline-none"
          aria-label="Task title"
          @change="patch({ title: ($event.target as HTMLInputElement).value })"
        >
        <DeliveryFixRuns
          v-if="delivery.fixes?.length"
          :runs="delivery.fixes"
        />
        <DeliveryHistory :parent-id="parentId" />
        <!-- Keyed: an edit in progress doesn't follow to the next delivery -->
        <DeliveryDescription
          :key="delivery.id"
          :description="delivery.description"
          :save="description => patch({ description })"
        />
        <DeliveryReviewSettings
          :delivery="delivery"
          @change="patch({ reviewMode: $event })"
        />
        <DeliveryDependencies
          :key="delivery.id"
          :parent-id="delivery.id"
          :depends-on="delivery.dependsOn"
          :prerequisites="prerequisites"
          :blocked="blockedDeliveries"
          :choices="choices"
        />
        <DeliveryProgress :delivery="delivery" />
      </div>

      <DeliveryWork
        :delivery="delivery"
        :project="project"
        :parent="parent"
        :activity="activity"
        :activity-failed="activityResult.isLoadingError.value"
        :retry-activity="() => activityResult.refetch()"
        :mode="mode"
        @deleted="emit('close')"
      />
    </div>
  </div>
</template>
