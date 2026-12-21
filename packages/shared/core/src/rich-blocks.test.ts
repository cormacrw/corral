import { describe, expect, it } from 'vitest'
import { HTML_BLOCK_MAX_BYTES, mediaMarkdown, parseChart, richBlockIssues, richBlocksToText } from './rich-blocks.ts'

const ID = '0b6d7d1e-2a4f-4c4e-9c7b-3f1a2b3c4d5e'

describe('parseChart', () => {
  it('accepts a chart with a value per label, keeping gaps', () => {
    const parsed = parseChart(JSON.stringify({ type: 'line', title: 'Lead time', labels: ['W1', 'W2', 'W3'], series: [{ name: 'p50', values: [3, null, 5] }], unit: 'h' }))
    expect(parsed).toEqual({ ok: true, chart: { type: 'line', title: 'Lead time', labels: ['W1', 'W2', 'W3'], series: [{ name: 'p50', values: [3, null, 5] }], unit: 'h' } })
  })

  it.each([
    ['not json', '{'],
    ['an unknown type', JSON.stringify({ type: 'radar', labels: ['a'], series: [{ name: 'x', values: [1] }] })],
    ['a series of the wrong length', JSON.stringify({ type: 'bar', labels: ['a', 'b'], series: [{ name: 'x', values: [1] }] })],
    ['a value that is not a number', JSON.stringify({ type: 'bar', labels: ['a'], series: [{ name: 'x', values: ['1'] }] })],
    ['a pie with two series', JSON.stringify({ type: 'pie', labels: ['a'], series: [{ name: 'x', values: [1] }, { name: 'y', values: [1] }] })],
    ['no labels', JSON.stringify({ type: 'bar', labels: [], series: [{ name: 'x', values: [] }] })]
  ])('refuses %s, saying why', (_case, text) => {
    const parsed = parseChart(text)
    expect(parsed.ok).toBe(false)
    expect(parsed.ok || parsed.error).toBeTruthy()
  })
})

describe('richBlocksToText', () => {
  it('replaces charts, diagrams and attached media with stand-ins, leaving other markdown', () => {
    const text = [
      'Results:',
      '```chart',
      JSON.stringify({ type: 'bar', title: 'Latency', labels: ['a'], series: [{ name: 'x', values: [1] }] }),
      '```',
      '```mermaid',
      'graph TD; A-->B',
      '```',
      `![login](attachment:${ID}) ${mediaMarkdown(ID, 'demo', 'video/mp4')}`,
      '![outside](https://example.com/x.png)',
      '```ts',
      'const x = 1',
      '```'
    ].join('\n')
    const plain = richBlocksToText(text)
    expect(plain).toContain('[chart: Latency]')
    expect(plain).toContain('[diagram]')
    expect(plain).toContain('[image: login]')
    expect(plain).toContain('[video: demo]')
    expect(plain).not.toContain('"series"')
    expect(plain).not.toContain('graph TD')
    expect(plain).toContain('![outside](https://example.com/x.png)')
    expect(plain).toContain('const x = 1')
  })
})

describe('richBlockIssues', () => {
  it('names each broken chart and passes good ones', () => {
    const good = '```chart\n{"type":"pie","labels":["a","b"],"series":[{"name":"x","values":[1,2]}]}\n```'
    const bad = '```chart\n{"type":"pie","labels":["a"],"series":[{"name":"x","values":[-1]}]}\n```'
    expect(richBlockIssues(`${good}\n\n${bad}`)).toEqual([expect.stringMatching(/^Chart 2: /)])
    expect(richBlockIssues(good)).toEqual([])
  })
})

describe('html blocks', () => {
  it('become a stand-in in plain text, named by the title when there is one', () => {
    const plain = richBlocksToText('Header:\n```html\n<title>Checkout  header</title><div class="bar">Cart</div>\n```\nand\n```html\n<p>Sidebar</p>\n```')
    expect(plain).toContain('[mockup: Checkout header]')
    expect(plain).toContain('[mockup]')
    expect(plain).not.toContain('<div')
    expect(plain).not.toContain('Sidebar')
  })

  it('are refused over the size cap, and pass at it', () => {
    const block = (bytes: number) => `\`\`\`html\n${'a'.repeat(bytes)}\n\`\`\``
    expect(richBlockIssues(block(HTML_BLOCK_MAX_BYTES))).toEqual([])
    expect(richBlockIssues(`${block(10)}\n\n${block(HTML_BLOCK_MAX_BYTES + 1)}`)).toEqual([expect.stringMatching(/^Html block 2: .*200 KB/)])
    // Bytes, not characters
    expect(richBlockIssues(block(0).replace('\n\n', `\n${'é'.repeat(HTML_BLOCK_MAX_BYTES / 2 + 1)}\n`))).toHaveLength(1)
  })
})

describe('mediaMarkdown', () => {
  it('marks videos so they render as video, and keeps the caption from breaking the link', () => {
    expect(mediaMarkdown(ID, 'a [b]', 'image/png')).toBe(`![a b](attachment:${ID})`)
    expect(mediaMarkdown(ID, 'clip', 'video/mp4')).toBe(`![clip](attachment:${ID} "video")`)
  })
})
