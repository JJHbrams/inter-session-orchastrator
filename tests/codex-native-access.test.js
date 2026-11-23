import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {nativeAccessFromThread} from '../adapters/codex/native-access.js';
test('native access uses the last matching turn of the verified thread, sanitizing managed rules',()=>{
 const home=mkdtempSync(join(tmpdir(),'sr-access-')),sessions=join(home,'sessions'),cwd='test-workspace',id='thread-id';
 mkdirSync(sessions);const path=join(sessions,'rollout.jsonl');
 const rows=[{type:'session_meta',payload:{id,cwd}},{type:'turn_context',payload:{cwd,approval_policy:'untrusted',approvals_reviewer:'auto_review',sandbox_policy:{type:'read-only',extra:'private'}}}];
 writeFileSync(path,rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
 const row={rollout_path:path,approval_mode:'on-request',sandbox_policy:'{"type":"managed","unexported":true}'};
 assert.deepEqual(nativeAccessFromThread(row,home,id,cwd,x=>x),{approvalPolicy:'untrusted',sandboxMode:'read-only',approvalsReviewer:'auto_review'});
 assert.deepEqual(nativeAccessFromThread(row,home,'different',cwd,x=>x),{approvalPolicy:'on-request',sandboxMode:'managed'});
 assert.equal(nativeAccessFromThread({},home,id,cwd,x=>x),null);
});

test('native access preserves the official user reviewer value',()=>{
 const home=mkdtempSync(join(tmpdir(),'sr-access-')),sessions=join(home,'sessions'),cwd='test-workspace',id='thread-id';
 mkdirSync(sessions);const path=join(sessions,'rollout.jsonl');
 writeFileSync(path,[JSON.stringify({type:'session_meta',payload:{id,cwd}}),JSON.stringify({type:'turn_context',payload:{cwd,approvals_reviewer:'user'}})].join('\n')+'\n');
 assert.deepEqual(nativeAccessFromThread({rollout_path:path},home,id,cwd,x=>x),{approvalPolicy:null,sandboxMode:null,approvalsReviewer:'user'});
});
