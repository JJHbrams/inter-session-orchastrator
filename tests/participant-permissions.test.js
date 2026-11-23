import test from 'node:test';
import assert from 'node:assert/strict';
import {ParticipantPermissions} from '../services/coordinator/participant-permissions.js';

const owner = {roomId:'room',sessionId:'member',cwd:'project'};
const request = {toolName:'Bash',input:{command:'git status'}};

test('one decision is bound to one live request and one room', async () => {
  const permissions = new ParticipantPermissions(() => owner);
  const first = permissions.request(request);
  const second = permissions.request(request);
  const [a,b] = permissions.forRoom(owner.roomId);
  assert.deepEqual(a.input, request.input);
  assert.deepEqual(permissions.forRoom('other'), []);
  assert.equal(permissions.decide('other', a.id, true), false);
  assert.equal(permissions.decide('room', a.id, 'yes'), false);
  assert.equal(permissions.decide('room', b.id, false), true);
  assert.equal(permissions.decide('room', a.id, true), true);
  assert.deepEqual(await Promise.all([first,second]), [true,{approved:false,reasonCode:'permission_operator_denied',message:'운영자가 이 도구 실행을 거부했어.'}]);
  assert.equal(permissions.decide('room', a.id, true), false);
});

test('approval cannot outlive its delivery, owner or runtime', async () => {
  let current = owner;
  const permissions = new ParticipantPermissions(() => current);
  const controller = new AbortController();
  const aborted = permissions.request({...request,signal:controller.signal});
  controller.abort();
  assert.deepEqual(await aborted,{approved:false,reasonCode:'permission_cancelled',message:'도구 승인 요청이 취소되어 실행하지 않았어.'});
  const stale = permissions.request(request);
  const [pending] = permissions.forRoom('room');
  current = null;
  assert.equal(permissions.decide('room',pending.id,true), false);
  assert.deepEqual(await stale,{approved:false,reasonCode:'permission_owner_changed',message:'승인 대기 중 작업 상태가 바뀌어 실행하지 않았어.'});
  current = owner;
  const shuttingDown = permissions.request(request);
  permissions.close();
  assert.deepEqual(await shuttingDown,{approved:false,reasonCode:'permission_shutdown',message:'Session Rooms 종료로 도구 실행을 거부했어.'});
  assert.deepEqual(permissions.request(request),{approved:false,reasonCode:'permission_shutdown',message:'Session Rooms 종료로 도구 실행을 거부했어.'});
  assert.deepEqual(permissions.forRoom('room'), []);
});

test('ownerless requests never show a card and expired cards report a timeout', async t => {
  const permissions = new ParticipantPermissions(() => null);
  assert.equal(permissions.request({...request,input:null}).reasonCode, 'permission_request_invalid');
  assert.equal(permissions.request(request).reasonCode, 'permission_owner_unavailable');
  assert.deepEqual(permissions.forRoom('room'), []);
  t.mock.timers.enable({apis:['Date','setTimeout'],now:1000});
  const waiting = new ParticipantPermissions(() => owner, {timeoutMs:100});
  const first = waiting.request(request);
  const [prompt] = waiting.forRoom('room');
  t.mock.timers.setTime(1100);
  assert.equal(waiting.decide('room', prompt.id, true), false);
  assert.equal((await first).reasonCode, 'permission_timeout');
  const second = waiting.request(request);
  t.mock.timers.tick(100);
  assert.equal((await second).reasonCode, 'permission_timeout');
});

test('operator may remember one exact command within its verified operation only', async () => {
  let current = {...owner};
  const broker = new ParticipantPermissions(()=>current);
  const call = {...request,operationId:'op',requestId:'r'};
  const wait = broker.request(call);
  const [card] = broker.forRoom('room');
  assert.ok(card.repeatLabel);
  assert.equal(broker.decide('room',card.id,true,'same-command'),true);
  assert.equal(await wait,true);
  assert.equal(broker.request({...call,input:{command:'git status',description:'read status again'}}),true);
  current={...owner,tool_approval:'decline'};
  assert.equal(broker.request(call).reasonCode,'permission_policy_declined');
  current=owner;
  for (const changed of [{...call,input:{command:'git diff'}},{...call,operationId:'next'},{...call,requestId:'next'}]) {
    const waiting=broker.request(changed), [next]=broker.forRoom('room');
    assert.ok(next);
    broker.decide('room',next.id,false);
    assert.equal((await waiting).approved,false);
  }
  broker.close();
});
test('Windows PowerShell gets the same bounded repeated-command fallback without a native rule',async()=>{
 const broker=new ParticipantPermissions(()=>owner),waiting=broker.request({...request,toolName:'PowerShell',input:{command:'Get-ChildItem'},operationId:'op',requestId:'r'}),[card]=broker.forRoom('room');
 assert.match(card.repeatLabel,/명령/);assert.equal(card.nativeRuleOption,undefined);assert.equal(broker.decide('room',card.id,true,'same-command'),true);assert.equal(await waiting,true);broker.close();
});
test('provider-advertised session approval requires an explicit protected decision', async () => {
  let current=owner;
  const broker=new ParticipantPermissions(()=>current);
  const raw={...request,operationId:'op',requestId:'r',provider:'codex',nativeSessionOption:true,toolName:'Codex 명령'};
  const waiting=broker.request(raw), [card]=broker.forRoom('room');
  assert.equal(card.nativeSessionOption,true);
  assert.equal(broker.decide('other',card.id,true,'native-session'),false);
  assert.equal(broker.decide('room',card.id,true,'native-session'),true);
  assert.deepEqual(await waiting,{approved:true,scope:'native-session'});
  const basic=broker.request({...raw,nativeSessionOption:false}), [next]=broker.forRoom('room');
  assert.equal(broker.decide('room',next.id,true,'native-session'),false);
  current={...owner,tool_approval:'decline'};
  assert.equal(broker.decide('room',next.id,true),false);
  assert.equal((await basic).reasonCode,'permission_policy_declined');
  broker.close();
});
test('native auto still leaves provider escalations pending for an operator decision',async()=>{
 const nativeOwner={...owner,effective_tool_approval:'auto',native_auto_capable:true};
 const broker=new ParticipantPermissions(()=>nativeOwner);
 const waiting=broker.request({...request,provider:'codex'});
 const [card]=broker.forRoom('room');
 assert.ok(card);
 assert.equal(broker.decide('room',card.id,true),true);
 assert.equal(await waiting,true);
 broker.close();
});
test('Claude native rule is available only for the exact provider suggestion and is returned unchanged',async()=>{
 const broker=new ParticipantPermissions(()=>owner);
 const update={type:'addRules',behavior:'allow',destination:'localSettings',rules:[{toolName:'Bash',ruleContent:'git status --short'}]};
 const exact={...request,input:{command:'git status --short'}};
 const waiting=broker.request({...exact,provider:'claude',operationId:'op',requestId:'r',permissionSuggestions:[update]});
 const [card]=broker.forRoom('room');
 assert.deepEqual(card.nativeRuleOption,{toolName:'Bash',ruleContent:'git status --short',destination:'.claude/settings.local.json',label:'Bash(git status --short) · .claude/settings.local.json'});
 assert.equal(broker.decide('room',card.id,true,'native-rule'),true);
 assert.deepEqual(await waiting,{approved:true,scope:'native-rule',updatedPermissions:[update]});
 const broad=broker.request({...exact,provider:'claude',operationId:'op2',requestId:'r2',permissionSuggestions:[{...update,rules:[{toolName:'Bash',ruleContent:'git *'}]}]});
 const [plain]=broker.forRoom('room');assert.equal(plain.nativeRuleOption,undefined);broker.decide('room',plain.id,false);await broad;broker.close();
});
test('Claude project-wide, wildcard, and shell-dialect suggestions stay one-time only',async()=>{
 const broker=new ParticipantPermissions(()=>owner),base={...request,provider:'claude',operationId:'op',requestId:'r',input:{command:'git status --short'}};
 for (const [index,{command,update}] of [
  {command:'git status --short',update:{type:'addRules',behavior:'allow',destination:'projectSettings',rules:[{toolName:'Bash',ruleContent:'git status --short'}]}},
  {command:'git *',update:{type:'addRules',behavior:'allow',destination:'session',rules:[{toolName:'Bash',ruleContent:'git *'}]}},
  {command:'git status; whoami',update:{type:'addRules',behavior:'allow',destination:'session',rules:[{toolName:'Bash',ruleContent:'git status; whoami'}]}}
 ].entries()) { const waiting=broker.request({...base,operationId:base.operationId+index,input:{command},permissionSuggestions:[update]}),[card]=broker.forRoom('room');assert.equal(card.nativeRuleOption,undefined);broker.decide('room',card.id,false);await waiting; }
 broker.close();
});
