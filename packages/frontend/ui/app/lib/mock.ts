// Shared deep-clone helper for prototype fixture APIs so callers never mutate
// in-memory fixtures (preserving Blobs and FormData untouched).
export function cloneMock<T>(value: T): T {
  if (value === undefined || value instanceof Blob || value instanceof FormData) return value
  return JSON.parse(JSON.stringify(value)) as T
}
