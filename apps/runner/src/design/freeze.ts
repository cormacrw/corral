import type { DesignJob, DesignJobResult } from '@corral/contracts'
import { bundleContentType, bundlePath, unpackBundle } from '@corral/core'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { agentEnv } from '../stable/agent-process.ts'
import { exec } from '../stable/exec.ts'
import { errorText } from '../stable/util.ts'

type FreezeJob = Extract<DesignJob, { kind: 'version_freeze' }>
type Capture = Extract<DesignJobResult, { kind: 'version_freeze' }>['capture']

// Opens `url` and saves a PNG of it to `file`; close ends the browser
export interface Screenshotter {
  screenshot(url: string, file: string, signal: AbortSignal): Promise<void>
  close(): Promise<void>
}

const WIDTH = 1280
const HEIGHT = 800

// agent-browser, as designer runs take their screenshots (D20), in a browser
// session of its own so a designer's on this runner is left alone
export function agentBrowser(session: string): Screenshotter {
  const run = async (args: string[], signal: AbortSignal) => {
    const result = await exec('agent-browser', ['--session', session, ...args], { env: agentEnv(), signal, timeoutMs: 60_000 })
    if (result.code !== 0) throw new Error(`agent-browser ${args[0]} failed: ${(result.stderr || result.stdout).trim().slice(0, 2000)}`)
  }
  let sized = false
  return {
    async screenshot(url, file, signal) {
      if (!sized) await run(['set', 'viewport', String(WIDTH), String(HEIGHT)], signal)
      sized = true
      await run(['open', url], signal)
      await run(['wait', '--load', 'networkidle'], signal).catch(() => {})
      await run(['screenshot', '--full', file], signal)
    },
    async close() {
      await exec('agent-browser', ['--session', session, 'close'], { env: agentEnv(), timeoutMs: 30_000 }).catch(() => {})
    }
  }
}

// A version being frozen (D41): the frozen bundle served from memory on a
// loopback port, nothing checked out, and each covered story's viewer page
// opened and captured
export async function captureVersion(job: FreezeJob, signal: AbortSignal, browser: Screenshotter = agentBrowser(`corral-freeze-${job.freezeId}`)): Promise<Capture> {
  const scratch = await mkdtemp(join(tmpdir(), 'corral-freeze-'))
  const server = createServer()
  try {
    const files = unpackBundle(Buffer.from(job.bundle.dataBase64, 'base64'))
    server.on('request', (req, res) => {
      const path = bundlePath(decodeURIComponent(new URL(req.url ?? '/', 'http://localhost').pathname.slice(1)) || 'index.html')
      const data = path ? files.get(path) : undefined
      if (!data) return void res.writeHead(404).end()
      res.writeHead(200, { 'content-type': bundleContentType(path!) }).end(data)
    })
    await new Promise<void>((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`
    const deadline = AbortSignal.any([signal, AbortSignal.timeout(job.timeoutSeconds * 1000)])
    const screenshots = []
    for (const [i, story] of job.stories.entries()) {
      deadline.throwIfAborted()
      const file = join(scratch, `${i}.png`)
      await browser.screenshot(new URL(story.path, base).toString(), file, deadline)
      screenshots.push({ componentId: story.componentId, storyId: story.storyId, dataBase64: (await readFile(file)).toString('base64') })
    }
    return { status: 'succeeded', screenshots }
  } catch (error) {
    return { status: 'failed', error: signal.aborted ? 'Runner stopped' : errorText(error) || 'Taking the screenshots failed' }
  } finally {
    server.close()
    await browser.close()
    await rm(scratch, { recursive: true, force: true })
  }
}
