import {createHash} from 'node:crypto';
import {stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import {isAbsolute, join, normalize, resolve, win32} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {nativeAccessFromThread} from './native-access.js';

const threadId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const defaultCodexHome = () => resolve(process.env.CODEX_HOME || join(homedir(), '.codex'));
const cleanPath = value => value.replace(/^\\\\\?\\UNC\\/i, '\\\\').replace(/^\\\\\?\\([a-z]:\\)/i, '$1');
export function codexCwdKey(value) {
  if (typeof value !== 'string' || !value) return null;
  const path = cleanPath(value);
  if (/^(?:[a-z]:[\\/]|[\\/]{2})/i.test(path)) return win32.resolve(path).toLowerCase();
  return isAbsolute(path) ? normalize(resolve(path)) : null;
}

export async function verifyCodexThread(input, {codexHome=defaultCodexHome()}={}) {
  const id = input?.nativeId ?? input?.native_id;
  const cwdKey = codexCwdKey(input?.cwd);
  const unavailable = (reasonCode,reason) => ({ok:false,reasonCode,reason});
  if (input?.provider !== 'codex' || !threadId.test(id || '') || !cwdKey ||
      !['codex/local','orca/local','local'].includes(input.host || 'codex/local') ||
      (input.profile && input.profile !== 'default')) {
    return unavailable('identity_changed','로컬 Codex 대화 ID와 작업 폴더를 확인해 줘.');
  }
  let db;
  try {
    db = new DatabaseSync(join(codexHome,'state_5.sqlite'), {readOnly:true});
    const columns=new Set(db.prepare('PRAGMA table_info(threads)').all().map(column=>column.name));
    const selected=['id','cwd','archived'];
    if(columns.has('approval_mode'))selected.push('approval_mode');
    if(columns.has('sandbox_policy'))selected.push('sandbox_policy');
    if(columns.has('rollout_path'))selected.push('rollout_path');
    const row = db.prepare(`SELECT ${selected.join(',')} FROM threads WHERE id=?`).get(id);
    if (!row || row.id !== id || codexCwdKey(row.cwd) !== cwdKey) {
      return unavailable('identity_changed','Codex에 저장된 대화 ID와 작업 폴더가 일치하지 않아.');
    }
    if (row.archived) return unavailable('thread_archived','보관된 대화야. Codex에서 보관 해제한 뒤 초대해 줘.');
    if (!(await stat(cleanPath(row.cwd))).isDirectory()) return unavailable('cwd_missing','원래 Codex 작업 폴더를 열 수 없어.');
    const access=nativeAccessFromThread(row,codexHome,id,row.cwd,codexCwdKey);
    const incarnation = createHash('sha256').update(JSON.stringify([resolve(codexHome),id,cwdKey])).digest('hex');
    return {provider:'codex',host:input.host || 'codex/local',profile:'default',nativeId:id,
      cwd:input.cwd,handle:id,incarnation:'codex-direct:'+incarnation,ownership:'borrowed',mode:'resume',
      verified:true,capabilities:{transport:'codex-direct',followup:true,automaticInput:true,steer:false,mcpPull:false,rawInspect:false,
        ...(access?{nativeAccess:access}:{})}};
  } catch (error) {
    return unavailable('native_metadata_unavailable',error.code==='ENOENT'?'원래 Codex 작업 폴더를 열 수 없어.':'로컬 Codex 대화 기록을 확인할 수 없어.');
  } finally { db?.close(); }
}
