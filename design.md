# COR-561: the Design module UI

A prototype of the Design module D41 decides: a top-level module beside Chat, Factory, Library and Stable, holding each project's component catalog, live sessions with a designer, and Send to Factory. Design tasks (D20) stay in Factory and aren't part of these screens.

Bundle routes are hash routes: `index.html#/design`, and so on. Mobile is 390 px with the mobile layout; desktop is 1280 px.

## Where the code is

- `apps/design-ui`: a new Nuxt layer (`$meta.name: 'design'`), registered in the rail by `app/app.config.ts` (order 4, between Factory and Library) and added to the shell's `extends`, `package.json`, Dockerfile and the ui layer's `@source` list. It extends `reins-ui`, because a session reuses Chat's conversation components; Reins and Factory never import it.
- Pages: `app/pages/design/…`. Components: `app/features/design-module/components`. Client, keys and types: `app/queries`. Fixtures and mock API: `app/prototype`.
- Two Chat components gained an optional `roleLabel` prop (default `PM`) so a session can say "Iris · Designer": `PlanMessages` and `PlanLiveTurn`.
- Reins' fixtures gained one Plan session, `s-design-alert`, the one a sent session links to.

## Screens

| Id | Route | What it shows |
|---|---|---|
| `design-home` | `#/design` | Every project's catalog as a card with its state, then the open sessions |
| `catalog` | `#/design/projects/corral` | A project's components, grouped, with search |
| `catalog-search` | same, typing in the search | Groups filtered by title, group and source path |
| `catalog-no-results` | same, a search that matches nothing | "No component matches …" |
| `catalog-empty` | `#/design/projects/billing` | Declared and built, but no story files found |
| `catalog-not-set-up` | `#/design/projects/marketing-site` | No catalog build declared: what to declare |
| `catalog-building` | `#/design/projects/docs-site` | First build running, no catalog yet |
| `catalog-rebuilding` | `#/design/projects/corral` after Rebuild | A build running above the current catalog |
| `catalog-build-failed` | `#/design/projects/mobile-app` | A failed build, its log, and the previous catalog still shown |
| `component` | `#/design/projects/corral/components/app-button?story=with-icon` | One component: stories, sandboxed preview, props, notes, origin, sessions |
| `component-sent` | `#/design/projects/corral/components/app-alert?story=compact` | A component built from a sent session, and that session on it |
| `session` | `#/design/sessions/ds-button` | Idle session: conversation beside the preview |
| `session-running` | `#/design/sessions/ds-badge` | The designer's turn in progress |
| `session-rebuilding` | `#/design/sessions/ds-tabs` | The turn ended, its preview is rebuilding |
| `session-build-failed` | `#/design/sessions/ds-icon` | The last turn's rebuild failed; the preview keeps the last good bundle |
| `session-sent` | `#/design/sessions/ds-alert` | A sent session: the frozen version, its build tasks, its Plan session |
| `send-to-factory` | Send to Factory on `ds-button` | The dialog: what the version freezes, a note |
| `send-blocked` | Send to Factory on `ds-icon` | The dialog when the version can't be frozen |
| `send-to-factory-done` | after confirming | The version is frozen and a Plan session opened |

On phones a session is two tabs, `?tab=chat` (default) and `?tab=preview`; the screenshots named `…-preview-mobile` show the second.

## States and interactions

### Shell and `design-home`

- **Design** sits in the module rail with its own sidebar (`AppModuleSidebar`): Catalogs, the projects with their component counts, and open sessions. A project's icon is a spinner while it builds, a red alert after a failed build and a cog when not set up. On phones there is no rail: `AppModuleLayout`'s header has the Modules menu, and each page starts with a breadcrumb.
- A project card shows one state badge: Up to date, Building, Build failed or Not set up.
- Open sessions are those not yet sent, or changed since they were sent.

### Catalog

- Header: when and from which default-branch commit the catalog was built, and **Rebuild**, which starts a build by hand. Rebuild is disabled while a build is queued or running, and hidden when the project isn't set up.
- **Ready:** search, then components grouped by `group`, each a card with its story count, the task that last changed it and its source path, and a badge when sessions on it are open. A card opens the component.
- **Not set up:** nothing is guessed (D41). The page names the three things to declare and where, says a designer can propose the declaration through a Factory task, and offers Chat. No Rebuild.
- **First build:** a status row with the commit, its title and the runner, above skeleton cards.
- **Rebuilding:** the same status row above the current catalog, saying which commit's catalog is shown until it finishes.
- **Build failed:** an error alert naming the commit and saying the catalog below is still the earlier one, with Rebuild and the build log behind a disclosure. If the first build fails there is no catalog below (`first_build_failed`; same alert, not in the fixtures).
- **Empty:** the declared glob matched no story files; offers Start a session.

### Component

- The origin strip answers "which merged version is this": the task that last changed the component, when it merged and at which commit; a link to the session version the build pinned, when it came from one; and the commit the catalog was built from.
- Stories are a list beside the preview on desktop and a scrolling strip on phones. The chosen story is in the URL (`?story=`).
- The preview is `DesignStoryFrame`: an `<iframe sandbox="allow-scripts">` without `allow-same-origin`, on the story's viewer path under the catalog bundle, as D20's `DesignPreview` does. Under it: the story's stable id, and the props it renders with.
- Notes (markdown) and a props table come from the manifest.
- Sessions lists every session that touched the component, each with its state. A sent one shows "v1 sent to Factory" and a link to its Plan session.
- **Start a session** opens a dialog with the shared `PromptComposer`; the first message starts the session and opens it.

### Live session

- **Layout:** a header (title, designer, branch `design/session-<id>`, state badge, Send to Factory), the conversation in a 440 px column and the preview filling the rest. On phones, Chat and Preview tabs; the Preview tab carries the number of stories touched.
- **Conversation:** Chat's own `PlanMessages`, one group per turn, with `PlanLiveTurn` (the live transcript) while the designer works and `PromptComposer` to reply. The composer is disabled while a turn runs or its preview rebuilds; one turn at a time.
- **Rebuild indicator per turn** (`DesignTurnBuild`, under each designer turn): "Rebuilding the preview from `<commit>`…" with a spinner; then "Preview rebuilt · commit · seconds · stories changed", with "In the preview" on the turn whose bundle is showing.
- **Failed rebuild:** under the turn, an error alert saying the preview still shows the earlier turn and the changes are on the branch, the build log behind a disclosure, and **Ask for a fix**, which fills the composer. The preview pane repeats it above the frame, so it can't be read as the latest. Send to Factory is blocked until a turn builds.
- **Preview:** the stories touched in the session as chips that wrap onto more lines (green dot added, amber changed); the choice is in the URL (`?story=component/story`). The frame's `src` is under `/api/design/sessions/:id/preview/`, one address per session. While a turn runs or rebuilds, a strip on the frame says which turn it still shows. Under it: turn, commit and age, and "Compare with the catalog" for a changed story.
- **Room for hot reload:** the label on its own line under the story chips, "Updates after each turn", is the preview's update mode. A live mode would change that label and drop the stale strip; nothing else moves, since the frame already holds one address per session. Not designed here.
- **Queued:** a divider "Waiting for a free designer" at the end of the conversation (not in the fixtures).

### Send to Factory

- The button is primary until the session is sent, then outline and "Send v2 to Factory".
- **Dialog:** the components and stories the version covers, by stable id, each marked added or changed; the branch and commit it freezes; an optional note for the build. Confirm is "Freeze v1 and send".
- **Blocked:** a warning in the dialog and a disabled confirm when a turn is running, the preview is rebuilding, there is no preview, or the last turn's build failed.
- **Done:** the same dialog says the Plan session opened in Chat, what was frozen (version, screenshots, branch and commit, coverage), and that nothing is built until the plan is approved. "Open the Plan session" goes to `/chat/<id>`. Its first message is the human's: "Build **design v1 of “<session title>”** (components)" and the note, where the bold part is a link to the session in Design (`/design/sessions/<id>`), which shows the sent version in its strip. The PM is named from the PM agent (Pam in the fixtures), never hard-coded.
- **Afterwards:** the session keeps a strip under its header with the version, when it was sent, its build tasks and their statuses, and the Plan session link. Replying after sending marks the session "Changed since v1". The component lists the session with "v1 sent to Factory", and once the build merges, the component's origin strip links back to the version.

## Components used

- **Shared base (`packages/frontend/ui`):** `AppModuleLayout`, `AppModuleSidebar`, `UiSidebar*`, `AppBreadcrumb`, `AppButton`, `AppBadge`, `AppAlert`, `AppLoadError`, `AppInput`, `AppTextarea`, `AppFormField`, `AppModal`, `AppTabs`, `UiSkeleton`.
- **Factory:** `PromptComposer`, `MarkdownText`, `AgentAvatar`, `RunTranscript` and `RunSystemDivider` (through Chat's components).
- **Chat (Reins):** `PlanMessages`, `PlanLiveTurn`.
- **New, in `apps/design-ui`:** `DesignSidebar`, `DesignStatusBadge`, `DesignCatalogBuild`, `DesignBuildLog`, `DesignStoryFrame`, `DesignStoryStage` (prototype only), `DesignSessionRow`, `DesignNewSession`, `DesignTurnBuild`, `DesignSendDialog`.

## Mock data shapes

Typed in `apps/design-ui/app/queries/types.ts`; the endpoints are in `queries/endpoints.ts`. The build moves both to `@corral/contracts`.

```ts
// catalog.json, written by the project's catalog command
interface CatalogManifest { version: 1, components: CatalogComponent[] }
interface CatalogComponent {
  id: string; title: string; source: string        // D41
  group: string; notes: string                     // added here
  props: { name: string, type: string, default: string | null, description: string }[]  // added here
  stories: CatalogStory[]
}
interface CatalogStory { id: string; title: string; path: string; props: Record<string, unknown>; slot?: string }

interface DesignCatalogBuild {
  id: string; status: 'queued' | 'building' | 'succeeded' | 'failed'
  commit: string; commitTitle: string; taskRef: string | null; runner: string | null
  startedAt: string; finishedAt: string | null; error: string | null; log: string | null
}
interface DesignProject {
  key: string; name: string; repository: string; defaultBranch: string
  setup: 'declared' | 'not_set_up'
  declaration: { stories: string, command: string, folder: string, declaredIn: string } | null
  catalog: DesignCatalogBuild | null   // newest successful build
  build: DesignCatalogBuild | null     // a newer build that is queued, building or failed
  components: number; openSessions: number
}
interface DesignOrigin {
  commit: string; mergedAt: string; taskRef: string | null; taskTitle: string | null
  version: { sessionId: string, sessionTitle: string, number: number } | null
}

interface DesignSessionSummary {
  id: string; project: string; title: string; branch: string; designer: string
  status: 'idle' | 'queued' | 'running' | 'rebuilding'
  components: string[]; createdAt: string; updatedAt: string
  latestVersion: { id: string, number: number, sentAt: string, planSessionId: string } | null
  changedSinceVersion: boolean
}
interface DesignSession extends DesignSessionSummary {
  messages: { id: string, sessionId: string, role: 'human' | 'designer', kind: 'message' | 'error', text: string, turnId: string | null, createdAt: string }[]
  turns: DesignTurn[]
  stories: { componentId: string, storyId: string, componentTitle: string, change: 'added' | 'changed', story: CatalogStory }[]
  preview: { turnId: string, turn: number, commit: string, builtAt: string } | null  // the last good bundle
  versions: DesignVersion[]
  live: RunEvent[]                     // the running turn so far
}
interface DesignTurn {
  id: string; number: number
  status: 'queued' | 'running' | 'rebuilding' | 'built' | 'build_failed' | 'failed'
  commit: string | null; steps: number; startedAt: string; endedAt: string | null
  build: { status: 'building' | 'succeeded' | 'failed', seconds: number | null, error: string | null, log: string | null } | null
  touched: { componentId: string, storyId: string, change: 'added' | 'changed' }[]
}
interface DesignVersion {
  id: string; sessionId: string; number: number; note: string
  branch: string; commit: string; sentAt: string
  covers: { componentId: string, title: string, stories: { id: string, title: string }[] }[]
  screenshots: number; planSessionId: string
  tasks: { ref: string, title: string, status: string }[]   // build tasks pinned to it
}
```

Endpoints under `/api/design`: `GET /projects`, `GET /projects/:project/catalog`, `POST /projects/:project/builds`, `GET /projects/:project/components/:component`, `GET /sessions`, `POST /sessions`, `GET /sessions/:id`, `POST /sessions/:id/messages`, `POST /sessions/:id/versions`. The prototype polls every 2 s where a build or turn can change; the mock plays a turn, its rebuild and a catalog build on timers.

Fixtures: five projects, one per catalog state (`corral` ready, `mobile-app` failed with an earlier catalog, `docs-site` first build, `billing` empty, `marketing-site` not set up); eleven real Corral components in three groups, and three of the Mobile app's own (`PrimaryButton`, `TripStatusBadge`, `RiderAvatar`, with `src/components` paths and MOB refs); five sessions (`ds-button` idle, `ds-badge` running, `ds-tabs` rebuilding, `ds-icon` build failed, `ds-alert` sent).

## What the prototype stands in for

- **The preview frame.** The build renders a story as a sandboxed iframe on the catalog or session bundle. The prototype has no bundle to load, and it is itself shown under D20's CSP (`frame-src 'none'`), so `DesignStoryFrame` mounts the real component with the story's props (`DesignStoryStage`) when `import.meta.prototype` is set. The frame's chrome is the same either way.
- **The Mobile app's components** are drawn with the nearest Corral component.
- **Task refs** are plain text; the build uses `TaskLink`.
- **Session changes** to a component (a new prop, say) are shown by changing the story's props, since the real component hasn't changed.
- **Checks:** the prototype build, the shell's typecheck and the new layer's lint pass. The new layer has no unit tests yet, and the full gate was not run.

## Open questions

1. **Manifest additions.** D41's `catalog.json` has ids, titles, source paths and viewer paths. The catalog groups components and the component screen shows notes, a props table and each story's props, so the manifest needs `group`, `notes`, `props` and a story's `props`. Recommended: add them to the story format and manifest in D41. Without `group`, the fallback is the source folder.
2. **Thumbnails on catalog cards.** Cards are text only. A live thumbnail is one sandboxed iframe per card, which is heavy for a large catalog, and catalog builds store no screenshots. Recommended: leave them out of v1.
3. **Viewing an earlier turn's bundle.** D41 keeps each turn's bundle. The session marks which turn the preview shows but offers no way to open an earlier one. Recommended: add it later if wanted.
4. **Ending a session.** D41 doesn't say how a session closes. Here a sent, unchanged session drops out of "Open sessions" but stays on its component. A way to discard an unsent session isn't designed.
5. **Viewport and theme controls** on the preview (mobile width, dark mode) aren't designed; components here are small enough not to need them yet.
6. **Stop** for a running turn isn't shown; Chat's composer has one and the build should carry it over.
