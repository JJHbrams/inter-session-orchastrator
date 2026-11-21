import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {PassThrough} from 'node:stream';
import {createCodexAppServerRpc,resolveCodexAppServerLauncher} from '../adapters/codex/app-server-rpc.js';

function harness(options={}){
 const child=new EventEmitter();child.stdin=new PassThrough();child.stdout=new PassThrough();child.stderr=new PassThrough();child.kill=()=>{child.killed=true;child.emit('close',9);};child.exitCode=null;
 const writes=[];child.stdin.on('data',line=>writes.push(...line.toString('utf8').trim().split('\n').filter(Boolean).map(JSON.parse)));child.stdin.once('finish',()=>child.emit('close',0));
 const calls=[];const spawnProcess=(command,args,spawnOptions)=>{calls.push({command,args,spawnOptions});return child;};
 return {child,writes,calls,rpc:createCodexAppServerRpc({spawnProcess,timeoutMs:200,...options})};
}
function respond(child,id,result={}){child.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');}

test('initializes once with experimental API and preserves numeric request IDs',async()=>{
 const h=harness();const first=h.rpc.request('thread/start',{cwd:'C:/work'});await new Promise(r=>setImmediate(r));
 assert.deepEqual(h.writes[0],{jsonrpc:'2.0',id:1,method:'initialize',params:{clientInfo:{name:'session-rooms',version:'1.0'},capabilities:{experimentalApi:true}}});
 respond(h.child,1,{serverInfo:{name:'codex'}});await new Promise(r=>setImmediate(r));
 assert.deepEqual(h.writes[1],{jsonrpc:'2.0',method:'initialized',params:{}});assert.deepEqual(h.writes[2],{jsonrpc:'2.0',id:2,method:'thread/start',params:{cwd:'C:/work'}});
 respond(h.child,2,{thread:{id:'thread'}});assert.deepEqual(await first,{thread:{id:'thread'}});await h.rpc.close();
});

test('dispatches notifications and replies to server requests only through explicit callbacks',async()=>{
 const notifications=[],requests=[];const h=harness({onNotification:(method,params)=>notifications.push({method,params}),onRequest:async(method,params,id)=>{requests.push({method,params,id});return {allow:false};}});
 const init=h.rpc.initialize();await new Promise(r=>setImmediate(r));respond(h.child,1,{});await init;
 h.child.stdout.write(JSON.stringify({jsonrpc:'2.0',method:'thread/updated',params:{id:'t'}})+'\n');
 h.child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:'native-7',method:'approval/request',params:{tool:'shell'}})+'\n');await new Promise(r=>setImmediate(r));
 assert.deepEqual(notifications,[{method:'thread/updated',params:{id:'t'}}]);assert.deepEqual(requests,[{method:'approval/request',params:{tool:'shell'},id:'native-7'}]);assert.deepEqual(h.writes.at(-1),{jsonrpc:'2.0',id:'native-7',result:{allow:false}});await h.rpc.close();
});

test('unhandled server requests receive JSON-RPC method-not-found without approval',async()=>{
 const h=harness();const init=h.rpc.initialize();await new Promise(r=>setImmediate(r));respond(h.child,1,{});await init;
 h.child.stdout.write(JSON.stringify({jsonrpc:'2.0',id:44,method:'approval/request',params:{}})+'\n');await new Promise(r=>setImmediate(r));
 assert.deepEqual(h.writes.at(-1),{jsonrpc:'2.0',id:44,error:{code:-32601,message:'Host does not broker this request.'}});await h.rpc.close();
});

test('normal close ends stdin and waits for native exit before forced kill',async()=>{
 const h=harness({closeTimeoutMs:100});const init=h.rpc.initialize();await new Promise(r=>setImmediate(r));respond(h.child,1,{});await init;
 const closing=h.rpc.close();assert.equal(h.child.killed,undefined);h.child.exitCode=0;h.child.emit('close',0);await closing;assert.equal(h.child.killed,undefined);await assert.rejects(()=>h.rpc.request('thread/start',{}),/closed/);
});

test('Windows prefers a shipped executable over the npm wrapper',()=>{
 const root='C:/Local',app='C:/Roaming';
 const launcher=resolveCodexAppServerLauncher({platform:'win32',env:{LOCALAPPDATA:root,APPDATA:app},exists:path=>path.endsWith('codex.exe')||path.endsWith('codex.js'),
   readDir:()=>['fff-old','aaa-new'].map(name=>({name,isDirectory:()=>true})),stat:path=>({mtimeMs:path.includes('aaa-new')?2:1}),node:'node.exe'});
 assert.match(launcher.command,/aaa-new[\\/]codex\.exe$/);assert.deepEqual(launcher.args,[]);
});
