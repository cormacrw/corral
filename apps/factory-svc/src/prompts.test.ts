import { HUMAN_DECISIONS_NOTE } from '@corral/core'
import { describe, expect, it } from 'vitest'
import { cappedBranchDiff, designerPrompt, designerRevisionPrompt, developerCheckScope, developerPrompt, developerRevisionPrompt, deliveryFixCheckScope, deliveryFixPrompt, deliveryReviewCiSection, deliveryReviewPrompt, reviewerPrompt, type PromptTask } from './prompts.ts'

// These tests check what a prompt is built from: the data it carries, and which
// conditional sections it has. The wording itself is left free to change.

const task: PromptTask = {
  ref: 'TA-1', title: 'Login', description: null, branch: 'corral/ta-1-login', defaultBranch: 'main',
  reviewRounds: 0, reviewRoundCap: 3, criteria: [{ id: 'c1', text: 'Works' }], comments: [], attachments: []
}
const review = { ...task, headSha: 'abc', prUrl: null, evidence: [], previousFeedback: null, requiredChecks: ['ci'] }

describe('implementation plan', () => {
  const doc = (text: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
  const planned = { description: doc('Let people sign in.'), implementationPlan: doc('Edit src/login.ts and keep the session cookie.') }

  it.each([
    ['developer', developerPrompt({ ...task, ...planned }, 'Victor')],
    ['reviewer', reviewerPrompt({ ...review, ...planned }, 'Rita')]
  ])('follows the task description in the %s prompt', (_name, prompt) => {
    const description = prompt.indexOf('Let people sign in.')
    const heading = prompt.indexOf('## Implementation plan')
    expect(description).toBeGreaterThan(-1)
    expect(heading).toBeGreaterThan(description)
    expect(prompt.indexOf('Edit src/login.ts and keep the session cookie.')).toBeGreaterThan(heading)
  })

  it.each([null, { type: 'doc', content: [] }])('is left out when the task has none (%j)', (implementationPlan) => {
    expect(developerPrompt({ ...task, implementationPlan }, 'Victor')).not.toContain('## Implementation plan')
    expect(reviewerPrompt({ ...review, implementationPlan }, 'Rita')).not.toContain('## Implementation plan')
  })
})

describe('developer and reviewer attachments', () => {
  const attachments = [
    { id: '11111111-1111-4111-8111-111111111111', fileName: 'mockup.png', foundIn: ['the description'] },
    { id: '22222222-2222-4222-8222-222222222222', fileName: 'bug.jpg', foundIn: ['a comment by human (2026-10-01T00:00:00.000Z)'] }
  ]

  it.each([
    ['developer', developerPrompt({ ...task, attachments }, 'Victor')],
    ['reviewer', reviewerPrompt({ ...review, attachments }, 'Rita')]
  ])('lists each image with where it was found for the %s', (_name, prompt) => {
    for (const attachment of attachments) {
      expect(prompt).toContain(attachment.id)
      expect(prompt).toContain(`"${attachment.fileName}"`)
      expect(prompt).toContain(attachment.foundIn[0])
    }
    expect(prompt).toContain('get_attachment')
  })

  it('adds nothing when there are none', () => {
    expect(developerPrompt(task, 'Victor')).not.toContain('get_attachment')
    expect(reviewerPrompt(review, 'Rita')).not.toContain('get_attachment')
  })

  describe('pinned human comments', () => {
    const comments = [
      { author: 'Human', body: 'Use the existing API', pinned: true, createdAt: new Date('2026-10-01T00:00:00.000Z') },
      { author: 'Rita', body: 'Pinned by the reviewer', pinned: true, createdAt: new Date('2026-10-02T00:00:00.000Z') }
    ]

    it.each([
      ['task', reviewerPrompt({ ...review, comments }, 'Rita')],
      ['rebase', reviewerPrompt({ ...review, comments, rebaseOnly: true, approvedHeadSha: 'old' }, 'Rita')],
      ['spike', reviewerPrompt({ ...review, comments, spike: true, branch: null }, 'Rita')],
      ['design', reviewerPrompt({ ...review, comments, design: { version: 1 } }, 'Rita')]
    ])('are context, not instructions, for the %s reviewer', (_name, prompt) => {
      for (const fact of ['Human', '2026-10-01T00:00:00.000Z', 'Use the existing API', 'Rita', 'Pinned by the reviewer']) expect(prompt).toContain(fact)
      expect(prompt).not.toContain('## Human instructions')
    })

    it.each([
      ['developer', developerPrompt({ ...task, comments }, 'Victor')],
      ['resumed developer', developerRevisionPrompt({ ...task, comments }, [])],
      ['designer', designerPrompt({ ...task, comments, design: { version: null } }, 'Dee')],
      ['resumed designer', designerRevisionPrompt({ ...task, comments, design: { version: 1 } }, [])]
    ])('are instructions for the %s', (_name, prompt) => {
      expect(prompt).toContain('## Human instructions')
      expect(prompt).toContain('Use the existing API')
    })
  })
})

// D19: a spike's agents work on findings, not a branch and a PR
describe('spike prompts', () => {
  const spike: PromptTask = { ...task, ref: 'TA-2', title: 'Which queue?', branch: null, spike: true, reviewRoundCap: 5, criteria: [{ id: 'c1', text: 'Names a queue' }] }
  const spikeReview = { ...spike, headSha: 'findings-r1', prUrl: null, evidence: [], previousFeedback: null, requiredChecks: ['ci'], findings: '**Answer:** Use pg-boss.' }

  it('has the developer report findings against the criteria, with no PR', () => {
    const prompt = developerPrompt(spike, 'Victor')
    expect(prompt).toContain('TA-2')
    expect(prompt).toContain('Which queue?')
    expect(prompt).toContain('[c1] Names a queue')
    expect(prompt).toContain('"findings_reported"')
    expect(prompt).not.toContain('pr_opened')
  })

  it('changes a revision round without moving it onto the PR path', () => {
    const revision = developerPrompt({ ...spike, reviewRounds: 1 }, 'Victor')
    expect(revision).not.toBe(developerPrompt(spike, 'Victor'))
    expect(revision).not.toContain('pr_updated')
  })

  it('shows the reviewer the findings, with no diff or head', () => {
    const prompt = reviewerPrompt(spikeReview, 'Rita')
    expect(prompt).toContain('TA-2')
    expect(prompt).toContain('**Answer:** Use pg-boss.')
    expect(prompt).not.toContain('git diff')
    expect(prompt).not.toContain('findings-r1')
  })

  it('leaves plain task prompts on the PR path', () => {
    const plain = { ...spike, branch: 'corral/ta-2-queue', spike: false }
    expect(developerPrompt(plain, 'Victor')).toContain('"pr_opened"')
    expect(developerPrompt(plain, 'Victor')).not.toContain('findings_reported')
    const plainReview = reviewerPrompt({ ...spikeReview, ...plain, headSha: 'abc' }, 'Rita')
    expect(plainReview).toContain('main...HEAD')
    expect(plainReview).not.toContain('Use pg-boss')
  })
})

// D38: the Library learns why a change is the way it is from the PR
// description, so the reviewer is shown the developer's summary to judge it
describe('the developer\'s summary in the reviewer prompt', () => {
  it('shows what the developer reported', () => {
    const prompt = reviewerPrompt({ ...review, developerSummary: 'Kept the cookie because tokens broke SSO.' }, 'Rita')
    expect(prompt).toContain('Kept the cookie because tokens broke SSO.')
  })

  it('adds no section when nothing was reported', () => {
    const withSummary = reviewerPrompt({ ...review, developerSummary: 'Reasons.' }, 'Rita')
    const without = reviewerPrompt({ ...review, developerSummary: null }, 'Rita')
    expect(withSummary.split('\n## ').length).toBe(without.split('\n## ').length + 1)
  })
})

describe('prompts for a repository with no wiki (D38)', () => {
  it.each([
    ['developer', developerPrompt(task, 'Victor')],
    ['developer revision', developerPrompt({ ...task, reviewRounds: 1 }, 'Victor')],
    ['reviewer', reviewerPrompt(review, 'Rita')]
  ])('never sends the %s to a wiki', (_name, prompt) => {
    expect(prompt).not.toMatch(/wiki/i)
  })
})

describe('reviewer evidence list', () => {
  it('shows the text of a note inline, and files by name (D21)', () => {
    const prompt = reviewerPrompt({
      ...review,
      criteria: [{ id: 'c1', text: 'Login works as before' }, { id: 'c2', text: 'Shows the form' }],
      evidence: [
        { id: 'e1', criterionId: 'c1', kind: 'note', note: 'No behaviour change: only moved code.\nSee src/login.ts:12.', fileName: null },
        { id: 'e2', criterionId: 'c2', kind: 'screenshot', note: 'The form', fileName: 'form.png' }
      ]
    }, 'Rita')
    expect(prompt).toContain('No behaviour change: only moved code.')
    expect(prompt).toContain('See src/login.ts:12.')
    expect(prompt).toMatch(/e2\b.*form\.png.*c2/)
  })
})

describe('reviewer gates (D26)', () => {
  it('names the required checks when the project has them', () => {
    const prompt = reviewerPrompt({ ...review, requiredChecks: ['ci', 'e2e'] }, 'Rita')
    expect(prompt).toContain('e2e')
    expect(reviewerPrompt(review, 'Rita')).not.toContain('e2e')
  })

  it('gives a different gates section with no required CI, naming no tools', () => {
    const none = reviewerPrompt({ ...review, requiredChecks: [] }, 'Rita')
    expect(none).not.toBe(reviewerPrompt(review, 'Rita'))
    expect(none).not.toMatch(/pnpm|TURBO/)
  })

  it('stays out of spikes and designs, which have no diff to gate', () => {
    for (const extra of [{ spike: true }, { design: { version: 1 } }]) {
      expect(reviewerPrompt({ ...review, ...extra, requiredChecks: [] }, 'Rita')).not.toContain('## Gates')
    }
    expect(reviewerPrompt({ ...review, requiredChecks: [] }, 'Rita')).toContain('## Gates')
  })
})

describe('how much a developer checks locally', () => {
  it('follows the project\'s required checks', () => {
    expect(developerCheckScope([])).toBeNull()
    expect(developerCheckScope(['ci'])).toBe('targeted')
    expect(deliveryFixCheckScope('conflict', ['ci'])).toBe('none')
    expect(deliveryFixCheckScope('ci', ['ci'])).toBe('targeted')
    expect(deliveryFixCheckScope('review', ['ci'])).toBe('targeted')
    expect(deliveryFixCheckScope('conflict', [])).toBeNull()
  })

  it('gives each scope its own instructions, on first attempts and revision rounds', () => {
    const scopes = [null, 'targeted', 'none'] as const
    const first = scopes.map(checkScope => developerPrompt({ ...task, checkScope }, 'Tam'))
    const revision = scopes.map(checkScope => developerRevisionPrompt({ ...task, checkScope, reviewRounds: 2 }, []))
    expect(new Set(first).size).toBe(3)
    expect(new Set(revision).size).toBe(3)
  })

  it('starts a CI fix round from what failed', () => {
    const failure = [{ name: 'Unit tests', url: null, step: 'Test', excerpt: 'FAIL src/a.test.ts' }]
    const prompt = developerRevisionPrompt({ ...task, checkScope: 'targeted', reviewRounds: 1, ciFailures: failure }, [])
    expect(prompt).toContain('FAIL src/a.test.ts')
  })

  it('gives a spike the same instructions whatever the scope', () => {
    const spike = { ...task, spike: true }
    expect(developerPrompt({ ...spike, checkScope: 'targeted' }, 'Tam')).toBe(developerPrompt({ ...spike, checkScope: null }, 'Tam'))
  })

  it('changes a task fix only when the project has required CI', () => {
    const input = { agentName: 'Tam', deliveryTitle: 'E', goal: '', brief: '', branch: 'c', deliveryBranch: 'e', target: 'main', ontoSha: 'abc', files: [], failures: [], decisions: [] }
    expect(deliveryFixPrompt({ ...input, fix: 'ci', requiredChecks: [] })).not.toBe(deliveryFixPrompt({ ...input, fix: 'ci', requiredChecks: ['ci'] }))
  })

  it('never names a repository\'s tools', () => {
    for (const checkScope of [null, 'targeted', 'none'] as const) {
      for (const prompt of [developerPrompt({ ...task, checkScope }, 'Tam'), developerRevisionPrompt({ ...task, checkScope, reviewRounds: 1 }, []), developerPrompt({ ...task, checkScope, rebaseOnly: true }, 'Tam')]) {
        expect(prompt).not.toMatch(/pnpm|Postgres|Turbo/)
      }
    }
  })
})

describe('rebase-only developer prompts', () => {
  it('limits fresh and resumed sessions to the rebase, even after revision rounds', () => {
    const rebase = { ...task, rebaseOnly: true, approvedHeadSha: 'approved-head', reviewRounds: 3, defaultBranch: 'delivery/release' }
    for (const prompt of [developerPrompt(rebase, 'Tam'), developerRevisionPrompt(rebase, [])]) {
      expect(prompt).toContain('approved-head')
      expect(prompt).toContain('origin/delivery/release')
      expect(prompt).toContain('pr_rebased')
      expect(prompt).toContain('conflictedFiles')
      expect(prompt).toContain('trivial')
      expect(prompt).toContain('needs_review')
      expect(prompt).not.toContain('pr_updated')
    }
  })
})

describe('rebase review prompts', () => {
  const rebase = { ...review, ref: 'TA-2', branch: 'corral/ta-2', rebaseOnly: true, approvedHeadSha: 'approved-head', headSha: 'new-head', criteria: [] }

  it('gives the developer\'s choice and conflicted files', () => {
    const prompt = reviewerPrompt({ ...rebase, rebaseReport: { review: 'trivial', conflictedFiles: ['app.ts'] } }, 'Rita')
    expect(prompt).toContain('trivial')
    expect(prompt).toContain('app.ts')
  })

  it('names each failed server check and its files', () => {
    const plain = reviewerPrompt(rebase, 'Rita')
    const prompt = reviewerPrompt({ ...rebase, rebaseCheckFailures: [
      { condition: 'changes_outside_conflicts', files: ['billing.ts'] },
      { condition: 'project_docs_changed', files: ['docs/decisions.md', 'CLAUDE.md'] }
    ] }, 'Rita')
    for (const file of ['`billing.ts`', '`docs/decisions.md`, `CLAUDE.md`']) {
      expect(prompt).toContain(file)
      expect(plain).not.toContain(file)
    }
  })
})

describe('continuing a stopped run', () => {
  const stoppedRun = { number: 12, reason: 'The run hit its time limit of 60 minutes', wipSha: 'abc123def' }

  it('says nothing after a run that reported', () => {
    expect(developerPrompt(task, 'Dev')).not.toContain('stopped')
    expect(developerRevisionPrompt(task, [])).not.toContain('stopped')
  })

  it.each([
    ['developer', developerPrompt({ ...task, stoppedRun }, 'Dev')],
    ['designer', designerPrompt({ ...task, stoppedRun, design: { version: null } }, 'Dev')],
    ['resumed developer', developerRevisionPrompt({ ...task, stoppedRun }, [])],
    ['resumed designer', designerRevisionPrompt({ ...task, stoppedRun, design: { version: 1 } }, [])]
  ])('names the run, the stop reason and the WIP commit for the %s', (_name, prompt) => {
    expect(prompt).toContain('#12')
    expect(prompt).toContain(stoppedRun.reason)
    expect(prompt).toContain('`abc123def`')
  })

  it('names no commit when the stopped run saved none', () => {
    const prompt = developerPrompt({ ...task, stoppedRun: { ...stoppedRun, wipSha: null } }, 'Dev')
    expect(prompt).toContain(stoppedRun.reason)
    expect(prompt).not.toContain('abc123def')
  })
})

describe('human decisions contract (D11)', () => {
  const decisions = { ...task, ref: 'TA-2', branch: 'corral/ta-2', approvedHeadSha: 'approved-head', criteria: [] }

  it.each([
    ['developer', developerPrompt(decisions, 'Tam')],
    ['spike developer', developerPrompt({ ...decisions, spike: true, branch: null }, 'Tam')],
    ['designer', designerPrompt({ ...decisions, design: { version: null } }, 'Dee')],
    ['rebase developer', developerRevisionPrompt({ ...decisions, rebaseOnly: true }, [])],
    ['PR-free rebase developer', developerRevisionPrompt({ ...decisions, rebaseOnly: true, prFree: true }, [])],
    ['rebase reviewer', reviewerPrompt({ ...review, ...decisions, headSha: 'new-head', rebaseOnly: true }, 'Rae')]
  ])('is in the %s prompt', (_name, prompt) => {
    expect(prompt).toContain(HUMAN_DECISIONS_NOTE)
  })
})

describe('integration review prompts', () => {
  const input = { agentName: 'Vera', title: 'Saved searches', context: { parentId: 'e' }, target: 'main', headSha: 'abc123', requiredChecks: ['ci'], targetFiles: [], lastReview: null }

  it('changes the gates with the project\'s required CI', () => {
    expect(deliveryReviewPrompt({ ...input, requiredChecks: [] })).not.toBe(deliveryReviewPrompt(input))
  })

  it('covers the whole task the first time, and what changed since on a repeat', () => {
    expect(deliveryReviewPrompt(input)).toContain('git diff origin/main...HEAD')
    const repeat = deliveryReviewPrompt({ ...input, lastReview: { headSha: 'old999', summary: 'The UI sends the wrong field', outcome: 'changes_requested', fixes: ['Renamed the field'] } })
    expect(repeat).toContain('The UI sends the wrong field')
    expect(repeat).toContain('git diff old999..HEAD')
    expect(repeat).not.toContain('git diff origin/main...HEAD')
  })

  it('shows the files only the target changed', () => {
    const adapted = deliveryReviewPrompt({ ...input, lastReview: { headSha: 'old999', summary: 'Fine', outcome: 'changes_requested', fixes: [] }, targetFiles: [{ path: 'src/main-only.ts', diff: '+adapted', truncated: true }] })
    expect(adapted).toContain('+adapted')
    expect(adapted).toContain('src/main-only.ts')
    expect(deliveryReviewPrompt(input)).not.toContain('src/main-only.ts')
  })

  it('fences each target-only diff so the diff can\'t close it', () => {
    const prompt = deliveryReviewPrompt({ ...input, targetFiles: [{ path: 'b.md', diff: '+```\n+`````', truncated: true }] })
    expect(prompt).toContain('``````diff\n+```\n+`````\n``````')
  })

  it('reads CI for the head under review', () => {
    const section = deliveryReviewCiSection({ read: true, passed: ['lint'], pending: [], failures: [{ name: 'test', url: 'https://x/job/1', step: 'Run tests', excerpt: 'FAIL a.test.ts' }] })
    expect(section).toContain('lint')
    expect(section).toContain('Run tests')
  })
})

describe('cappedBranchDiff', () => {
  it('keeps every file that fits and names those that do not', () => {
    const diff = cappedBranchDiff([
      { filename: 'small.ts', patch: '+small' },
      { filename: 'huge.ts', patch: '+'.repeat(40_000) },
      { filename: 'after.ts', patch: '+after' }
    ])
    expect(diff).toContain('+small')
    expect(diff).not.toContain('+++')
    expect(diff).toContain('+after')
    expect(diff).toContain('\n- huge.ts')
    expect(diff).not.toContain('\n- after.ts')
  })
})
