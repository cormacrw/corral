import { hostDetails, hostUsage } from './stable/host.ts'
import { printReady, shortenHome } from '@corral/contracts/banner'
import { startDesign } from './design/index.ts'
import { loadConfig, startFactory } from './factory/index.ts'
import { ToolServer } from './factory/mcp.ts'
import { agentCapability } from './stable/agent/index.ts'
import { StableConnection } from './stable/connection.ts'
import { Credentials } from './stable/credential.ts'
import { gitAuthorWarning } from './stable/config.ts'
import { loadRunnerId } from './stable/identity.ts'
import { detectResources } from './stable/resources.ts'
import { createRuntimes } from './stable/runtimes.ts'
import { installSkills, pinnedSkillsDir, skillTargets } from './stable/skills.ts'
import { UpdateStatus } from './stable/update-status.ts'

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

const host = hostDetails(config.dataDir)
let announced = false
const connection = new StableConnection(config.stableUrl, { runnerId, name: config.name }, {
  capacity: async (refresh) => {
    // signedIn() runs the CLI check when asked to, or when no recent full result can be reused
    const [signedIn, usage] = await Promise.all([runtimes.signedIn(refresh), hostUsage(config.dataDir)])
    return {
      slots: config.slots, slotSource: config.slotSource, roles: config.roles,
      host: { ...host, ...usage },
      clis: runtimes.clis, runtimes: signedIn
    }
  },
  details: async () => ({ host: await hostUsage(config.dataDir), clis: runtimes.clis }),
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

const toolServer = new ToolServer()
await toolServer.start()

const apps = [
  await startFactory(connection, config, runtimes, toolServer),
  // Reins, the agent for all of Corral (docs/reins.md): its turns need no runner code of its own
  await agentCapability('reins', { connection, config, runtimes, toolServer }),
  // Library, the living documentation store (docs/library.md): its librarian's
  // turns and GitHub reads, with no runner code of its own either
  await agentCapability('library', { connection, config, runtimes, toolServer })
]
const design = startDesign(connection, config)
if (design) apps.push(design)
connection.start()

// Docker sends SIGTERM on stop: agents get the grace period, then each app
// hears its runs were interrupted (PRD §9.3)
let shuttingDown = false
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, () => {
    if (shuttingDown) process.exit(1)
    shuttingDown = true
    void Promise.allSettled(apps.map(app => app.shutdown()))
      .then(() => toolServer.close())
      .finally(() => {
        connection.close()
        // Let the close frame flush before exiting
        setTimeout(() => process.exit(0), 50).unref()
      })
  })
}
