import {open, readFile, readdir, stat} from 'node:fs/promises';
import {join} from 'node:path';

const restrictive=new Set(['plan','manual','dontask']);
const modeOf=value=>{
  if(!value||typeof value!=='object')return null;
  const raw=value.permissionMode??value.permission_mode??value.permissions?.defaultMode??value.permissions?.default_mode;
  return typeof raw==='string'?raw.trim():null;
};
async function json(path) { return JSON.parse(await readFile(path,'utf8')); }

// A missing settings file is a known absence. A present-but-unreadable settings
// file is not: avoid overriding whatever policy the native client will enforce.
async function setting(path) {
  try { const info=await stat(path);if(!info.isFile())return {present:false};return {present:true,value:await json(path)}; }
  catch(error) { return error?.code==='ENOENT'?{present:false}:{present:true,unavailable:true}; }
}

async function transcriptMode(configDirectory,nativeId) {
  if(!nativeId)return {present:false};
  let dirs;try{dirs=await readdir(join(configDirectory,'projects'),{withFileTypes:true});}catch(error){return error?.code==='ENOENT'?{present:false}:{present:true,unavailable:true};}
  const found=[];
  for(const dir of dirs){if(!dir.isDirectory())continue;const file=join(configDirectory,'projects',dir.name,nativeId+'.jsonl');
    let handle,data,start=0;try{
      const info=await stat(file);if(!info.isFile())continue;
      const length=Math.min(info.size,2_000_000);start=info.size-length;handle=await open(file,'r');
      const buffer=Buffer.alloc(length);const read=await handle.read(buffer,0,length,start);data=buffer.subarray(0,read.bytesRead).toString('utf8');
    }catch(error){if(error?.code==='ENOENT')continue;return {present:true,unavailable:true};}finally{await handle?.close();}
    const lines=data.split(/\r?\n/);if(start)lines.shift();
    let mode=null;
    for(const line of lines){if(!line.trim())continue;let row;try{row=JSON.parse(line);}catch{return {present:true,unavailable:true};}
      // Only Claude's dedicated native mode records are authoritative. User,
      // assistant, tool and arbitrary payload text cannot select a policy.
      if(row?.type==='mode'&&typeof row.mode==='string'&&row.mode.trim())mode=row.mode.trim();
    }
    found.push(mode);
  }
  if(found.length>1)return {present:true,unavailable:true};
  return found[0]?{present:true,mode:found[0]}:{present:false};
}

export async function claudeAutoPermissionPolicy({configDirectory,cwd,nativeId=null}={}) {
  const paths=[join(configDirectory,'settings.json'),join(cwd,'.claude','settings.json'),join(cwd,'.claude','settings.local.json')];
  // Managed settings, when present, have final precedence. Callers can inject a
  // stricter resolver for enterprise-specific managed locations.
  if(process.env.CLAUDE_MANAGED_SETTINGS_PATH)paths.push(process.env.CLAUDE_MANAGED_SETTINGS_PATH);
  const sources=[];
  for(const path of paths){const source=await setting(path);if(source.unavailable)return {allowAuto:false,reason:'settings_unavailable'};if(source.present)sources.push(source.value);}
  const native=await transcriptMode(configDirectory,nativeId);
  if(native.unavailable)return {allowAuto:false,reason:'native_metadata_unavailable'};
  const modes=[...sources.map(modeOf),native.mode].filter(Boolean).map(mode=>mode.toLowerCase());
  if(modes.some(mode=>restrictive.has(mode)))return {allowAuto:false,reason:'restrictive_native_mode'};
  return {allowAuto:true,reason:'no_restrictive_native_mode'};
}
