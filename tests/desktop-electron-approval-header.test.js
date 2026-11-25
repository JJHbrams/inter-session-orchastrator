import assert from 'node:assert/strict';
import test from 'node:test';
import { APPROVAL_HEADER, installApprovalHeader, trustedApprovalRequest } from '../desktop/shells/electron/approval-header.mjs';

const origin='http://127.0.0.1:43125',token='t'.repeat(43);
const mainFrame={url:`${origin}/`};
const contents={id:91,mainFrame,getURL:()=>`${origin}/`};
const window={webContents:contents};
const trusted=details=>trustedApprovalRequest(details,{activeWindow:window,origin,approvalToken:token});
const request=(method,path,more={})=>({method,url:`${origin}${path}`,webContentsId:91,frame:mainFrame,requestHeaders:{Accept:'application/json'},...more});

test('adds the secret only to trusted main-frame approval routes',()=>{
 let listener;installApprovalHeader({webRequest:{onBeforeSendHeaders:fn=>{listener=fn;}}},trusted);
 const invoke=details=>{let result;listener(details,value=>{result=value});return result.requestHeaders;};
 assert.equal(invoke(request('GET','/api/rooms/123e4567-e89b-42d3-a456-426614174000'))[APPROVAL_HEADER],token);
 assert.equal(invoke(request('POST','/api/rooms/123e4567-e89b-42d3-a456-426614174000/permissions/123e4567-e89b-42d3-a456-426614174001'))[APPROVAL_HEADER],token);
 for(const details of [
  request('GET','/api/rooms'), request('GET','/api/rooms/123e4567-e89b-42d3-a456-426614174000?x=1'),
  request('POST','/api/rooms/123e4567-e89b-42d3-a456-426614174000/messages'),
  request('POST','/api/rooms/123e4567-e89b-42d3-a456-426614174000/permissions/123e4567-e89b-42d3-a456-426614174001/extra')
 ]) assert.equal(invoke(details)[APPROVAL_HEADER],undefined);
});

test('never trusts another process, iframe, navigation, or origin',()=>{
 const good=request('GET','/api/rooms/123e4567-e89b-42d3-a456-426614174000');
 assert.equal(trusted({...good,webContentsId:92}),false);
 assert.equal(trusted({...good,frame:{url:`${origin}/iframe`}}),false);
 assert.equal(trusted({...good,frame:mainFrame,url:'https://example.test/api/rooms/123e4567-e89b-42d3-a456-426614174000'}),false);
 mainFrame.url='https://example.test/';assert.equal(trusted(good),false);mainFrame.url=`${origin}/`;
 contents.getURL=()=> 'https://example.test/';assert.equal(trusted(good),false);contents.getURL=()=>`${origin}/`;
});

test('the main window can set room permissions through settings and invitation routes',()=>{
 const room='/api/rooms/123e4567-e89b-42d3-a456-426614174000';
 const orcaPath=room+'/sessions/123e4567-e89b-42d3-a456-426614174001/orca-permission';
 for(const method of ['GET','POST']){
  assert.equal(trusted(request(method,orcaPath)),token);
  assert.equal(trusted(request(method,orcaPath+'?other=1')),false);
  assert.equal(trusted(request(method,orcaPath,{frame:{url:origin+'/report'}})),false);
 }
 for(const path of [room+'/tool-approval', room+'/sessions/123e4567-e89b-42d3-a456-426614174001/tool-approval',
  room+'/join', room+'/sessions/create', '/api/sessions/codex-direct','/api/sessions/claude-direct','/api/sessions/native-chat',
  '/api/consultation-grants','/api/consultation-grants/123e4567-e89b-42d3-a456-426614174000/revoke']){
  assert.equal(trusted(request('POST',path)),token);
  assert.equal(trusted(request('POST',path,{webContentsId:99})),false);
  assert.equal(trusted(request('GET',path)),false);
  assert.equal(trusted(request('POST',path+'/extra')),false);
 }
});
