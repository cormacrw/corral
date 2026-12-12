import { h } from 'vue'
import { Skeleton } from '#layers/ui/app/components/ui/skeleton'
import { asyncChunk } from '#layers/factory/app/utils/chunks'

const Loading = () => h(Skeleton, { class: 'size-full' })

// Vue Flow loads with it
export default asyncChunk(() => import('#layers/factory/app/features/epics/components/EpicGraph.vue'), Loading)
