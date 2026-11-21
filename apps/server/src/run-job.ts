const RUN_TIMEOUT_SECONDS = 60 * 60

interface JobProject { id: string, repository: string, defaultBranch: string }

// What every developer, designer and reviewer job carries: the run it is
// fenced by, where it works, and a fresh session with the run time limit
export function workerJob(run: { id: string, number: number, leaseEpoch: number | null }, runtime: string, project: JobProject) {
  return {
    runId: run.id, runNumber: run.number, leaseEpoch: run.leaseEpoch!, runtime,
    projectId: project.id, repository: project.repository, defaultBranch: project.defaultBranch,
    planSessionId: null, agentSessionId: null, fallbackPrompt: null, model: null, timeoutSeconds: RUN_TIMEOUT_SECONDS
  }
}
