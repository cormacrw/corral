import { ATTACHMENT_MAX_BYTES, MEDIA_MAX_BYTES, MEDIA_TOO_LARGE, VIDEO_CONTENT_TYPES, type Attachment, type ImageContentType, type MediaContentType, type VideoContentType } from '@corral/contracts'
import { attachmentIdsInMarkdown, attachmentIdsInRichText, attachmentUrl, isUuid, mediaMarkdown, type Actor } from '@corral/core'
import { schema, type Executor } from '@corral/db'
import { and, eq, inArray } from 'drizzle-orm'
import type { BlobHandle, BlobStore } from './blob-store.ts'
import { declaredImageType, hasImageSignature, validateImage } from './images.ts'
import { findProjectBySlug } from './projects.ts'
import { ToolError } from './tool-error.ts'

const { attachments } = schema

const EXTENSIONS: Record<MediaContentType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'video/mp4': 'mp4', 'video/webm': 'webm' }

const ascii = (b: Uint8Array, start: number, end: number) => String.fromCharCode(...b.slice(start, end))
const VIDEO_SIGNATURES: Record<VideoContentType, (b: Uint8Array) => boolean> = {
  // An ISO base media file starts with its ftyp box
  'video/mp4': b => ascii(b, 4, 8) === 'ftyp',
  // EBML
  'video/webm': b => b[0] === 0x1A && b[1] === 0x45 && b[2] === 0xDF && b[3] === 0xA3
}

// The declared type, if it's an image or video Corral keeps
export function declaredMediaType(contentType: string | undefined): MediaContentType | null {
  const image = declaredImageType(contentType)
  if (image) return image
  const type = (contentType ?? '').split(';')[0]!.trim().toLowerCase() as VideoContentType
  return VIDEO_CONTENT_TYPES.includes(type) ? type : null
}

type AttachmentRow = typeof attachments.$inferSelect

function toAttachment(row: AttachmentRow): Attachment {
  return { id: row.id, mimeType: row.mimeType as MediaContentType, fileName: row.fileName, byteSize: row.byteSize, url: attachmentUrl(row.id) }
}

function cleanFileName(name: string | undefined, type: MediaContentType): string {
  const cleaned = (name ?? '').split(/[\\/]/).pop()!.replace(/\p{Cc}/gu, '').trim()
  return cleaned || `${type.startsWith('video/') ? 'video' : 'image'}.${EXTENSIONS[type]}`
}

// Images in task text (PNG, JPEG, WebP or GIF). The declared type must be
// one of those and match the file's first bytes; the bytes are stored once
// per content, the row once per upload.
export async function createAttachment(db: Executor, blobs: BlobStore, slug: string, upload: { data: Uint8Array, contentType: string | undefined, name: string | undefined }, actor: Actor): Promise<Attachment> {
  const project = await findProjectBySlug(db, slug)
  const { data } = upload
  const type = validateImage(data, upload.contentType, { maxBytes: ATTACHMENT_MAX_BYTES, field: 'file' })
  const blob = await blobs.put(data)
  const [row] = await db.insert(attachments).values({
    projectId: project.id,
    blob,
    mimeType: type,
    fileName: cleanFileName(upload.name, type),
    byteSize: data.byteLength,
    createdBy: actor
  }).returning()
  return toAttachment(row!)
}

// The file an agent uploaded with upload_media, as the runner read it from its disk
export interface MediaUpload {
  fileName: string
  contentType: string
  dataBase64: string
}

// An image or video an agent shows in what it writes (D39): checked like a
// person's upload, by declared type and first bytes. Returns the attachment
// and the markdown that shows it.
export async function createMediaAttachment(db: Executor, blobs: BlobStore, projectId: string, upload: MediaUpload, name: string | undefined, actor: Actor): Promise<Attachment & { markdown: string }> {
  const type = declaredMediaType(upload.contentType)
  if (!type) throw new ToolError(`${upload.fileName} isn't an image or video Corral shows. Use PNG, JPEG, WebP, GIF, MP4 or WebM.`)
  const data = Buffer.from(upload.dataBase64, 'base64')
  if (data.byteLength === 0) throw new ToolError(`${upload.fileName} is empty`)
  if (data.byteLength > (type.startsWith('video/') ? MEDIA_MAX_BYTES : ATTACHMENT_MAX_BYTES)) throw new ToolError(MEDIA_TOO_LARGE)
  const genuine = type.startsWith('video/') ? VIDEO_SIGNATURES[type as VideoContentType](data) : hasImageSignature(data, type as ImageContentType)
  if (!genuine) throw new ToolError(`${upload.fileName} isn't really ${type}`)
  const blob = await blobs.put(data)
  const fileName = cleanFileName(name?.trim() || upload.fileName, type)
  const [row] = await db.insert(attachments).values({ projectId, blob, mimeType: type, fileName, byteSize: data.byteLength, createdBy: actor }).returning()
  const attachment = toAttachment(row!)
  return { ...attachment, markdown: mediaMarkdown(attachment.id, fileName.replace(/\.[a-z0-9]+$/i, ''), type) }
}

export async function readAttachment(db: Executor, blobs: BlobStore, id: string): Promise<{ file: BlobHandle, type: string } | null> {
  if (!isUuid(id)) return null
  const [row] = await db.select({ blob: attachments.blob, type: attachments.mimeType }).from(attachments).where(eq(attachments.id, id))
  if (!row || !declaredMediaType(row.type)) return null
  const file = await blobs.open(row.blob)
  return file ? { file, type: row.type } : null
}

// An attachment with its bytes, only if it belongs to the project: for the
// agents' get_attachment tool, which must not read across projects
export async function readProjectAttachment(db: Executor, blobs: BlobStore, projectId: string, id: string): Promise<{ id: string, fileName: string, mimeType: ImageContentType, byteSize: number, data: Uint8Array } | null> {
  if (!isUuid(id)) return null
  const [row] = await db.select().from(attachments).where(and(eq(attachments.id, id), eq(attachments.projectId, projectId)))
  const mimeType = row ? declaredImageType(row.mimeType) : null
  if (!row || !mimeType) return null
  const data = await blobs.get(row.blob)
  return data ? { id: row.id, fileName: row.fileName, mimeType, byteSize: row.byteSize, data } : null
}

interface TaskAttachment {
  id: string
  fileName: string
  // Where the task text references it: "the description", "a comment by …"
  foundIn: string[]
}

// The project's attachments referenced in a task's description,
// implementation plan and comments, once each, in order of appearance, for the agents' prompts and
// get_task. References to images outside the project are left out.
export async function listTaskAttachments(db: Executor, projectId: string, task: { description: unknown, implementationPlan?: unknown }, comments: { author: string, body: string, createdAt: Date }[]): Promise<TaskAttachment[]> {
  const found = new Map<string, string[]>()
  const note = (ids: string[], where: string) => {
    for (const id of ids) found.set(id, [...found.get(id) ?? [], where])
  }
  note(attachmentIdsInRichText(task.description), 'the description')
  note(attachmentIdsInRichText(task.implementationPlan), 'the implementation plan')
  for (const c of comments) note(attachmentIdsInMarkdown(c.body), `a comment by ${c.author} (${c.createdAt.toISOString()})`)
  if (found.size === 0) return []
  const rows = await db.select({ id: attachments.id, fileName: attachments.fileName, mimeType: attachments.mimeType }).from(attachments)
    .where(and(eq(attachments.projectId, projectId), inArray(attachments.id, [...found.keys()])))
  // Only images: get_attachment can't hand an agent a video
  const names = new Map(rows.filter(r => declaredImageType(r.mimeType)).map(r => [r.id, r.fileName]))
  return [...found].filter(([id]) => names.has(id)).map(([id, foundIn]) => ({ id, fileName: names.get(id)!, foundIn }))
}
