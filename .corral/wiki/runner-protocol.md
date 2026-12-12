# Runner protocol boundaries

Factory's messages travel inside Stable's `app` envelopes (D34,
[the Stable network](stable-network.md)); the socket itself, hello, heartbeats,
drain and protocol refusals are Stable's (`packages/shared/stable-protocol/src/protocol.ts`).
Factory's own messages use the exported Zod schemas in
`packages/shared/contracts/src/runner.ts`. Invalid JSON and invalid message shapes are
logged with the direction, message type (or unknown/invalid JSON), and decoding
reason, then dropped before dispatch. The connection remains usable. Payloads
are not included in diagnostic messages.

Jobs are a role union inferred from the runtime schemas. PM turns require a Plan
session and null task/branch/commit fields; task context such as baseBranch,
parentId, designPinned and non-null taskType is rejected. Developers and task
reviewers require taskId/taskRef. D23 integration reviewers instead require
parentId, branch and headSha with null task fields. A reviewer with neither target
is invalid. D20 designers have role=designer and taskType=design, on their own
named schema, and report through `DESIGNER_RUN_OUTCOMES`.

taskType, designPinned and baseBranch remain optional for older servers.
Each app's `toolContract` in hello (`apps.factory.toolContract`) is compared by Stable; see
[runner versions](runner-updates.md#tool-contracts-cor-435).
Older hello metadata remains decodable so protocol-version mismatches still
close with `RUNNER_CLOSE_CODES.protocol` (4000) and the server's protocol and
commit as a `RunnerRefusal` reason. Schema validation does
not replace the existing run ownership and lease fencing checks.

## Outcome reports

`report_outcome` has one flat MCP input (`reportOutcomeInput`), because Claude's
API refuses a tool whose input is a top-level union. It rejects unknown outcome
strings before the runner forwards anything, and it hides `rate_limited`, which
only comes from a run's exit.

The server parses the report again with the schema for the kind of run. Task
reviews use `outcomeReportSchema`, where every verdict in `REVIEW_VERDICTS` needs
`criteria`. Rebase reviews use `rebaseReviewReportSchema`, where approved needs
none because the earlier verdicts carry over (D24) and every other verdict still
does. A task whose criteria are all human checks needs none either: they take no
verdict. Integration reviews use
`deliveryReviewReportSchema`, which takes verdicts only and no criteria (D23). A
failed parse comes back as `Not reported. <field>: <problem>`. Whether the
role and task type may report that outcome is still checked after parsing.

A task fix's `stuck` (D29) is refused without `decision` on a conflict fix,
because the operation holds the writer lock until a human answers and nothing
else could ask. Any other fix without one stops the task for a human to retry.

## Run lifecycle

Every run ending goes through `RunEnd` and `runEndValues` in
`apps/factory-svc/src/run-lifecycle.ts`. `runLifecycleSchema` in contracts is the
shape of a serialised run, and `toRun` parses each row with it, so it must allow
everything the checks on `runs` allow, or a stored row fails the read.

The checks are `runs_ended_at_matches_state`, `runs_outcome_only_when_ended`,
`runs_outcome_matches_role` and `runs_role_context`. Finished PM turns and
interrupted runs have no outcome, `rateLimitResetAt` may be null, and
`planSessionId` goes null when its session is deleted. Tests that write a
finished run directly must set `endedAt`.


## Task integration (COR-286)

Runner protocol 5 implies every capability: a runner on it takes PR-free runs,
the `integration_*` and `delivery_rebase_*` setup jobs and task fix runs, so hello
advertises none. A runner on an older protocol is refused at hello (close 4000)
and gets nothing. Task jobs carry optional `integrationProtocol` (missing/0 is
the task-PR path). See [PR-free task state](pr-free-task-state.md).
