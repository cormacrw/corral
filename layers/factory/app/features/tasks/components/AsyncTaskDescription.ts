import { asyncChunk } from '#layers/factory/app/utils/chunks'
import { loadTaskDescription } from '#layers/factory/app/features/tasks/utils/chunks'
import DescriptionLoading from '#layers/factory/app/features/tasks/components/DescriptionLoading.vue'

export default asyncChunk(loadTaskDescription, DescriptionLoading)
