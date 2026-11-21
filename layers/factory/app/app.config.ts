// Factory's place in the module rail. It's the default module: it owns every
// path no other module claims, so its URLs stay where they always were.
export default defineAppConfig({
  modules: [{ id: 'factory', label: 'Factory', icon: 'i-hugeicons-factory-01', to: '/home', match: '/', order: 0 }]
})
