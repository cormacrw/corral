# Demo data

`pnpm dev:demo` starts web and `apps/demo-svc` (Factory with Stable, Reins,
Library and the MCP gateway embedded, D40) on a seeded demo, so a new worktree
shows real data at once: two projects, a task in every board column, Inbox items
including an unread message sent through Juno’s `send_message` tool, Chat
conversations, PR pages, run transcripts and evidence
screenshots. Data lives in `.corral/demo/server`, apart from `pnpm dev`'s
`.corral/server`. The first start seeds it (about 8 s); `pnpm dev:demo
--reseed` starts over, and `pnpm seed:demo` rebuilds it while nothing runs on it.

The Chat badge counts the formatting question, sync plan, failed export turn and two recovery questions. The Inbox lists the stopped tasks with links to Chat. It never lists the conversations themselves.

**Seeded through the real flows.** `apps/factory-svc/src/demo/harness.ts` starts
the server with `boot()` (`src/boot.ts`, the same start as `serve.ts` and the
tests), with the services `apps/demo-svc` embeds (its `seed.ts` is the entry) and drives it with `FakeRunner` and `FakeGitHub` (`src/fake-runner.ts`,
`src/fake-github.ts`), the fakes the tests use.
`scenarios.ts` then plays the human, the agents and GitHub step by step. A
task reaches Human review because a fake developer opened a PR and a fake
reviewer approved it, not because a row says so. Every state is one the
server produced, and `seed.test.ts` fails when a flow change breaks the story.

**Time.** `advance('3h')` moves every stored timestamp back by that much, except
leases, which is the same as that much time passing. The story is written
in order and ends at the present. Runs and histories get believable
durations and ages.

**What the demo instance runs.** `CORRAL_DEMO=1` swaps in two stand-ins
(`src/demo/`), loaded only then:
- `DemoGitHub`: the fake GitHub, loaded from and saved to
  `demo-github.json` in the data dir on every write, through
  `FakeGitHub.snapshot()` and `restore()`. Seeded PRs, diffs and CI results
  survive restarts, and Approve really merges. Nothing reaches GitHub.
- A demo runner connects to the server itself. It answers setup jobs and
  takes PM turns only, replying that this is a demo. Developers, designers
  and reviewers are never offered to it, so no agent starts and nothing runs
  `claude`. Work that needs them waits, queued, as it would with a runner
  offline. The seed and the demo use the same home-server ID so its Factory
  history is visible. Additional demo machines have no roles and illustrate
  update, offline, legacy and pause states. The seed pauses studio once so
  a subsequent Resume survives restarting the demo.

**Extending the story.** Keep at most one task runnable at a time. Every
`schedule()` hands all runnable work to the fake runner, and a run nobody
finishes keeps its lease, which the seed checks for at the end. To leave
work waiting, pause the agent or project involved until the story ends, as
`inFlight` does. Screenshots are rendered once from `mockups/` and
`assets/design/` and committed, so seeding needs nothing but Node.
