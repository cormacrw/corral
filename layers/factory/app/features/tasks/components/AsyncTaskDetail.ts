import { asyncChunk } from '#layers/factory/app/utils/chunks'
import { loadTaskDetail } from '#layers/factory/app/features/tasks/utils/chunks'
import DetailLoading from '#layers/factory/app/components/shared/DetailLoading.vue'

export default asyncChunk(loadTaskDetail, DetailLoading)
