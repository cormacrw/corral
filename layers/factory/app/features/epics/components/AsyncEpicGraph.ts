import { asyncChunk } from '#layers/factory/app/utils/chunks'
import GraphLoading from '#layers/factory/app/features/epics/components/GraphLoading.vue'

// Vue Flow loads with it
export default asyncChunk(() => import('#layers/factory/app/features/epics/components/EpicGraph.vue'), GraphLoading)
