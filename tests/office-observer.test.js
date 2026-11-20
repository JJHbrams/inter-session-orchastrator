import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {OfficeObserver} from '../adapters/office/observer.js';
const now=Date.parse('2026-11-16T00:00:00Z'),member=(provider,id,cwd)=>({id:'m',session_id:'s',provider,native_id:id,cwd,alias:'A'}),line=x=>JSON.stringify(x)+'\n';
test('Codex exact identity keeps historical terminal children out of the room',async()=>{let d=await mkdtemp(join(tmpdir(),'office-')),r=join(d,'codex'),cwd='C:/x';await mkdir(join(r,'2026','11','16'),{recursive:true});let root=join(r,'2026','11','16','root.jsonl'),child=join(r,'2026','11','16','child.jsonl');await writeFile(root,line({type:'session_meta',payload:{id:'root',cwd}})+line({type:'response_item',timestamp:'2026-11-16T00:00:00Z',payload:{type:'function_call',call_id:'a',name:'shell'}})+line({type:'response_item',payload:{type:'function_call_output',call_id:'a'}}));await writeFile(child,line({type:'session_meta',payload:{id:'kid',cwd,source:{subagent:{thread_spawn:{parent_thread_id:'root'}}}}})+line({type:'event_msg',timestamp:'2026-11-16T00:00:00Z',payload:{type:'task_complete'}}));let s=await new OfficeObserver({officeRoots:{codex:r},clock:()=>now}).observe({id:'r',members:[member('codex','root',cwd)]});assert.equal(s.agents[0].state,'running');assert.equal(s.agents.length,1)});
test('Claude root and sidechain require exact cwd and parent directory',async()=>{let d=await mkdtemp(join(tmpdir(),'office-')),r=join(d,'claude'),cwd='C:/x';await mkdir(join(r,'root','subagents'),{recursive:true});await writeFile(join(r,'root','root.jsonl'),line({sessionId:'root',cwd,timestamp:'2026-11-16T00:00:00Z',message:{content:[{type:'tool_use',id:'t',name:'Read'}]}})+line({sessionId:'root',cwd,message:{content:[{type:'tool_result',tool_use_id:'t'}]}})+line({sessionId:'root',cwd,message:{stop_reason:'end_turn'}}));await writeFile(join(r,'root','agent-k.jsonl'),line({isSidechain:true,agentId:'kid',timestamp:'2026-11-16T00:00:00Z',message:{stop_reason:'end_turn'}}));let s=await new OfficeObserver({officeRoots:{claude:r},clock:()=>now}).observe({id:'r',members:[member('claude','root',cwd)]});assert.equal(s.agents[0].state,'completed')});
test('member chair role is copied to transcript and fallback parents but never inherited by children', async () => {
 const directory = await mkdtemp(join(tmpdir(), 'office-'));
 const codex = join(directory, 'codex');
 const day = join(codex, '2026', '11', '16');
 const cwd = 'C:/x';
 const timestamp = new Date(now).toISOString();
 await mkdir(day, {recursive:true});
 await writeFile(join(day, 'root.jsonl'), line({type:'session_meta', payload:{id:'root',cwd}}));
 await writeFile(join(day, 'child.jsonl'), line({
  type:'session_meta', payload:{id:'kid',cwd,source:{subagent:{thread_spawn:{parent_thread_id:'root'}}}}
 }) + line({type:'event_msg',timestamp,payload:{type:'task_started'}}) +
  line({type:'response_item',timestamp,payload:{type:'function_call',call_id:'kid-call',name:'shell'}}));
 const room = {id:'r', members:[
  {...member('codex','root',cwd),role:'chair'},
  {...member('codex','missing',cwd),id:'m2',session_id:'fallback',role:'chair'}
 ]};
 const snapshot = await new OfficeObserver({officeRoots:{codex},clock:()=>now}).observe(room);
 assert.equal(snapshot.agents.find(agent => agent.id === 's')?.role, 'chair');
 assert.equal(snapshot.agents.find(agent => agent.id === 'fallback')?.role, 'chair');
 assert.equal(snapshot.agents.find(agent => agent.parentId === 's')?.role, 'participant');
});
test('office snapshots expose only the latest user or speaker discussion marker', async () => {
 const observer = new OfficeObserver({officeRoots:{},clock:()=>now});
 const snapshot = await observer.observe({id:'r',members:[],messages:[
  {id:'system-post',kind:'post',provenance:'coordinator',body:'internal dispatch'},
  {id:'user-post',kind:'post',provenance:'user',body:'new topic'},
  {id:'targeted-job',kind:'followup',provenance:'user',body:'edit the document'},
  {id:'attachment-only',kind:'attachment',body:'file'}
 ]});
 assert.equal(snapshot.discussionRevision,'user-post');
 await observer.close();
});
