import { describe, expect, it } from 'vitest'
import { markdownToPlainText } from '#layers/factory/app/utils/markdown'

describe('markdownToPlainText', () => {
  it('shows charts, diagrams and media as stand-ins, never their source', () => {
    const plain = markdownToPlainText([
      'Done, **see below**.',
      '```chart\n{"type":"line","title":"Latency","labels":["a"],"series":[{"name":"p95","values":[3]}]}\n```',
      '```mermaid\ngraph TD; A-->B\n```',
      '![run](attachment:11111111-1111-4111-8111-111111111111 "video")'
    ].join('\n\n'))
    expect(plain).toContain('see below')
    expect(plain).toContain('Latency')
    expect(plain).not.toContain('"labels"')
    expect(plain).not.toContain('A-->B')
    expect(plain).not.toContain('attachment:')
  })
})
