import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {JSDOM} from 'jsdom';
import {matchingRuntimeSessions,nativeChatInvitation,usesCodexDirect,codexDirectInvitation,codexDirectInviteRequest,mergeNativeCatalogSessions} from '../apps/desktop/session-choice.js';
import {renderSessionDetail,sessionPresentation} from '../apps/desktop/session-inspector.js';

const native={provider:'codex',host:'orca/local',nativeId:'chat-42',cwd:'C:/work',profile:'default',title:'Existing chat',handle:'actor-42',incarnation:'runtime:fence',verified:true,mode:'live_attach',capabilities:{transport:'orca-native-chat',automaticInput:true,followup:true,rawInspect:false}};

async function inviteHarness(candidate){
 const source=await readFile(new URL('../apps/desktop/app.js',import.meta.url),'utf8');
 const start=source.indexOf('async function invite(candidate){'),end=source.indexOf('\nasync function showDiscovery()',start);
 assert.ok(start>=0&&end>start,'invite function source must be available');
 const document=new JSDOM('<body></body>').window.document,calls=[];
 document.defaultView.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
 const current={id:'room-fixed',cwd:'C:/room',archived_at:null};
 const text=(tag,value,cls)=>{const node=document.createElement(tag);node.textContent=value;if(cls)node.className=cls;return node;};
 const dialog=title=>{const d=document.createElement('dialog'),f=document.createElement('form');f.method='dialog';f.append(text('h2',title));d.append(f);document.body.append(d);return {d,f};};
 const inputField=(form,label,name,value='',type='text')=>{const l=text('label',label),input=document.createElement('input');input.name=name;input.type=type;input.value=value;input.required=true;l.append(input);form.append(l);return input;};
 const checkboxRow=label=>{const labelNode=text('label','','checkbox-row'),input=document.createElement('input');input.type='checkbox';labelNode.append(input,document.createTextNode(label));return {label:labelNode,input};};
 const actions=(form,label)=>{const button=text('button',label);button.type='submit';form.append(button);};
 const req=async(path,options={})=>{calls.push({path,body:options.body?JSON.parse(options.body):null});if(path==='/api/sessions/codex-direct')return {session:{id:'session-1'},membership:{id:'membership-1'}};if(path==='/api/discovery')throw Error('unexpected Orca discovery');return {session:{id:'session-1'}};};
 const factory=new Function('document','current','req','text','dialog','inputField','checkboxRow','actions','attachDirectoryPicker','nativeChatInvitation','usesCodexDirect','codexDirectInvitation','codexDirectInviteRequest','verifiedRuntimeBinding','matchingRuntimeSessions','active','error','openRoom',`${source.slice(start,end)};return invite;`);
 const invite=factory(document,current,req,text,dialog,inputField,checkboxRow,actions,()=>{},nativeChatInvitation,usesCodexDirect,codexDirectInvitation,codexDirectInviteRequest,()=>false,matchingRuntimeSessions,()=>true,()=>{},async()=>{});
 await invite(candidate);return {document,calls};
}

test('native chat invitation retains the exact discovered identity and never enters terminal choices',()=>{
 assert.deepEqual(nativeChatInvitation(native),{provider:'codex',nativeId:'chat-42',cwd:'C:/work',handle:'actor-42',incarnation:'runtime:fence'});
 assert.deepEqual(matchingRuntimeSessions([native,{...native,capabilities:{},nativeId:'terminal'}],'codex','C:/work').map(s=>s.nativeId),['terminal']);
});

test('local Codex history can be invited directly without converting it to an Orca runtime choice',()=>{
 const history={provider:'codex',sessionId:'thread-42',cwd:'C:/work',host:'codex/local',profile:'default'};
 assert.deepEqual(codexDirectInvitation(history),{provider:'codex',nativeId:'thread-42',cwd:'C:/work',host:'codex/local',profile:'default'});
 assert.equal(codexDirectInvitation({...history,cwd:''}),null);
 assert.equal(codexDirectInvitation({...history,provider:'claude'}),null);
});

test('manual and historical local Codex selections choose direct routing before identity fields are complete',()=>{
 assert.equal(usesCodexDirect({provider:'codex'}),true);
 assert.equal(usesCodexDirect({provider:'codex',host:'codex/local'}),true);
 assert.equal(usesCodexDirect({provider:'codex',host:'orca/local'}),true);
 assert.equal(usesCodexDirect({provider:'codex',host:'orca/local',terminalTransport:true}),false);
 assert.equal(usesCodexDirect({...native,host:'orca/local'}),false);
 assert.equal(usesCodexDirect({provider:'codex',host:'orca/local',directCodex:true}),true);
 assert.equal(usesCodexDirect({provider:'claude'}),false);
});

test('Codex direct invite keeps read-only until the user explicitly opts into writable participation',()=>{
 const session={provider:'codex',nativeId:'thread-42',cwd:'C:/work',host:'codex/local',profile:'default'};
 assert.equal(codexDirectInviteRequest(session),null);
 assert.deepEqual(codexDirectInviteRequest(session,{roomId:'room-1'}),{endpoint:'/api/sessions/codex-direct',body:{...session,roomId:'room-1',readOnly:true,automaticInput:false}});
 assert.deepEqual(codexDirectInviteRequest(session,{roomId:'room-1',writable:true,automaticInput:true}),{endpoint:'/api/sessions/codex-direct',body:{...session,roomId:'room-1',readOnly:false,automaticInput:true}});
});

test('actual manual Codex dialog submits direct after typing identity and never discovers Orca',async()=>{
 const {document,calls}=await inviteHarness();
 document.querySelector('[name=nativeId]').value='typed-thread';document.querySelector('[name=cwd]').value='C:/typed';
 const checks=[...document.querySelectorAll('input[type=checkbox]')],writable=checks[0],automatic=checks[1];
 writable.checked=true;writable.dispatchEvent(new document.defaultView.Event('change'));
 assert.equal(automatic.checked,true); assert.equal(automatic.disabled,false);
 await document.querySelector('form').onsubmit({preventDefault(){}});
 assert.deepEqual(calls,[{path:'/api/sessions/codex-direct',body:{provider:'codex',nativeId:'typed-thread',cwd:'C:/typed',host:'codex/local',profile:'default',roomId:'room-fixed',readOnly:false,automaticInput:true}}]);
});

test('direct invitation exposes a room default plus the three explicit approval choices',async()=>{
 const {document}=await inviteHarness();
 const policy=document.querySelector('[name=toolApproval]');
 assert.equal(policy.value,'room');
 assert.deepEqual([...policy.options].map(option=>option.value),['room','inherit','auto','decline']);
 assert.match(policy.parentElement.textContent,/자동 모드 사용/);
});

test('legacy local catalog and read-only upgrade dialogs use direct submit without a duplicate room join',async()=>{
 const {document,calls}=await inviteHarness({provider:'codex',host:'orca/local',nativeId:'legacy-thread',cwd:'C:/legacy',profile:'default',title:'Legacy',preselectWritable:true,preselectAutomatic:true});
 const checks=[...document.querySelectorAll('input[type=checkbox]')];assert.equal(checks[0].checked,true);assert.equal(checks[1].checked,true);
 assert.equal(document.querySelector('[name=displayName]').readOnly,true);
 await document.querySelector('form').onsubmit({preventDefault(){}});
 assert.equal(calls.length,1);assert.equal(calls[0].path,'/api/sessions/codex-direct');assert.equal(calls[0].body.roomId,'room-fixed');assert.equal(calls[0].body.readOnly,false);
});

test('native discovery upgrades same-identity catalog metadata without duplicate terminal candidates',()=>{
 const prior={provider:'codex',nativeId:'chat-42',cwd:'C:/work',title:'Saved alias',capabilities:{}},other={provider:'claude',nativeId:'other',cwd:'C:/work',title:'Other'};
 const result=mergeNativeCatalogSessions([prior,other],[native]);
 assert.deepEqual(result.map(item=>item.nativeId),['other','chat-42']);
 assert.equal(result[1].title,'Existing chat');
 assert.equal(result[1].live,true);
 assert.equal(result[1].capabilities.transport,'orca-native-chat');
 assert.deepEqual(mergeNativeCatalogSessions([prior],[native],'existing').map(item=>item.nativeId),['chat-42']);
});

test('native chat inspector describes direct attachment and disables terminal-only controls',()=>{
 const member={id:'m',session_id:'s',alias:'Existing chat',provider:'codex',native_id:native.nativeId,cwd:native.cwd,mode:'live_attach',handle:native.handle,incarnation:native.incarnation,capabilities:native.capabilities,modelSettings:{observed:{model:'gpt',effort:'high'}}};
 const room={id:'r',members:[member],deliveries:[],chair:null,chair_runs:[]},document=new JSDOM('<main></main>').window.document;
 const view=sessionPresentation(room,member),result=renderSessionDetail({document,room,member,view,avatar:()=>document.createElement('span'),actions:{settings(){},output(){},automation(){},reinvite(){},provision(){},leave(){},recheck(){},reconcile(){}}});
 assert.equal(view.settingsAllowed,false);
 assert.match(result.element.textContent,/기존 Orca 채팅 직접 연결/);
 assert.equal(result.element.querySelector('.session-settings-action').disabled,true);
 assert.equal([...result.element.querySelectorAll('button')].some(b=>b.textContent==='원래 출력 보기'),false);
 assert.ok([...result.element.querySelectorAll('button')].some(b=>b.textContent.includes('자동 전달')));
 assert.equal([...result.element.querySelectorAll('button')].some(b=>b.textContent==='참여 정보 발급'),false);
});

test('read-only Codex members expose a direct re-invite action without granting write access',()=>{
 const member={id:'m',session_id:'s',alias:'Saved Codex',provider:'codex',native_id:'thread-42',cwd:'C:/work',mode:'read_only',read_only:true,capabilities:{}};
 const room={id:'r',members:[member],deliveries:[],chair:null,chair_runs:[]},document=new JSDOM('<main></main>').window.document;
 let reinvites=0;
 const result=renderSessionDetail({document,room,member,view:sessionPresentation(room,member),avatar:()=>document.createElement('span'),actions:{settings(){},output(){},automation(){},reinvite(){reinvites++;},provision(){},leave(){},recheck(){},reconcile(){}}});
 const button=[...result.element.querySelectorAll('button')].find(b=>b.textContent==='쓰기 참여로 다시 초대');
 assert.ok(button); assert.equal(button.disabled,false); button.click(); assert.equal(reinvites,1);
});

test('Codex direct members show direct transport, hide Orca-only controls, and retain automation control',()=>{
 const member={id:'m',session_id:'s',alias:'Saved Codex',provider:'codex',native_id:'thread-42',cwd:'C:/work',mode:'resume',handle:'thread-42',incarnation:'history:1',capabilities:{transport:'codex-direct',automaticInput:false,followup:true}};
 const room={id:'r',members:[member],deliveries:[],chair:null,chair_runs:[]},document=new JSDOM('<main></main>').window.document;
 const result=renderSessionDetail({document,room,member,view:sessionPresentation(room,member),avatar:()=>document.createElement('span'),actions:{settings(){},output(){},automation(){},reinvite(){},provision(){},leave(){},recheck(){},reconcile(){}}});
 assert.match(result.element.textContent,/로컬 Codex 대화 직접 연결/);
 assert.equal([...result.element.querySelectorAll('button')].some(b=>b.textContent==='원래 출력 보기'),false);
 assert.equal([...result.element.querySelectorAll('button')].some(b=>b.textContent==='참여 정보 발급'),false);
 assert.ok([...result.element.querySelectorAll('button')].some(b=>b.textContent.includes('자동 전달')));
});

test('direct membership exposes an accessible per-room approval policy',async()=>{
 const member={id:'m',session_id:'s',alias:'Saved Codex',provider:'codex',native_id:'thread-42',cwd:'C:/work',mode:'resume',handle:'thread-42',incarnation:'history:1',tool_approval:'decline',effective_tool_approval:'decline',capabilities:{transport:'codex-direct',automaticInput:false,followup:true,nativeAccess:{approvalPolicy:'on-request',sandboxMode:'workspace-write'}}};const room={id:'r',members:[member],deliveries:[],chair:null,chair_runs:[]},document=new JSDOM('<main></main>').window.document;let changed='';const result=renderSessionDetail({document,room,member,view:sessionPresentation(room,member),avatar:()=>document.createElement('span'),actions:{settings(){},output(){},automation(){},toolApproval:value=>{changed=value},reinvite(){},provision(){},leave(){},recheck(){},reconcile(){}}});const select=result.element.querySelector('select[aria-label="도구 승인 정책"]');assert.equal(select.value,'decline');assert.match(result.element.textContent,/추가 승인 요청만 거부/);assert.match(result.element.textContent,/Provider 기록 · 승인: on-request/);select.value='inherit';await select.onchange();assert.equal(changed,'inherit');
});

test('external-host membership states that its host mode cannot be changed here',()=>{
 const member={id:'m',session_id:'s',alias:'Drey-owned Claude',provider:'claude',native_id:'thread-42',cwd:'C:/work',mode:'live_attach',ownership:'borrowed',capabilities:{transport:'orca-terminal'}};
 const room={id:'r',tool_approval:'auto',members:[member],deliveries:[],chair:null,chair_runs:[]},document=new JSDOM('<main></main>').window.document;
 const result=renderSessionDetail({document,room,member,view:sessionPresentation(room,member),avatar:()=>document.createElement('span'),actions:{settings(){},output(){},automation(){},reinvite(){},provision(){},leave(){},recheck(){},reconcile(){}}});
 assert.match(result.element.textContent,/Drey 등 외부 세션은 원래 host에서 권한을 관리/);
 assert.equal(result.element.querySelector('select[aria-label="도구 승인 정책"]'),null);
});

test('verified writable Orca-native sessions expose inspection even without a legacy capability marker',()=>{
 const member={id:'m',session_id:'s',alias:'Orca Claude',provider:'claude',native_id:'thread-42',cwd:'C:/work',mode:'live_attach',handle:'actor-42',incarnation:'runtime:1',ownership:'borrowed',tool_approval:'room',effective_tool_approval:'auto',capabilities:{transport:'orca-native-chat',nativeChat:{}}};
 const room={id:'r',tool_approval:'auto',members:[member],deliveries:[],chair:null,chair_runs:[]},document=new JSDOM('<main></main>').window.document;let opened=0;
 const result=renderSessionDetail({document,room,member,view:sessionPresentation(room,member),avatar:()=>document.createElement('span'),actions:{settings(){},output(){},automation(){},orcaPermission(){opened++;},reinvite(){},provision(){},leave(){},recheck(){},reconcile(){}}});
 const button=[...result.element.querySelectorAll('button')].find(item=>item.textContent==='원본 Orca 채팅 권한 설정');assert.ok(button);assert.match(result.element.textContent,/Orca 원본 채팅 권한은 아래에서 따로 설정/);button.click();assert.equal(opened,1);
});

test('server reserves native registration for verification endpoint and routes native deliveries',async()=>{
 const source=await readFile(new URL('../services/coordinator/server.js',import.meta.url),'utf8');
 assert.match(source,/\/api\/sessions\/native-chat/);
 assert.match(source,/nativeChatAdapter\.verify\(\{provider:b\.provider,nativeId:b\.nativeId,cwd:b\.cwd,handle:b\.handle\|\|null,incarnation:b\.incarnation\|\|null\}\)/);
 assert.match(source,/native chat invitations must use \/api\/sessions\/native-chat/);
 assert.match(source,/claudeDirectBinding\(binding\)\?direct:nativeChatBinding\(binding\)\?native:terminal/);
 assert.match(source,/automaticInput:b\.automaticInput===true/);
 const app=await readFile(new URL('../apps/desktop/app.js',import.meta.url),'utf8');
 assert.match(app,/\{\.\.\.nativeChat,automaticInput:autoRow\.input\.checked\}/);
 assert.match(app,/codexDirectInviteRequest/);
 assert.match(app,/usesCodexDirect\(\{provider:provider\.value,host:candidate\?\.host,directCodex:candidate\?\.directCodex,terminalTransport:candidate\?\.terminalTransport\}\)/);
 assert.match(app,/writableRow=checkboxRow\(' 이 세션을 쓰기 참여자로 초대',false\)/);
 assert.match(app,/readOnly:!writable/);
});
