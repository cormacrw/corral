// The docked flyout opens with ?task=COR-29 or ?delivery=<id> on the current
// page (design/task.md), so it survives reloads and links can be shared.
// On a Plan session, a bare ?plan shows the session's latest plan.
// It shows one thing at a time: opening a task closes a delivery and back.
//
// Opening adds a browser history entry, so Back returns to what was open
// before (a delivery, after opening one of its tasks). An entry opened from
// another flyout item is marked, and the flyout shows its own back arrow.
// Opening that happens on its own (the Inbox following the selected item)
// replaces the entry instead.
//
// Mobile has no flyout (design/mobile.md): opening a task or delivery goes to
// its page. Opening that replaces the entry still sets the query, so a page
// following a selection doesn't navigate away by itself.
import { inject, provide, type InjectionKey } from 'vue'
import { deliveryPath, taskPath } from '#layers/factory/app/utils/routes'

// What the screen around a link shows these items in: a docked flyout on
// desktop, or on a phone its own bottom sheets (a Plan thread), so opening
// from inside it stays on that screen. Provided by the component rendering
// TaskFlyout or PlanSheets, for everything inside it.
interface FlyoutHost {
  docked: () => boolean
  sheets: boolean
}
const FLYOUT_HOST: InjectionKey<FlyoutHost> = Symbol('flyout-host')

export function provideFlyoutHost({ docked = () => false, sheets = false }: Partial<FlyoutHost>): void {
  provide(FLYOUT_HOST, { docked, sheets })
}
export const useFlyoutHost = (): FlyoutHost => inject(FLYOUT_HOST, { docked: () => false, sheets: false })

// Where a task or delivery's detail shows: docked beside a page, as its own page,
// or as a phone screen
export type DetailMode = 'flyout' | 'page' | 'mobile'

interface OpenOptions {
  replace?: boolean
}

export function useTaskFlyout() {
  const route = useRoute()
  const router = useRouter()
  const device = useDevice()
  const { sheets } = useFlyoutHost()
  const toPage = (options: OpenOptions) => device.isMobile.value && !options.replace && !sheets
  const ref = computed(() => typeof route.query.task === 'string' ? route.query.task : null)
  const delivery = computed(() => typeof route.query.delivery === 'string' ? route.query.delivery : null)
  const plan = computed(() => 'plan' in route.query)
  // history.state isn't reactive; reading the route makes this recompute
  const canGoBack = computed(() => {
    void route.fullPath
    return import.meta.client && window.history.state?.flyoutBack === true
  })

  function go(query: typeof route.query, options: OpenOptions) {
    // Only an entry that replaced one flyout item with another has a flyout to go back to
    const flyoutBack = Boolean(ref.value || delivery.value || plan.value)
    if (options.replace) void router.replace({ query, state: { flyoutBack: canGoBack.value } })
    else void router.push({ query, state: { flyoutBack } })
  }
  function open(taskRef: string, options: OpenOptions = {}) {
    if (toPage(options)) return void router.push(taskPath(taskRef))
    const { delivery: _delivery, plan: _plan, ...rest } = route.query
    go({ ...rest, task: taskRef }, options)
  }
  function openDelivery(parentId: string, options: OpenOptions = {}) {
    if (toPage(options)) return void router.push(deliveryPath(parentId))
    const { task: _task, plan: _plan, ...rest } = route.query
    go({ ...rest, delivery: parentId }, options)
  }
  function openPlan(options: OpenOptions = {}) {
    const { task: _task, delivery: _delivery, ...rest } = route.query
    go({ ...rest, plan: null }, options)
  }
  function close() {
    const { task: _task, delivery: _delivery, plan: _plan, ...rest } = route.query
    return router.replace({ query: rest })
  }
  function back() {
    router.back()
  }
  function toggle(taskRef: string) {
    if (ref.value === taskRef) close()
    else open(taskRef)
  }
  function toggleDelivery(parentId: string) {
    if (delivery.value === parentId) close()
    else openDelivery(parentId)
  }
  return { ref, delivery, plan, canGoBack, open, openDelivery, openPlan, close, back, toggle, toggleDelivery }
}
