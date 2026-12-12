import { h } from 'vue'
import { Skeleton } from '#layers/ui/app/components/ui/skeleton'
import { asyncChunk } from '#layers/factory/app/utils/chunks'
import { loadTaskDescription } from '#layers/factory/app/features/tasks/utils/chunks'

const Loading = () => h('div', { class: 'flex flex-col gap-2 py-1' }, [
  h(Skeleton, { class: 'h-4 w-full' }),
  h(Skeleton, { class: 'h-4 w-5/6' })
])

export default asyncChunk(loadTaskDescription, Loading)
