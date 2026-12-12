import { asyncChunk } from '#layers/factory/app/utils/chunks'
import DetailLoading from '#layers/factory/app/components/shared/DetailLoading.vue'

export default asyncChunk(() => import('#layers/factory/app/features/deliveries/components/DeliveryDetail.vue'), DetailLoading)
