import { bundlePath } from '@corral/core'
import { z } from 'zod'
import type { RunEvent } from './runner.ts'

// catalog.json comes from a repository build (D41). Check both filesystem
// and URL semantics before a viewer path is resolved against a bundle URL.
const relativePath = z.string().min(1).refine(path =>
  path === path.trim() && !/^[a-z][a-z0-9+.-]*:/i.test(path)
  && !/[?#%]/.test(path) && bundlePath(path) !== null, 'Expected a relative bundle path')

const identity = { id: z.string().min(1), title: z.string().min(1) }
const uniqueIds = (items: { id: string }[]) => new Set(items.map(item => item.id)).size === items.length

export const catalogStorySchema = z.object({
  ...identity,
  path: relativePath,
  props: z.record(z.string(), z.unknown()),
  slot: z.string().optional()
})
export type CatalogStory = z.infer<typeof catalogStorySchema>

export const catalogComponentSchema = z.object({
  ...identity,
  group: z.string(),
  source: relativePath,
  notes: z.string(),
  props: z.array(z.object({
    name: z.string(), type: z.string(), default: z.string().nullable(), description: z.string()
  })),
  stories: z.array(catalogStorySchema).refine(uniqueIds, 'Duplicate story id')
})
export type CatalogComponent = z.infer<typeof catalogComponentSchema>

export const catalogManifestSchema = z.object({
  version: z.literal(1),
  components: z.array(catalogComponentSchema).refine(uniqueIds, 'Duplicate component id')
})
export type CatalogManifest = z.infer<typeof catalogManifestSchema>

export const designDeclarationSchema = z.object({
  stories: relativePath,
  command: z.string().trim().min(1),
  folder: relativePath,
  declaredIn: relativePath
})
export type DesignDeclaration = z.infer<typeof designDeclarationSchema>

// One run of the project's declared catalog command, on a runner taking `design`
export interface DesignCatalogBuild {
  id: string
  status: 'queued' | 'building' | 'succeeded' | 'failed'
  // The default-branch commit it builds, and what moved the branch there
  commit: string
  commitTitle: string
  taskRef: string | null
  runner: string | null
  startedAt: string
  finishedAt: string | null
  error: string | null
  log: string | null
}

export interface DesignProject {
  key: string
  name: string
  repository: string
  defaultBranch: string
  // not_set_up: the project's docs declare no catalog build (D41 "Not declared, not guessed")
  setup: 'declared' | 'not_set_up'
  declaration: DesignDeclaration | null
  // The newest successful build: the project's current catalog
  catalog: DesignCatalogBuild | null
  // A newer build that is queued, building or failed; null when the catalog is the latest
  build: DesignCatalogBuild | null
  components: number
  openSessions: number
}

export interface DesignStoryRef { componentId: string, storyId: string }

// Where the component as shown last changed on the default branch
export interface DesignOrigin {
  commit: string
  mergedAt: string
  taskRef: string | null
  taskTitle: string | null
  // The component version the build task pinned, when it came from a session
  version: { sessionId: string, sessionTitle: string, number: number } | null
}

export interface DesignComponentSummary {
  id: string
  title: string
  group: string
  source: string
  stories: number
  origin: DesignOrigin
  openSessions: number
}
export interface DesignCatalog {
  project: DesignProject
  components: DesignComponentSummary[]
}
export interface DesignComponent extends CatalogComponent {
  project: string
  origin: DesignOrigin
  sessions: DesignSessionSummary[]
}

export interface DesignVersion {
  id: string
  sessionId: string
  // The session's title, for Factory's pins (D41)
  sessionTitle?: string | undefined
  number: number
  note: string
  branch: string
  commit: string
  sentAt: string
  // The components and stories it covers, by their stable ids
  covers: { componentId: string, title: string, stories: { id: string, title: string }[] }[]
  screenshots: number
  // The Plan session it opened in Chat, and the build tasks pinned to it so far
  planSessionId: string
  tasks: { ref: string, title: string, status: string }[]
}

export interface DesignSessionSummary {
  id: string
  project: string
  title: string
  branch: string
  designer: string
  // One turn at a time: queued for a slot, the designer working, then the preview rebuilding
  status: 'idle' | 'queued' | 'running' | 'rebuilding'
  components: string[]
  createdAt: string
  updatedAt: string
  latestVersion: Pick<DesignVersion, 'id' | 'number' | 'sentAt' | 'planSessionId'> | null
  // The branch has turns newer than the latest version
  changedSinceVersion: boolean
}

export interface DesignMessage {
  id: string
  sessionId: string
  role: 'human' | 'designer'
  kind: 'message' | 'error'
  text: string
  turnId: string | null
  createdAt: string
}

export interface DesignTurn {
  id: string
  number: number
  status: 'queued' | 'running' | 'rebuilding' | 'built' | 'build_failed' | 'failed'
  commit: string | null
  steps: number
  startedAt: string
  endedAt: string | null
  // The catalog build after the turn; null until the turn ends
  build: { status: 'building' | 'succeeded' | 'failed', seconds: number | null, error: string | null, log: string | null } | null
  // Stories this turn added or changed
  touched: (DesignStoryRef & { change: 'added' | 'changed' })[]
}

export interface DesignSession extends DesignSessionSummary {
  messages: DesignMessage[]
  turns: DesignTurn[]
  // Every story touched in the session, in first-touched order, with the session bundle's copy of it
  stories: (DesignStoryRef & { componentTitle: string, change: 'added' | 'changed', story: CatalogStory })[]
  // The bundle /sessions/:id/preview currently serves: the last good build
  preview: { turnId: string, turn: number, commit: string, builtAt: string } | null
  versions: DesignVersion[]
  // The running turn's events so far
  live: RunEvent[]
}
