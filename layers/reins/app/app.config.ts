// Reins' place in the module rail, as Chat: talking to Juno, the agent for all of
// Corral (D36)
export default defineAppConfig({
  modules: [{ id: 'reins', label: 'Chat', icon: 'i-hugeicons-bubble-chat', to: '/chat', match: '/chat', order: -5 }]
})
