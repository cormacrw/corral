// Stable's places. Factory links here for machines, so it reads them from
// this file too. Agents are Factory's pages, shown under Stable (D34): their
// code and data stay in Factory, under /stable.
export const STABLE_PATH = '/stable'

export const DASHBOARD = { label: 'Dashboard', icon: 'i-hugeicons-dashboard-square-02', to: `${STABLE_PATH}/dashboard`, exact: true } as const
export const AGENTS = { label: 'Agents', icon: 'i-hugeicons-user-multiple', to: `${STABLE_PATH}/agents`, exact: false } as const
export const machinePath = (id: string) => `${STABLE_PATH}/machines/${encodeURIComponent(id)}`

export const STABLE_SECTIONS = [
  DASHBOARD,
  { label: 'Machines', icon: 'i-hugeicons-server-stack-01', to: STABLE_PATH, exact: true },
  AGENTS
] as const
