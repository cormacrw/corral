import { printReady, shortenHome } from '@corral/contracts/banner'
import { loadConfig, startFactory } from '@corral/factory-runner'
import { agentCapability } from '@corral/stable-runner/agent'
import { StableConnection } from '@corral/stable-runner/connection'
import { Credentials } from '@corral/stable-runner/credential'
import { gitAuthorWarning } from '@corral/stable-runner/config'
import { loadRunnerId } from '@corral/stable-runner/identity'
import { detectResources } from '@corral/stable-runner/resources'
import { createRuntimes } from '@corral/stable-runner/runtimes'
import { installSkills, pinnedSkillsDir, skillTargets } from '@corral/stable-runner/skills'
import { UpdateStatus } from '@corral/stable-runner/update-status'

// A runner on the Stable network (D34): one connection to Stable, the agent
// CLIs every app shares, and each app's code as a capability. Another app's
// runner code is one more start…() call here; an app that only runs agent
// turns gets the generic agent capability instead (D36).
const config = loadConfig(process.env, await detectResources())
const warning = gitAuthorWarning(config)
if (warning) console.warn(`Warning: ${warning}`)
const runtimes = createRuntimes(config)
await installSkills(pinnedSkillsDir, skillTargets(runtimes))
const runnerId = await loadRunnerId(config.dataDir)
const credentials = await Credentials.load(config.dataDir, { joinToken: config.joinToken, runnerToken: config.runnerToken })

let announced = false
const connection = new StableConnection(config.stableUrl, { runnerId, name: config.name }, {
  capacity: async () => ({ slots: config.slots, slotSource: config.slotSource, roles: config.roles, runtimes: await runtimes.signedIn() }),
  onStatus(status, detail) {
    if (status === 'connected') {
      printReady('Corral runner connected', {
        Stable: config.stableUrl.href,
        Name: config.name,
        Takes: `${config.roles.join(', ')} (${config.slots} at once)`,
        Data: shortenHome(config.dataDir)
      })
      announced = true
    } else if (announced) {
      console.log(`Runner lost Stable (${detail}); reconnecting…`)
      announced = false
    }
  }
}, credentials, new UpdateStatus(config.dataDir, config.buildSha, config.autoUpdate))

const apps = [
  await startFactory(connection, config, runtimes),
  // Reins, the agent for all of Corral (docs/reins.md): its turns need no runner code of its own
  await agentCapability('reins', { connection, config, runtimes }),
  // Library, the living documentation store (docs/library.md): its librarian's
  // turns and GitHub reads, with no runner code of its own either
  await agentCapability('library', { connection, config, runtimes })
]
connection.start()

// Docker sends SIGTERM on stop: agents get the grace period, then each app
// hears its runs were interrupted (PRD §9.3)
let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    if (shuttingDown) process.exit(1)
    shuttingDown = true
    void Promise.all(apps.map(app => app.shutdown())).finally(() => {
      connection.close()
      process.exit(0)
    })
  })
}
