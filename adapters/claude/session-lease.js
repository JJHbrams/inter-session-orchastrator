import {writeAtomicJson} from './atomic-file.js';
import {createHash,randomUUID} from 'node:crypto';
import {execFile} from 'node:child_process';
import {homedir} from 'node:os';
import {mkdir,readFile,rename,rm} from 'node:fs/promises';
import {promisify} from 'node:util';
import {join,resolve,relative} from 'node:path';

const digest=value=>createHash('sha256').update(String(value)).digest('hex');
const inside=(root,path)=>{const r=relative(resolve(root),resolve(path));return r!==''&&!r.startsWith('..')&&!r.includes(':');};
const read=async path=>JSON.parse(await readFile(path,'utf8'));
const atomic=writeAtomicJson;

export function createProcessInspector({run=promisify(execFile),inspectCommand=null}={}){
 const powershell=pid=>run('powershell.exe',['-NoProfile','-NonInteractive','-Command',`try{$p=[System.Diagnostics.Process]::GetProcessById(${Number(pid)});try{[pscustomobject]@{pid=$p.Id;start=$p.StartTime.ToFileTimeUtc().ToString()}|ConvertTo-Json -Compress}catch{[pscustomobject]@{unknown=$true}|ConvertTo-Json -Compress}}catch [System.ArgumentException]{'{"alive":false}'}catch{[pscustomobject]@{unknown=$true}|ConvertTo-Json -Compress}`],{encoding:'utf8',windowsHide:true,shell:false,timeout:5000,maxBuffer:16384});
 const probe=async pid=>{if(!Number.isInteger(Number(pid))||Number(pid)<1)throw Error('invalid process identity');if(process.platform==='win32'){const {stdout}=await powershell(pid),value=JSON.parse(stdout.trim());if(value.alive===false)return null;if(value.unknown||!value.start)throw Error('process identity unavailable');return {pid:Number(value.pid),start:String(value.start)};}try{const stat=await readFile(`/proc/${Number(pid)}/stat`,'utf8'),tail=stat.slice(stat.lastIndexOf(')')+2).trim().split(/\s+/),start=tail[19];if(!start)throw Error('process identity unavailable');return {pid:Number(pid),start:String(start)};}catch(error){if(error?.code==='ENOENT')return null;throw error;}};
 async function inspect(pid){
  if(!inspectCommand)return probe(pid);
  const expected=Number(pid);
  if(!Number.isInteger(expected)||expected<1||expected>0xffffffff)throw Error('invalid process identity');
  const {stdout}=await run(inspectCommand,['--inspect-pid',String(expected)],{encoding:'utf8',windowsHide:true,shell:false,timeout:5000,maxBuffer:16384});
  const value=JSON.parse(stdout);
  if(value?.pid!==expected)throw Error('unexpected process identity');
  if(value.alive===false && value.start==null)return null;
  if(value.alive===false||typeof value.start!=='string'||!/^\d{1,20}$/.test(value.start)||
     BigInt(value.start)===0n||BigInt(value.start)>0xffffffffffffffffn)throw Error('process start identity unavailable');
  return {pid:expected,start:value.start};
 }
 return {async self(){const value=await inspect(process.pid);if(!value?.start)throw Error('self process identity unavailable');return value;},inspect};
}

export class ClaudeSessionLease {
 constructor({root,configDirectory=process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude'),processInspector=createProcessInspector()}={}){this.root=resolve(root||join(configDirectory,'session-rooms-leases'));this.processInspector=processInspector;}
 path(sessionId){return join(this.root,digest(sessionId));}
 file(path){if(!inside(this.root,path))throw Error('lease path escapes root');return join(path,'lease.json');}
 async state(path){try{return await read(this.file(path));}catch{return null;}}
 async acquire(sessionId){const path=this.path(sessionId),token=randomUUID();await mkdir(this.root,{recursive:true});const owner=await this.processInspector.self();const value={sessionId,token,phase:'acquired',owner,createdAt:new Date().toISOString()};try{await mkdir(path);await atomic(this.file(path),value);return {...value,path};}catch(error){if(error?.code!=='EEXIST')throw error;return this.contend(sessionId,path);}}
 async dead(identity){if(!identity?.pid||!identity?.start)return false;try{const actual=await this.processInspector.inspect(identity.pid);return !actual||String(actual.start)!==String(identity.start);}catch{return false;}}
 async tombstone(path,sessionId,current,accept){const tombstone=join(this.root,`.reclaimed-${digest(sessionId)}-${randomUUID()}`);try{await rename(path,tombstone);}catch{return false;}const moved=await this.state(tombstone);if(!moved||moved.token!==current.token||!accept(moved)){try{await rename(tombstone,path);}catch{}return false;}await rm(tombstone,{recursive:true,force:true});return true;}
 async contend(sessionId,path){const gate=`${path}.reclaim`;try{await mkdir(gate);}catch{return {ok:false,reasonCode:'session_lease_held'};}try{const current=await this.state(path);if(!current||current.sessionId!==sessionId||!current.owner?.pid||!current.owner?.start)return {ok:false,reasonCode:'session_lease_held'};const acquired=current.phase==='acquired'&&!current.childPid&&!current.childStart&&await this.dead(current.owner);const closed=current.phase==='closed'&&await this.dead(current.owner)&&await this.dead({pid:current.childPid,start:current.childStart});if(!acquired&&!closed)return {ok:false,reasonCode:'session_lease_held',owner:current};if(!await this.tombstone(path,sessionId,current,moved=>moved.phase===current.phase))return {ok:false,reasonCode:'session_lease_held'};return this.acquire(sessionId);}finally{await rm(gate,{recursive:true,force:true});}}
 async reconcileCompleted(sessionId,{token,operationId,child}={}){const path=this.path(sessionId),gate=`${path}.reclaim`;if(!token||!operationId||!child?.pid||!child?.start)return false;try{await mkdir(gate);}catch{return false;}try{const current=await this.state(path);if(!current||current.token!==token||current.operationId!==operationId||!['launching','running','unknown','closed'].includes(current.phase)||String(current.childPid)!==String(child.pid)||String(current.childStart)!==String(child.start))return false;if(!await this.dead(current.owner)||!await this.dead(child))return false;return this.tombstone(path,sessionId,current,moved=>moved.token===token&&moved.operationId===operationId&&String(moved.childPid)===String(child.pid)&&String(moved.childStart)===String(child.start));}finally{await rm(gate,{recursive:true,force:true});}}
 // A peer is never our child. The caller has durably established a completed reply.
 async reconcilePeer(sessionId,{token,operationId}={}){
   if(!token||!operationId)return false;
   const path=this.path(sessionId),gate=path+'.reclaim';
   const matches=value=>value?.sessionId===sessionId&&value.token===token&&
     value.operationId===operationId&&value.phase==='peer_pending'&&!value.childPid&&!value.childStart;
   try{await mkdir(gate);}catch{return false;}
   try{
     const current=await this.state(path);
     return matches(current)&&await this.tombstone(path,sessionId,current,matches);
   }finally{await rm(gate,{recursive:true,force:true});}
 }
 async update(lease,patch){const current=await this.state(lease.path);if(!current||current.token!==lease.token)throw Error('lease ownership changed');const next={...current,...patch};await atomic(this.file(lease.path),next);return {...lease,...next};}
 async release(lease){const current=await this.state(lease.path);if(!current||current.token!==lease.token||current.phase!=='closed')return false;if(current.childPid){let child;try{child=await this.processInspector.inspect(current.childPid);}catch{return false;}if(child&&String(child.start)===String(current.childStart))return false;}await rm(lease.path,{recursive:true,force:true});return true;}
}
