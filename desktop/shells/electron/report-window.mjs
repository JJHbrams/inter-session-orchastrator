import { randomUUID } from 'node:crypto';
import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, extname, isAbsolute, parse, relative, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const ROOM_REPORT_CHANNEL = 'session-rooms:open-room-report';
export const ROOM_REPORT_SCHEME = 'session-rooms-report';
export const MARKED_CDN = 'https://cdn.jsdelivr.net/npm/marked/marked.min.js';
export const MERMAID_CDN = 'https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.esm.min.mjs';
const SOURCE_KINDS = new Set(['messages', 'decisions']);
const STATIC_EXTENSIONS = new Set([
  '.css',
  '.js',
  '.mjs',
  '.json',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.woff',
  '.woff2',
  '.ttf',
  '.otf'
]);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_REPORT_BYTES = 10 * 1024 * 1024;
const CSP =
  "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'none'; connect-src 'none'; object-src 'none'; frame-src 'none'; child-src 'none'; worker-src 'none'; base-uri 'none'; form-action 'none'; navigate-to 'none'";
const reportError = (code, message = code) => Object.assign(new Error(message), { code });
const isInside = (root, candidate) => {
  const part = relative(resolve(root), resolve(candidate));
  return part !== '' && !part.startsWith('..') && !isAbsolute(part);
};
const contentType = (path) =>
  ({
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.otf': 'font/otf'
  })[extname(path).toLowerCase()] || 'application/octet-stream';

export function roomReportRequest(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some((key) => !['roomId', 'sourceId', 'ref', 'sourceKind'].includes(key)) ||
    !UUID.test(value.roomId || '') ||
    !UUID.test(value.sourceId || '') ||
    !SOURCE_KINDS.has(value.sourceKind) ||
    typeof value.ref !== 'string' ||
    !value.ref ||
    value.ref.length > 4096 ||
    /[\0\r\n]/.test(value.ref)
  )
    throw reportError('ROOM_REPORT_INVALID_REQUEST');
  return { roomId: value.roomId, sourceId: value.sourceId, ref: value.ref, sourceKind: value.sourceKind };
}
export function trustedRoomReportSender(event, activeWindow, origin) {
  const sender = event?.sender,
    frame = event?.senderFrame;
  if (!activeWindow || sender !== activeWindow.webContents || frame !== sender.mainFrame) return false;
  try {
    return new URL(frame.url).origin === origin && new URL(sender.getURL()).origin === origin;
  } catch {
    return false;
  }
}
export async function createRoomReportClient(origin, fetchImpl = fetch) {
  const bootstrap = await fetchImpl(new URL('/api/bootstrap', origin), {
    headers: { Origin: origin },
    cache: 'no-store'
  });
  if (!bootstrap.ok) throw reportError('ROOM_REPORT_BOOTSTRAP_FAILED');
  const cookie = bootstrap.headers.get('set-cookie'),
    body = await bootstrap.json();
  if (!cookie || typeof body?.csrf !== 'string') throw reportError('ROOM_REPORT_BOOTSTRAP_FAILED');
  return {
    metadata: async (request) => {
      const path = `/api/rooms/${encodeURIComponent(request.roomId)}/outputs/${request.sourceKind}/${encodeURIComponent(request.sourceId)}?ref=${encodeURIComponent(request.ref)}&meta=1`;
      const response = await fetchImpl(new URL(path, origin), {
          headers: { Cookie: cookie.split(';')[0], Origin: origin, 'x-csrf-token': body.csrf },
          cache: 'no-store'
        }),
        result = await response.json().catch(() => ({}));
      if (!response.ok)
        throw reportError(
          result?.code || 'ROOM_REPORT_METADATA_FAILED',
          result?.message || result?.error || 'ROOM_REPORT_METADATA_FAILED'
        );
      return result;
    }
  };
}
export function validateRoomReportMetadata(value) {
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    typeof value.filename !== 'string' ||
    typeof value.mime !== 'string' ||
    value.mime.toLowerCase().split(';')[0].trim() !== 'text/html' ||
    !Number.isSafeInteger(value.size) ||
    value.size < 1 ||
    value.size > MAX_REPORT_BYTES ||
    typeof value.localPath !== 'string' ||
    typeof value.workspaceRoot !== 'string' ||
    !isAbsolute(value.localPath) ||
    !isAbsolute(value.workspaceRoot) ||
    !/\.html?$/i.test(value.localPath)
  )
    throw reportError('ROOM_REPORT_METADATA_INVALID');
  const workspaceRoot = resolve(value.workspaceRoot),
    localPath = resolve(value.localPath);
  if (!isInside(workspaceRoot, localPath)) throw reportError('ROOM_REPORT_METADATA_INVALID');
  return { filename: value.filename, size: value.size, mime: 'text/html', localPath, workspaceRoot };
}
async function rejectLinkedPath(candidate, root, fs = { lstat }) {
  if (!isInside(root, candidate)) throw reportError('ROOM_REPORT_PATH_INVALID');
  for (let current = resolve(candidate); ; current = resolve(current, '..')) {
    const info = await fs.lstat(current);
    if (info.isSymbolicLink()) throw reportError('ROOM_REPORT_PATH_INVALID');
    if (current.toLowerCase() === resolve(root).toLowerCase()) return;
    if (parse(current).root === current) throw reportError('ROOM_REPORT_PATH_INVALID');
  }
}
export async function canonicalReportDocument(metadata, fs = { realpath, lstat }) {
  const checked = validateRoomReportMetadata(metadata);
  await rejectLinkedPath(checked.localPath, checked.workspaceRoot, fs);
  const workspaceRoot = await fs.realpath(checked.workspaceRoot),
    localPath = await fs.realpath(checked.localPath);
  if (!isInside(workspaceRoot, localPath)) throw reportError('ROOM_REPORT_PATH_INVALID');
  return { ...checked, workspaceRoot, localPath };
}
async function canonicalReportAsset(candidate, root, fs = { realpath, lstat }) {
  await rejectLinkedPath(candidate, root, fs);
  const localPath = await fs.realpath(candidate);
  if (!isInside(root, localPath)) throw reportError('ROOM_REPORT_PATH_INVALID');
  return localPath;
}
function requestParts(url) {
  const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
  if (
    parts.some(
      (part) =>
        !part ||
        part === '.' ||
        part === '..' ||
        part.startsWith('.') ||
        part.includes(':') ||
        part.includes('\\')
    )
  )
    throw reportError('ROOM_REPORT_PATH_INVALID');
  return parts;
}
export function reportProtocolUrl(token, path) {
  return `${ROOM_REPORT_SCHEME}://report/${encodeURIComponent(token)}/${path.split('/').map(encodeURIComponent).join('/')}`;
}
// Some generated reports embed Markdown with images in a sibling experiment.
// Expose only the named image after checking it against this room's workspace.
async function mapSiblingImages(html, directory, workspaceRoot, token) {
  const pattern = /(!\[[^\]\r\n]{0,512}\]\(\s*|<img\b[^<>]{0,1024}?\bsrc\s*=\s*["'])(\.\.\/(?:[\w -]+\/)*[\w .-]+\.(?:png|jpe?g|webp|gif|svg))(?=[)"'\s])/gi;
  const paths = new Map(), urls = new Map();
  for (const [, , ref] of html.matchAll(pattern)) {
    if (urls.has(ref) || urls.size >= 512 || ref.slice(3).split('/').some(part=>part.startsWith('.'))) continue;
    try {
      const path = await canonicalReportAsset(resolve(directory, ref), workspaceRoot);
      if (!(await lstat(path)).isFile()) continue;
      const id = randomUUID();
      paths.set(id, path);
      urls.set(ref,reportProtocolUrl(token,'__images__/'+id));
    } catch { /* Unavailable image references remain visible in the original document. */ }
  }
  return {paths, html:html.replace(pattern,(original,prefix,ref)=>urls.has(ref)?prefix+urls.get(ref):original)};
}

function rewrittenHtml(source, markedUrl, mermaidUrl) {
  return source
    .replace(
      new RegExp(
        String.raw`(<script\b[^>]*\bsrc\s*=\s*["'])https:\/\/cdn\.jsdelivr\.net\/npm\/marked\/marked\.min\.js(["'])`,
        'gi'
      ),
      `$1${markedUrl}$2`
    )
    .replace(
      new RegExp(
        String.raw`(['"])https:\/\/cdn\.jsdelivr\.net\/npm\/mermaid@11\/dist\/mermaid\.esm\.min\.mjs\1`,
        'gi'
      ),
      `'${mermaidUrl}'`
    );
}

export async function createRoomReportWindow({
  BrowserWindow,
  session,
  net,
  metadata,
  markedPath,
  mermaidPath,
  createWindow = (options) => new BrowserWindow(options)
}) {
  const report = await canonicalReportDocument(metadata),
    token = randomUUID(),
    partition = `room-report:${token}`,
    reportSession = session.fromPartition(partition, { cache: false }),
    directory = resolve(report.localPath, '..'),
    entry = basename(report.localPath),
    entryUrl = reportProtocolUrl(token, entry),
    markedUrl = reportProtocolUrl(token, '__bundled__/marked.min.js'),
    mermaidShimUrl = reportProtocolUrl(token, '__bundled__/mermaid-shim.mjs');
  const mapped = await mapSiblingImages(await readFile(report.localPath,'utf8'), directory, report.workspaceRoot, token);
  await reportSession.protocol.handle(ROOM_REPORT_SCHEME, async (request) => {
    try {
      const url = new URL(request.url);
      if (url.protocol !== `${ROOM_REPORT_SCHEME}:` || url.hostname !== 'report')
        return new Response('Not found', { status: 404 });
      const [requestToken, ...parts] = requestParts(url);
      if (requestToken !== token || !parts.length) return new Response('Not found', { status: 404 });
      if (parts.length === 2 && parts[0] === '__bundled__' && parts[1] === 'marked.min.js' && markedPath)
        return new Response(await readFile(markedPath), {
          headers: { 'content-type': 'text/javascript; charset=utf-8' }
        });
      if (
        parts.length === 2 &&
        parts[0] === '__bundled__' &&
        parts[1] === 'mermaid-shim.mjs' &&
        mermaidPath
      ) {
        const vendor = reportProtocolUrl(token, '__bundled__/mermaid.min.js');
        const shim = `await new Promise((resolve,reject)=>{const script=document.createElement('script');script.src=${JSON.stringify(vendor)};script.onload=resolve;script.onerror=reject;document.head.append(script)});export default globalThis.mermaid;`;
        return new Response(shim, { headers: { 'content-type': 'text/javascript; charset=utf-8' } });
      }
      if (parts.length === 2 && parts[0] === '__bundled__' && parts[1] === 'mermaid.min.js' && mermaidPath)
        return new Response(await readFile(mermaidPath), {
          headers: { 'content-type': 'text/javascript; charset=utf-8' }
        });
      if (parts.length === 2 && parts[0] === '__images__' && mapped.paths.has(parts[1])) {
        const path = await canonicalReportAsset(mapped.paths.get(parts[1]), report.workspaceRoot);
        const response = await net.fetch(pathToFileURL(path).toString());
        return new Response(response.body,{status:response.status,headers:{'content-type':contentType(path),'x-content-type-options':'nosniff'}});
      }
      if (parts.length === 1 && parts[0] === entry)
        return new Response(
          rewrittenHtml(mapped.html, markedUrl, mermaidShimUrl),
          { headers: { 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP } }
        );
      if (!STATIC_EXTENSIONS.has(extname(parts.at(-1)).toLowerCase()))
        return new Response('Not found', { status: 404 });
      const candidate = resolve(directory, ...parts);
      if (!isInside(directory, candidate)) return new Response('Not found', { status: 404 });
      const localPath = await canonicalReportAsset(candidate, directory),
        response = await net.fetch(pathToFileURL(localPath).toString());
      response.headers.set('content-type', contentType(localPath));
      return response;
    } catch {
      return new Response('Not found', { status: 404 });
    }
  });
  reportSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, (details, callback) => {
    if (
      details.url.startsWith(`${ROOM_REPORT_SCHEME}://report/`) ||
      details.url.startsWith('data:') ||
      details.url.startsWith('blob:')
    )
      return callback({});
    return callback({ cancel: true });
  });
  reportSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  reportSession.setPermissionCheckHandler(() => false);
  reportSession.on('will-download', (event) => event.preventDefault());
  const window = createWindow({
    title: report.filename,
    width: 1180,
    height: 860,
    minWidth: 760,
    minHeight: 500,
    autoHideMenuBar: true,
    webPreferences: {
      partition,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      enableRemoteModule: false
    }
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  for (const event of ['will-navigate', 'will-redirect'])
    window.webContents.on(event, (e, url) => {
      if (url !== entryUrl) e.preventDefault();
    });
  window.on('closed', () => {
    try {
      reportSession.protocol.unhandle(ROOM_REPORT_SCHEME);
    } catch {}
  });
  try {
    await window.loadURL(entryUrl);
    return window;
  } catch (error) {
    try {
      window.destroy?.();
    } catch {}
    try {
      reportSession.protocol.unhandle(ROOM_REPORT_SCHEME);
    } catch {}
    throw error;
  }
}
export function createOpenRoomReportHandler({
  getActiveWindow,
  getTrustedOrigin,
  getClient,
  getMarkedPath,
  getMermaidPath,
  session,
  net,
  BrowserWindow
}) {
  return async (event, payload) => {
    if (!trustedRoomReportSender(event, getActiveWindow(), getTrustedOrigin()))
      throw reportError('ROOM_REPORT_UNTRUSTED_SENDER');
    try {
      const request = roomReportRequest(payload),
        metadata = validateRoomReportMetadata(await (await getClient()).metadata(request));
      await createRoomReportWindow({
        BrowserWindow,
        session,
        net,
        metadata,
        markedPath: getMarkedPath?.(),
        mermaidPath: getMermaidPath?.()
      });
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        code:
          typeof error?.code === 'string' && /^ROOM_REPORT_[A-Z_]+$/.test(error.code)
            ? error.code
            : 'ROOM_REPORT_OPEN_FAILED',
        message: String(error?.message || 'Unable to open report.')
      };
    }
  };
}
