import {closeSync, fstatSync, openSync, readSync, realpathSync} from 'node:fs';
import {isAbsolute, join, relative} from 'node:path';

const approvals = new Set(['untrusted','on-request','on-failure','never']);
const sandboxes = new Set(['read-only','workspace-write','danger-full-access','external-sandbox','managed','disabled']);
const reviewers = new Set(['user','auto_review','guardian_subagent']);
function sandboxName(value) {
  if (typeof value==='string' && value.startsWith('{')) {
    try { value=JSON.parse(value); } catch { return null; }
  }
  const type=typeof value==='string'?value:value?.type;
  return sandboxes.has(type)?type:null;
}

function lastNativeContext(path,home,id,cwd,cwdKey) {
  let fd;
  try {
    if (typeof path!=='string' || !isAbsolute(path)) return null;
    const target=realpathSync(path), base=realpathSync(join(home,'sessions')), inside=relative(base,target);
    if (!inside || inside.startsWith('..') || isAbsolute(inside) || !target.endsWith('.jsonl')) return null;
    fd=openSync(target,'r');
    const stat=fstatSync(fd);
    if (!stat.isFile() || !stat.size) return null;
    const read=(position,length)=>{
      const buf=Buffer.alloc(length);
      return buf.subarray(0,readSync(fd,buf,0,length,position)).toString('utf8');
    };
    const header=read(0,Math.min(stat.size,131072)).split('\n',1)[0];
    const meta=JSON.parse(header);
    if (meta.type!=='session_meta'||meta.payload?.id!==id||cwdKey(meta.payload.cwd)!==cwdKey(cwd)) return null;
    const length=Math.min(stat.size,2*1024*1024), start=stat.size-length;
    const lines=read(start,length).split('\n');
    if(start)lines.shift();
    for(let i=lines.length-1;i>=0;i--){
      if (!/"type"\s*:\s*"turn_context"/.test(lines[i].slice(0,180))) continue;
      const row=JSON.parse(lines[i]);
      if(row.type==='turn_context' && cwdKey(row.payload?.cwd)===cwdKey(cwd))return row.payload;
    }
  } catch { /* Older or partial transcripts may only have the native database fields. */ }
  finally { if (fd!==undefined) closeSync(fd); }
  return null;
}

export function nativeAccessFromThread(row,home,id,cwd,cwdKey) {
  const last=lastNativeContext(row.rollout_path,home,id,cwd,cwdKey);
  const approvalPolicy=approvals.has(last?.approval_policy)?last.approval_policy:approvals.has(row.approval_mode)?row.approval_mode:null;
  const sandboxMode=sandboxName(last?.sandbox_policy)||sandboxName(row.sandbox_policy);
  const reviewer=reviewers.has(last?.approvals_reviewer)?last.approvals_reviewer:null;
  return approvalPolicy||sandboxMode||reviewer?{approvalPolicy,sandboxMode,...(reviewer && {approvalsReviewer:reviewer})}:null;
}
