// Design's places (D41)
export const DESIGN_PATH = '/design'
export const designProjectPath = (project: string) => `${DESIGN_PATH}/projects/${project}`
export const designComponentPath = (project: string, component: string, story?: string) => `${designProjectPath(project)}/components/${component}${story ? `?story=${story}` : ''}`
export const designSessionPath = (id: string) => `${DESIGN_PATH}/sessions/${id}`

// A file of a project's catalog bundle, for a sandboxed iframe only (D41):
// the server sends it with the sandbox CSP, never as part of Corral's pages
export const catalogFileUrl = (project: string, path: string) =>
  `/api/design/projects/${encodeURIComponent(project)}/catalog/${path.split('/').map(encodeURIComponent).join('/')}`

// A file of a session's preview: one address per session, whatever turn's
// bundle it serves now (D41), for a sandboxed iframe only
export const sessionPreviewUrl = (id: string, path: string) =>
  `/api/design/sessions/${encodeURIComponent(id)}/preview/${path.split('/').map(encodeURIComponent).join('/')}`
