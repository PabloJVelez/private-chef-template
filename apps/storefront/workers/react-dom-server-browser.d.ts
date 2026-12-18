// React 18's browser server renderer (web streams), used by workers/entry.server.tsx. Same API as react-dom/server's.
declare module 'react-dom/server.browser' {
  export { renderToReadableStream } from 'react-dom/server';
}
