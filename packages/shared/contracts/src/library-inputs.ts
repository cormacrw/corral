import { z } from 'zod'

// What the Library's API takes (D38); its other shapes are in ./library.ts,
// which the web app imports at runtime without zod
export const addLibrarySourceInput = z.object({
  repository: z.string().trim().regex(/^[A-Za-z0-9-]+\/(?!\.\.?$)[\w.-]+$/, 'owner/name on GitHub')
})
export type AddLibrarySourceInput = z.infer<typeof addLibrarySourceInput>
