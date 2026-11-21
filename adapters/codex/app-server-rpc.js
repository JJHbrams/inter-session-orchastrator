import {spawn} from 'node:child_process';
import {existsSync,readdirSync,statSync} from 'node:fs';
import {join} from 'node:path';

const MAX_LINE_BYTES=2_000_000;
const key=id=>`${typeof id}:${String(id)}`;

export function resolveCodexAppServerLauncher({command,platform=process.platform,env=process.env,exists=existsSync,readDir=readdirSync,stat=statSync,node=process.execPath}={}) {
  if(command)return {command,args:[]};
  if(platform==='win32'){
    const root=env.LOCALAPPDATA&&join(env.LOCALAPPDATA,'OpenAI','Codex','bin');
    try {
      const candidates=[];
      for(const entry of readDir(root,{withFileTypes:true})){
        if(!entry.isDirectory())continue;
        const path=join(root,entry.name,'codex.exe');
        if(exists(path))candidates.push({path,modified:stat(path).mtimeMs});
      }
      // Folder names are build hashes and do not sort by release date.
      candidates.sort((a,b)=>b.modified-a.modified);
      if(candidates.length)return {command:candidates[0].path,args:[]};
    } catch {}
    const npm=env.APPDATA&&join(env.APPDATA,'npm','node_modules','@openai','codex','bin','codex.js');
    if(npm&&exists(npm))return {command:node,args:[npm]};
  }
  return {command:'codex',args:[]};
}

export function createCodexAppServerRpc({command,args=['app-server'],spawnProcess=spawn,timeoutMs=20_000,closeTimeoutMs=1_000,launcher=resolveCodexAppServerLauncher({command}),codexHome=null,cwd=undefined,onNotification=null,onRequest=null}={}) {
  let child=null,nextId=1,buffer='',closed=false,closing=false,initialized=null;
  const pending=new Map();
  const failAll=error=>{for(const entry of pending.values()){clearTimeout(entry.timer);entry.reject(error);}pending.clear();};
  const write=row=>{try{if(child?.stdin&&!child.stdin.destroyed)child.stdin.write(JSON.stringify(row)+'\n');}catch(error){if(error?.code!=='EPIPE')failAll(error);}};
  const replyError=(id,code,message,data)=>write({jsonrpc:'2.0',id,error:{code,message,...(data===undefined?{}:{data})}});
  const finishChild=error=>{if(closed)return;closed=true;failAll(error||Error('Codex app-server closed'));};
  const handleInbound=async row=>{
    if(row.method&&row.id!==undefined){
      if(typeof onRequest!=='function')return replyError(row.id,-32601,'Host does not broker this request.');
      try { const result=await onRequest(row.method,row.params,row.id);write({jsonrpc:'2.0',id:row.id,result}); }
      catch(error){replyError(row.id,-32603,error?.message||'Host request handler failed.');}
      return;
    }
    if(row.method){try{await onNotification?.(row.method,row.params);}catch{};return;}
    if(row.id===undefined)return;
    const entry=pending.get(key(row.id));if(!entry)return;
    pending.delete(key(row.id));clearTimeout(entry.timer);
    if(row.error){const error=Object.assign(Error(row.error.message||'Codex app-server request failed'),{code:row.error.code,data:row.error.data});entry.reject(error);}else entry.resolve(row.result);
  };
  const open=()=>{
    if(child)return child;
    try { child=spawnProcess(launcher.command,[...launcher.args,...args],{shell:false,stdio:['pipe','pipe','pipe'],windowsHide:true,cwd,env:codexHome?{...process.env,CODEX_HOME:codexHome}:process.env}); }
    catch(error){finishChild(error);throw error;}
    child.stdout?.setEncoding?.('utf8');
    child.stdout?.on('data',chunk=>{
      buffer+=chunk;
      for(;;){const end=buffer.indexOf('\n');if(end<0)break;const line=buffer.slice(0,end);buffer=buffer.slice(end+1);if(Buffer.byteLength(line)>MAX_LINE_BYTES){try{child.kill();}catch{};return finishChild(Error('Codex app-server response exceeded limit'));}let row;try{row=JSON.parse(line);}catch{continue;}void handleInbound(row);}
      if(Buffer.byteLength(buffer)>MAX_LINE_BYTES){try{child.kill();}catch{};finishChild(Error('Codex app-server response exceeded limit'));}
    });
    child.stderr?.on('data',()=>{});
    child.stdin?.on('error',error=>{if(error?.code!=='EPIPE')finishChild(error);});
    child.once?.('error',error=>finishChild(error));
    child.once?.('close',()=>finishChild(Error('Codex app-server closed')));
    return child;
  };
  const rawRequest=(method,params)=>new Promise((resolve,reject)=>{
    if(closed||closing)return reject(Error('Codex app-server is closed'));
    let process;try{process=open();}catch(error){return reject(error);}
    const id=nextId++,entry={resolve,reject,timer:null};
    entry.timer=setTimeout(()=>{if(pending.delete(key(id)))reject(Error(`Codex app-server timed out: ${method}`));},timeoutMs);
    pending.set(key(id),entry);
    if(!process.stdin||process.stdin.destroyed){pending.delete(key(id));clearTimeout(entry.timer);return reject(Error('Codex app-server stdin closed'));}
    write({jsonrpc:'2.0',id,method,params});
  });
  const initialize=()=>initialized||(initialized=rawRequest('initialize',{clientInfo:{name:'session-rooms',version:'1.0'},capabilities:{experimentalApi:true}}).then(result=>{write({jsonrpc:'2.0',method:'initialized',params:{}});return result;}));
  const request=async(method,params)=>method==='initialize'?initialize():(await initialize(),rawRequest(method,params));
  const close=async()=>{
    if(closed||closing)return;closing=true;const process=child;
    if(!process){closed=true;return;}
    try{process.stdin?.end();}catch{}
    await new Promise(done=>{if(process.exitCode!=null)return done();const timer=setTimeout(()=>{try{process.kill();}catch{};done();},closeTimeoutMs);process.once?.('close',()=>{clearTimeout(timer);done();});});
    finishChild(Error('Codex app-server closed'));
  };
  return {request,initialize,close};
}
