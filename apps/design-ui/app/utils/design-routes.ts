// Design's places (D41)
export const DESIGN_PATH = '/design'
export const designProjectPath = (project: string) => `${DESIGN_PATH}/projects/${project}`
export const designComponentPath = (project: string, component: string, story?: string) => `${designProjectPath(project)}/components/${component}${story ? `?story=${story}` : ''}`
export const designSessionPath = (id: string) => `${DESIGN_PATH}/sessions/${id}`
