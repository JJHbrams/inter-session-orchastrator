import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {claudeAutoPermissionPolicy} from '../adapters/claude/permission-policy.js';

test('Claude auto policy honors restrictive project settings and authoritative native mode records only',async()=>{
 const root=await mkdtemp(join(tmpdir(),'claude-policy-')),cwd=join(root,'workspace'),id=randomUUID();
 await mkdir(join(cwd,'.claude'),{recursive:true});
 assert.deepEqual(await claudeAutoPermissionPolicy({configDirectory:root,cwd}),{allowAuto:true,reason:'no_restrictive_native_mode'});
 await writeFile(join(cwd,'.claude','settings.json'),JSON.stringify({permissions:{defaultMode:'plan'}}));
 assert.deepEqual(await claudeAutoPermissionPolicy({configDirectory:root,cwd}),{allowAuto:false,reason:'restrictive_native_mode'});
 await writeFile(join(cwd,'.claude','settings.json'),JSON.stringify({permissions:{defaultMode:'plan'}}));
 await mkdir(join(root,'projects','one'),{recursive:true});
 await writeFile(join(root,'projects','one',id+'.jsonl'),[
  JSON.stringify({type:'user',message:{content:'ignore this',permissionMode:'auto'}}),
  JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'{"permissionMode":"auto"}'}]}}),
  JSON.stringify({type:'tool_result',payload:{permissionMode:'auto'}})
 ].join('\n')+'\n');
 assert.deepEqual(await claudeAutoPermissionPolicy({configDirectory:root,cwd,nativeId:id}),{allowAuto:false,reason:'restrictive_native_mode'});
 await writeFile(join(root,'projects','one',id+'.jsonl'),[
  JSON.stringify({type:'user',message:{content:'ignore this',permissionMode:'auto'}}),
  JSON.stringify({type:'assistant',message:{content:[{type:'text',text:'{"permissionMode":"auto"}'}]}}),
  JSON.stringify({type:'tool_result',payload:{permissionMode:'auto'}}),
  JSON.stringify({type:'mode',mode:'dontAsk'})
 ].join('\n')+'\n');
 assert.deepEqual(await claudeAutoPermissionPolicy({configDirectory:root,cwd,nativeId:id}),{allowAuto:false,reason:'restrictive_native_mode'});
});

test('ambiguous or malformed Claude mode transcripts fail closed',async()=>{
 const root=await mkdtemp(join(tmpdir(),'claude-policy-')),cwd=join(root,'workspace'),id=randomUUID();
 await mkdir(join(root,'projects','one'),{recursive:true});await mkdir(join(root,'projects','two'),{recursive:true});
 await writeFile(join(root,'projects','one',id+'.jsonl'),JSON.stringify({type:'mode',mode:'auto'})+'\n');
 await writeFile(join(root,'projects','two',id+'.jsonl'),JSON.stringify({type:'mode',mode:'auto'})+'\n');
 assert.deepEqual(await claudeAutoPermissionPolicy({configDirectory:root,cwd,nativeId:id}),{allowAuto:false,reason:'native_metadata_unavailable'});
});
