import { markRaw, shallowRef, type Component, type Ref } from 'vue'

// How the Inbox shows conversations waiting on you (D36). They're Reins', so
// Reins brings the panes and the delete, and registers them from its plugin;
// Factory never imports Reins. Their items come in through the Inbox's query
// (queries/inbox.ts, addInboxSource). Without Reins there are none.
export interface InboxThreads {
  // The selected thread: beside the list on the web, a screen of its own on a phone. Each takes `item`.
  pane: Component
  mobilePane: Component
  // Delete thread, with Undo: a thread waiting out its Undo stays hidden
  useDelete: () => { pending: Readonly<Ref<readonly string[]>>, remove: (sessionId: string) => void }
  // Where a thread that no longer waits on you can still be read, while `id` is set
  useGoneLink: (id: () => string | null) => Readonly<Ref<{ to: string, label: string } | null>>
}

const registered = shallowRef<InboxThreads | null>(null)

export function provideInboxThreads(threads: InboxThreads): void {
  registered.value = { ...threads, pane: markRaw(threads.pane), mobilePane: markRaw(threads.mobilePane) }
}

export function useInboxThreads(): Readonly<Ref<InboxThreads | null>> {
  return registered
}
