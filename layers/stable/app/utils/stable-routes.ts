// Stable's places. Factory links here for machines, so it reads them from
// this file too. Agents are Factory's pages, shown under Stable (D34): their
// code and data stay in Factory, at /stable/agents.
export const STABLE_PATH = '/stable'

export const STABLE_SECTIONS = [
  { label: 'Machines', icon: 'i-hugeicons-server-stack-01', to: STABLE_PATH, exact: true },
  { label: 'Agents', icon: 'i-hugeicons-user-multiple', to: `${STABLE_PATH}/agents`, exact: false }
] as const
