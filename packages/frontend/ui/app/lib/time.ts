// A short relative time: "just now", "5m ago", "3d ago", then the date
export function timeAgo(iso: string | null | undefined, now = Date.now()): string {
  if (!iso) return ''
  const date = new Date(iso)
  const ms = date.getTime()
  if (Number.isNaN(ms)) return ''
  const seconds = Math.max(0, Math.round((now - ms) / 1000))
  if (seconds < 60) return 'just now'
  const minutes = Math.round(seconds / 60)
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.round(hours / 24)
  if (days < 7) return `${days}d ago`
  return date.toLocaleDateString()
}
