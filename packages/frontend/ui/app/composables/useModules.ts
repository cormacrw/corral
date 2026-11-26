import { moduleFor, sortModules, type AppModule } from '#layers/ui/app/utils/modules'

// The registered modules in rail order, and the one the route is in
export function useModules() {
  const config = useAppConfig()
  const route = useRoute()
  const modules = computed(() => sortModules((config.modules ?? []) as AppModule[]))
  const active = computed(() => moduleFor(route.path, modules.value))
  return { modules, active }
}
