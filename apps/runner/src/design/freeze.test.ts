import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { inspectBundle, packBundle } from '../bundle.ts'
import { captureVersion, type Screenshotter } from './freeze.ts'

let dir: string
afterEach(async () => {
  if (dir) await rm(dir, { recursive: true, force: true })
})

async function bundle(files: Record<string, string>): Promise<string> {
  dir = await mkdtemp(join(tmpdir(), 'freeze-test-'))
  for (const [name, text] of Object.entries(files)) {
    await mkdir(join(dir, name, '..'), { recursive: true })
    await writeFile(join(dir, name), text)
  }
  const inspected = await inspectBundle(dir)
  if (!inspected.ok) throw new Error('bad bundle')
  const packed = await packBundle(inspected.result)
  if (!packed.ok) throw new Error('bad pack')
  return packed.result.dataBase64
}

// Writes what the page served as the "screenshot"
function fetching(closed: string[]): Screenshotter {
  return {
    async screenshot(url, file) {
      const res = await fetch(url)
      await writeFile(file, `${res.status}:${await res.text()}`)
    },
    async close() {
      closed.push('closed')
    }
  }
}

describe('captureVersion (D41)', () => {
  it('serves the frozen bundle and captures each covered story\'s viewer page', async () => {
    const closed: string[] = []
    const dataBase64 = await bundle({ 'index.html': 'catalog', 'stories/a.html': 'Story A', 'stories/b.html': 'Story B' })
    const capture = await captureVersion({
      kind: 'version_freeze', freezeId: 'f1', timeoutSeconds: 30, bundle: { dataBase64 },
      stories: [{ componentId: 'alert', storyId: 'a', path: 'stories/a.html' }, { componentId: 'alert', storyId: 'b', path: 'stories/b.html' }]
    }, new AbortController().signal, fetching(closed))
    expect(capture.status).toBe('succeeded')
    if (capture.status !== 'succeeded') return
    expect(capture.screenshots.map(s => [s.storyId, Buffer.from(s.dataBase64, 'base64').toString()])).toEqual([['a', '200:Story A'], ['b', '200:Story B']])
    expect(closed).toEqual(['closed'])
  })

  it('fails the job when a screenshot can\'t be taken', async () => {
    const dataBase64 = await bundle({ 'index.html': 'catalog' })
    const capture = await captureVersion({
      kind: 'version_freeze', freezeId: 'f2', timeoutSeconds: 30, bundle: { dataBase64 },
      stories: [{ componentId: 'alert', storyId: 'a', path: 'stories/a.html' }]
    }, new AbortController().signal, { screenshot: async () => { throw new Error('browser crashed') }, close: async () => {} })
    expect(capture).toEqual({ status: 'failed', error: expect.stringContaining('browser crashed') })
  })
})
