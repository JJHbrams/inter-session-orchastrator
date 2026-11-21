import { lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { extname, isAbsolute, relative, resolve } from 'node:path';
import { marked } from 'marked';
import { fileImageMime, validateWorkspace } from './workspace.js';

const DOCUMENT_MIMES = new Map([
  ['.html', 'text/html'],
  ['.htm', 'text/html'],
  ['.md', 'text/markdown'],
  ['.markdown', 'text/markdown'],
  ['.txt', 'text/plain'],
  ['.log', 'text/plain'],
  ['.json', 'application/json'],
  ['.csv', 'text/csv'],
  ['.tsv', 'text/tab-separated-values'],
  ['.pdf', 'application/pdf'],
  ['.doc', 'application/msword'],
  ['.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
  ['.xls', 'application/vnd.ms-excel'],
  ['.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
  ['.ppt', 'application/vnd.ms-powerpoint'],
  ['.pptx', 'application/vnd.openxmlformats-officedocument.presentationml.presentation']
]);
const IMAGE_EXTENSIONS = new Set(['.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg']);
const OUTPUT_EXTENSIONS = new Set([...DOCUMENT_MIMES.keys(), ...IMAGE_EXTENSIONS]);
const MAX_REPORT_BYTES = 10 * 1024 * 1024,
  MAX_CACHE = 64,
  sourceCache = new Map(),
  assetCache = new Map();
const invalid = () => {
  throw Error('출력 자료 경로가 올바르지 않아.');
};
function remember(cache, key, value) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > MAX_CACHE) cache.delete(cache.keys().next().value);
  return value;
}
function safeSegment(segment) {
  const base = segment.split('.')[0].toUpperCase();
  return (
    segment &&
    !segment.startsWith('.') &&
    !segment.endsWith('.') &&
    !segment.endsWith(' ') &&
    !segment.includes(':') &&
    ![
      'CON',
      'PRN',
      'AUX',
      'NUL',
      'CLOCK$',
      'COM1',
      'COM2',
      'COM3',
      'COM4',
      'COM5',
      'COM6',
      'COM7',
      'COM8',
      'COM9',
      'LPT1',
      'LPT2',
      'LPT3',
      'LPT4',
      'LPT5',
      'LPT6',
      'LPT7',
      'LPT8',
      'LPT9'
    ].includes(base)
  );
}
function normalizeReference(value, allowed) {
  if (typeof value !== 'string') invalid();
  let path = value.trim().split(/[?#]/, 1)[0];
  try {
    if (path.includes('%')) path = decodeURIComponent(path);
  } catch {
    invalid();
  }
  if (
    !path ||
    /%[0-9a-f]{2}/i.test(path) ||
    path.includes('\0') ||
    path.includes('\\') ||
    path.startsWith('/') ||
    path.startsWith('//') ||
    /^[a-z][a-z0-9+.-]*:/i.test(path)
  )
    invalid();
  while (path.startsWith('./')) path = path.slice(2);
  const parts = path.split('/');
  if (parts.some((part) => part === '.' || part === '..' || !safeSegment(part))) invalid();
  const extension = extname(parts.at(-1)).toLowerCase();
  if (!allowed.has(extension)) invalid();
  return parts.join('/');
}
function contained(root, path) {
  const value = relative(root, path);
  return value !== '' && !isAbsolute(value) && !value.startsWith('..');
}
function checkedFile(root, safe) {
  const rootPath = realpathSync(root),
    candidate = resolve(rootPath, ...safe.split('/'));
  if (!contained(rootPath, candidate)) invalid();
  let current = rootPath;
  for (const part of safe.split('/')) {
    current = resolve(current, part);
    if (lstatSync(current).isSymbolicLink()) invalid();
  }
  const path = realpathSync(candidate),
    details = statSync(path);
  if (!details.isFile() || !contained(rootPath, path)) invalid();
  const extension = extname(safe).toLowerCase(),
    mime = IMAGE_EXTENSIONS.has(extension)
      ? extension === '.svg'
        ? 'image/svg+xml'
        : fileImageMime(path)
      : DOCUMENT_MIMES.get(extension);
  if (!mime) invalid();
  return {
    path,
    relative: safe,
    filename: safe.split('/').at(-1),
    size: details.size,
    mtimeMs: details.mtimeMs,
    mime,
    extension
  };
}
function sourceRow(store, roomId, kind, id) {
  const query =
    kind === 'messages'
      ? 'SELECT m.body,r.cwd FROM messages m JOIN rooms r ON r.id=m.room_id WHERE m.id=? AND m.room_id=?'
      : kind === 'decisions'
        ? 'SELECT d.body,r.cwd FROM decisions d JOIN rooms r ON r.id=d.room_id WHERE d.id=? AND d.room_id=?'
        : null;
  if (!query) invalid();
  const row = store.db.prepare(query).get(id, roomId);
  if (!row) invalid();
  return row;
}
function sourceLinks(key, body) {
  const cached = sourceCache.get(key);
  if (cached?.body === body) return cached.refs;
  const refs = [];
  marked.walkTokens(marked.lexer(body, { gfm: true }), (token) => {
    if (token.type === 'link' && typeof token.href === 'string')
      try {
        refs.push(normalizeReference(token.href, OUTPUT_EXTENSIONS));
      } catch {}
  });
  return remember(sourceCache, key, { body, refs }).refs;
}
function declaredImage(value) {
  if(typeof value==='string' && value.startsWith('../'))return '../'+normalizeReference(value.slice(3), IMAGE_EXTENSIONS);
  return normalizeReference(value, IMAGE_EXTENSIONS);
}
function reportImages(report) {
  const key = `${report.path}\0${report.size}\0${report.mtimeMs}`, cached=assetCache.get(key);
  if(cached)return cached;
  if(report.size>MAX_REPORT_BYTES)invalid();
  const html=readFileSync(report.path,'utf8'), refs=new Set();
  const add=value=>{try{refs.add(declaredImage(value));}catch{}};
  for(const match of html.matchAll(/<img\b[^>]*?\bsrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi))add(match[1]??match[2]??match[3]);
  for(const match of html.matchAll(/!\[[^\]\r\n]{0,512}\]\(\s*([^\s()"'<>]+)\s*\)/g))add(match[1]);
  return remember(assetCache,key,refs);
}
export function resolveMessageOutput(store, { roomId, sourceKind, sourceId, ref, asset = null }) {
  const source = sourceRow(store, roomId, sourceKind, sourceId),
    root = validateWorkspace(source.cwd),
    reportRef = normalizeReference(ref, OUTPUT_EXTENSIONS);
  if (!sourceLinks(`${sourceKind}:${roomId}:${sourceId}`, source.body).includes(reportRef)) invalid();
  const report = checkedFile(root, reportRef);
  if (!asset) return { ...report, workspaceRoot: root, localPath: report.path };
  if (!['.html', '.htm'].includes(report.extension)) invalid();
  const assetRef=declaredImage(asset);
  if(!reportImages(report).has(assetRef))invalid();
  const folders=reportRef.split('/').slice(0,-1);
  if(assetRef.startsWith('../') && !folders.length)invalid();
  const relativeAsset=assetRef.startsWith('../')?[...folders.slice(0,-1),assetRef.slice(3)]:[...folders,assetRef];
  const assetFile=checkedFile(root,relativeAsset.join('/'));
  return { ...assetFile, workspaceRoot: root, localPath: assetFile.path, asset: true };
}
