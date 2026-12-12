import { asyncChunk } from '#layers/factory/app/utils/chunks'
import GraphLoading from '#layers/factory/app/features/deliveries/components/GraphLoading.vue'

// Vue Flow loads with it
export default asyncChunk(() => import('#layers/factory/app/features/deliveries/components/DeliveryGraph.vue'), GraphLoading)
