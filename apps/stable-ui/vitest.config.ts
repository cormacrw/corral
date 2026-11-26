import { webTestConfig } from '../../packages/frontend/ui/vitest.shared.ts'

export default webTestConfig(new URL('./app', import.meta.url))
