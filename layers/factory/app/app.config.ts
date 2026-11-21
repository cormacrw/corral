// Factory's place in the module rail. It's the default module: it owns every
// path no other module claims, so its URLs stay where they always were.
export default defineAppConfig({
  modules: [
    { id: 'factory', label: 'Factory', icon: 'i-hugeicons-factory-01', to: '/home', match: '/', order: 0 },
    // Factory's Inbox, a module of its own at the top: what needs you, across projects
    { id: 'inbox', label: 'Inbox', icon: 'i-hugeicons-inbox', to: '/inbox', match: '/inbox', order: -10 },
    // Plan: talking to the PM, who is meant to act across every app, not only Factory
    { id: 'plan', label: 'Plan', icon: 'i-hugeicons-message-01', to: '/plan', match: '/plan', order: -5 }
  ]
})
