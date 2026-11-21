import { SETUP_STEP_TIMEOUTS } from '@corral/contracts'
import { openRepo as openClone, type Repo } from '@corral/stable-runner/repos'

export { remoteRef, type Repo } from '@corral/stable-runner/repos'

// A repository's bare clone (@corral/stable-runner/repos), with Factory's
// limits for fetching and pushing
export function openRepo(dataDir: string, repository: string): Repo {
  return openClone(dataDir, repository, SETUP_STEP_TIMEOUTS)
}
