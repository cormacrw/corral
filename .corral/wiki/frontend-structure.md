# Frontend structure

## Layers and the shell

The web app is one Nuxt app made of [Nuxt layers](https://nuxt.com/docs/guide/going-further/layers), so each module of the platform (Factory, Stable, and later Docs) is its own package and the shell just lists them:

| Package | Folder | What it holds |
|---|---|---|
| `@corral/web-ui` | `apps/web-ui` | The shell: `app.vue`, the header with the Corral logo (`PlatformHeader`), the module rail, the installable app's head and `public/`, the `/api` proxy, the Dockerfile. `extends` the layers below. |
| `@corral/reins-ui` | `apps/reins-ui` | Reins (D36), talking to Juno, at `/reins`: the conversations (`features/plan`), their Inbox panes (`features/attention`), its sidebar and layout, and its own API client for `/api/reins`. |
| `@corral/factory-ui` | `apps/factory-ui` | Corral as it was: features, pages, queries, layouts, the prototype fixtures. The default module, so it keeps the root URLs (`/`, `/projects/…`, `/inbox`, `/settings/…`). |
| `@corral/stable-ui` | `apps/stable-ui` | The machines that run agents, at `/stable`, with its own API client for `/api/stable`. |
| `@corral/ui` | `packages/frontend/ui` | The shared base: stock shadcn-vue, the `App*` composites, tone, the theme CSS and fonts, icons, colour mode, the query client and the module registry. |

A layer may use the ones below it, never above: Reins → Factory → Stable → ui. Reins imports Factory (a conversation shows Factory's tasks, plans, flyouts, `TaskLink`, `RunTranscript`), Factory imports Stable's machine helpers (`lib/machines.ts`, `utils/stable-routes.ts`), Stable and Factory use ui, and nothing but the shell imports the shell. Factory is a client of Stable, as its server is.

**Where Factory shows Reins.** Factory never imports Reins. Where it shows Reins' data it offers an extension point, and Reins' plugin (`plugins/reins.client.ts`) fills it:

- The Inbox's items: `addInboxSource` (Factory's `queries/inbox.ts`). The Inbox query fetches Factory's `/api/inbox` and each source's items (Reins' `GET /api/reins/attention`), merges them into Needs you newest first by `at` and adds them to `count`, so the rail badge, the list and per-project counts agree. An item both list shows once; a source that fails (or 404s, until Reins serves it) adds nothing. Reading an item of a source's type goes through the source.
- The Inbox's panes: `provideInboxThreads` (`features/inbox/composables/useInboxThreads.ts`): the desktop and phone panes for a conversation, its delete with Undo, and where a conversation gone from the Inbox can still be read.
- The sidebar: Factory's `default` layout has a `sidebar` slot. Reins' `reins` layout renders Factory's `default` with `PlanSidebar` in it on the web, and Factory's `mobile` layout on a phone, where Reins keeps its tab.
- `MobilePageHeader` takes a `page` prop, for a page such as a conversation to name itself.
- Drafts and proposed plans are Factory's (D36): `draftsQuery` and `keys.drafts` stay in Factory; the Backlog reads them, not Reins' sessions.

**Imports.** Inside a layer, `~` and `@` mean the app that extends it, not the layer, so layers import each other and themselves with `#layers/<name>/app/…` (from `$meta.name` in each `nuxt.config.ts`). Lint fails on `~/` or `@/` in a layer. The one exception is stock shadcn-vue, which imports `@/components/ui/…`: the ui layer sets `@` to its own `app/` for the whole app, so those files stay untouched. Paths in a layer's `nuxt.config.ts` are absolute for the same reason.

**Each layer is a package** with its own dependencies, `nuxt prepare` on install, `eslint.config.mjs` (the shared rules are `packages/frontend/ui/eslint.shared.mjs`) and `vitest.config.ts` (`packages/frontend/ui/vitest.shared.ts`, which maps the same aliases). Typecheck and builds run in the shell, whose `tsconfig` covers every layer. Run a layer's checks with `pnpm --filter @corral/factory-ui lint` and so on.

**Things that don't follow layers by themselves:** Tailwind only scans the app being built, so the ui layer's `main.css` adds an `@source` for itself and for each `apps/<name>-ui`; without one a layer's classes silently vanish (a glob like `apps/*-ui` finds nothing). `@nuxt/icon` scans `app/**` in every layer's folder, so a layer's icons are bundled wherever it lives. Each module's `app.config.ts` registers it in the rail.

### Modules

Each module layer adds itself to `modules` in its `app/app.config.ts` (`id`, `label`, `icon`, `to`, `match`, `order`). Nuxt concatenates the arrays, `useModules()` sorts them and finds the route's module by the longest `match` prefix, so Factory claims `/` and the rest claim their own prefix. On the web the shell's header carries the product name across every module, and a centre slot the current module fills with `<Teleport defer to="#platform-header-center">` (Factory's search); your avatar on the right (opening your profile; the profile is still Factory's, so the header uses Factory's `AgentAvatar`), and `ModuleRail` lists the modules below it as square, labelled buttons with Settings pinned at its foot (Settings, not the module serving it, is current there), left of the module's own sidebar. A module builds its sidebar on `AppModuleSidebar`: collapsed, only the rail shows, and hovering the rail slides the sidebar out over the page (`useSidebarPeek`) until the pointer leaves both or the route changes. A module's desktop layout fills `h-full`, not the viewport; and a module the human left opens on the page they left it on. Phones have no rail: Factory lists the other modules in its mobile Settings, and a module's own layout offers the way back (Stable's header menu).

A module that isn't Factory picks its layout with `definePageMeta({ layout })`, which also keeps it off Factory's mobile layout, and lays itself out for phones (`useDevice()`). Factory's onboarding redirect applies only to Factory's paths.

To add a module (Docs, say): create `apps/docs-ui` with a `package.json` (`@corral/docs-ui`, depending on `@corral/ui`), a `nuxt.config.ts` with `$meta: { name: 'docs' }` and `extends: ['../../packages/frontend/ui']`, `eslint.config.mjs`, `vitest.config.ts` and `tsconfig.json` like Stable's, and `app/app.config.ts` registering `{ id: 'docs', match: '/docs', … }`. Put its pages under `app/pages/docs/`, its own client in `app/queries/`, and add `'../docs-ui'` to the shell's `extends`, the package to the shell's dependencies, its `@source` line to `main.css`, its `package.json` to the Dockerfile and a proxy rule if it has its own service. The `#layers/docs/…` alias maps to `apps/docs-ui` by its name, in tests and the cycle and boundary checks too.

### Data

The ui layer installs one TanStack Query client (`plugins/query.client.ts`, named `query`); each module keeps its own keys and its own API client in its `app/queries/`, the only code that talks to its server (lint enforces it for every layer). Factory's plugin `factory-live` connects its event stream and starts its long-lived shell queries for the whole app, so returning to Factory shows current data. Stable has no events yet, so its status polls every 5 s, and every 2 s while Add machine waits for a new one. Each module answers from its own fixtures in the prototype (`app/prototype/mock-api.ts`); Factory's runner fixtures are Stable's, and Reins' conversations use Factory's plans and tasks.

Reins has its own client (`queries/api.ts`, `/api/reins`, typed with the contract types in `queries/endpoints.ts`), keys (`reinsKeys`, under `['reins']`) and a long-lived sessions observer for the rail count (`queries/shell.ts`). It has no event stream yet: `plan.session`, `plan.message` and `plan.updated` still arrive on Factory's, and `connectReins` (`queries/events.ts`) subscribes to that stream and writes them into Reins' cache, sharing Factory's coalescing queue. Factory's `eventDependencies` list those types only to subscribe the stream. Factory's `api` is typed to `FactoryEndpoint` (the contracts' web endpoints less `/plan/**`).

## Inside a layer

Within each layer the code is layered too. A part may use the ones above it in this list, never the ones below.

1. `components/ui` (ui layer): stock shadcn-vue. Don't edit it; lint skips it. Add or update with `pnpm dlx shadcn-vue@latest add <name>` in `packages/frontend/ui`, and delete what nothing uses, so the bundle and `pnpm audit` stay small. Two CLI quirks (shadcn-vue 2.9.0): it can't resolve the `utils` alias `cn` (the npm package) and fails with "resolvedPaths: Required", so set `utils` to `@/lib/utils` for the run, then rewrite `from '@/lib/utils'` back to `from 'cn'` and restore the alias. And its Hugeicons output imports icons from `@hugeicons/vue`; move them to `@hugeicons/core-free-icons` and render each as `<HugeiconsIcon :icon="…" :stroke-width="2" />`. It also adds a Google Fonts import to `main.css`; remove it (D32 bundles Geist).
2. `lib/tone.ts` and `components/app` (ui layer): the `App*` composites. Tone, icon, loading and link handling live here once. Tailwind only finds literal class names, which is why `tone.ts` spells every pair out.
3. `utils`: plain helpers no single feature owns, such as Factory's `routes.ts` (every page's path, built once), `labels.ts`, `inbox-kinds.ts` and ui's `install.ts`. Helpers the server shares, such as `errorText`, `clip` and `shortSha`, come from `@corral/core`.
4. `queries`: the only code that talks to the module's server (lint enforces it). `useShell()` (Factory's `queries/shell.ts`, auto-imported) is how every later part reads the shell's long-lived queries.
5. `components/shared` and `composables`: product components and composables that several features use, such as `PromptComposer`, `StatusBadge`, `useTaskFlyout` and `useDarkNeutral`. Top-level composables are auto-imported like feature ones.
6. `features/<name>/{components,composables,utils}`: a product area. Components and composables are auto-imported by bare name, so names stay unique across features and layers. Utils are imported explicitly.
7. `pages` and `layouts`: route handling and shells only.

Why `App*` instead of shadcn directly: tests mount components with stubs by name, and a button here needs an icon, a tone and a spinner almost everywhere. Writing that out at about 200 call sites is the markup Nuxt UI used to hide.

Coloured text uses `text-brand`, not `text-primary`: the preset's dark primary is a fill colour and is unreadable as text on dark surfaces.

The dark picker works by indirection. `.dark` in `theme.css` reads surfaces from a `--surface-*` ramp, and each `[data-dark-neutral]` rule in `dark-neutrals.css` repoints the ramp at a Tailwind palette.

**Pages shown under another module.** Factory's Dashboard and agent pages live at `/stable/dashboard` (run and usage overview) and `/stable/agents` (editable list, with each name opening its runs at `/stable/agents/[name]`). Both live in `apps/factory-ui/app/pages/stable`, so the rail shows them in Stable, but they keep Factory's layout, data and flyout. Factory's `default` layout shows the sidebar of the module the route belongs to: `ShellSidebar` for Factory, `StableSidebar` for Stable, none for the Inbox; a layout that wraps it, as Reins' does, fills its `sidebar` slot. Factory registers the Inbox as a module of its own, and `useModuleBadges` puts its count on the rail; `moved.global.ts` redirects `/settings/agents` to the list, `/agents` to Dashboard, and old `/agents/…` and `/plan/…` links (Plan is Reins, D36).


On a phone, Home’s running agents card opens Dashboard, which links to Agents. The Machines layout also lists all three Stable pages. Both agent settings layouts share `features/agents/composables/useAgentSettings`. Workers can change role, runtime and model while idle. Factory’s `ensureAgents` seeds missing defaults once on installation or legacy upgrade and records `defaultAgentsSeeded` in the same transaction. Moving the last worker out of a role leaves it vacant across restarts. A blank model uses the CLI default. The PM keeps its fixed role and one turn per conversation, and reads its model from Reins.
