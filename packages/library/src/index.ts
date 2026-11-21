// Library, the living documentation store (D38, docs/library.md): its server
// as a library. Factory's server embeds it when CORRAL_LIBRARY_URL is unset;
// apps/library runs it on its own.
export { Library, type LibraryOptions } from './library.ts'
export { LIBRARY_APP } from './librarian.ts'
export { LIBRARY_API, libraryRoutes } from './routes.ts'
