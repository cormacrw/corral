# Rich agent output (D39)

The format lives in `packages/shared/core/src/rich-blocks.ts`: `parseChart` (the chart
JSON), `mediaMarkdown` (what `upload_media` returns), `richBlocksToText` (stand-ins
for previews) and `richBlockIssues` (what `add_comment` refuses). The web app
draws all of it in `MarkdownText.vue`, which every surface showing agent text uses.

**A video is an attachment with the title "video"**, `![name](attachment:<id> "video")`.
The renderer can't learn a type from the markdown without a request per image, and
attachments a person pastes are always images, so the title is the marker.

**Files reach the server through the runner, never the agent.** Factory's runner
handles `upload_media` in `run-tools.ts`; Stable's agent capability (Juno, any app)
finds inputs marked `x-corral-file` in the tool's JSON Schema (`fileInputs` in
`apps/runner/src/stable/media-file.ts`). Both use `withFile`, which adds `file`
`{ fileName, contentType, dataBase64 }` to the input and keeps `path`. Factory's
app tools parse with a non-strict object, so the extra field reaches
`PmToolRunner` in `call.raw`. Marking a field this way changes neither Stable's
agent contract nor the input the agent sees.

**Sizes.** A 25 MB video is about 33 MB of base64 in one tool call, inside
`STABLE_MAX_MESSAGE_BYTES` (100 MB) and the runner socket's limit. Conversion is
capped at 45 seconds, as for evidence (`evidence-videos.md`).

**Inbox previews** go through `richBlocksToText` in `loadInbox`, so every item type
is covered in one place.
