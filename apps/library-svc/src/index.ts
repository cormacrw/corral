// Library, the living documentation store (D38, docs/library.md). main.ts
// runs it on its own; apps/demo-svc and Factory's tests embed it (embedLibrary).
export { Library, type LibraryOptions } from './library.ts'
export { LIBRARY_API, libraryRoutes } from './routes.ts'
export { embedLibrary, type EmbeddedLibrary, type LibraryEmbedContext } from './embed.ts'
