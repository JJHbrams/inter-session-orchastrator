import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {showOrcaPermissionDialog} from '../apps/desktop/orca-permission-dialog.js';

function fixture(){
 const dom=new JSDOM('<body></body>');
 dom.window.HTMLDialogElement.prototype.showModal=function(){this.open=true};
 dom.window.HTMLDialogElement.prototype.close=function(){this.open=false;this.dispatchEvent(new dom.window.Event('close'))};
 return dom;
}

test('saves a selected Orca permission mode with the inspected revision',async()=>{
 const dom=fixture(),saved=[],changes=[];
 const dialog=showOrcaPermissionDialog({document:dom.window.document,policy:{mode:'ask',activeMode:'ask',choices:['auto','ask','own'],settable:true,revision:'rev-7'},save:async body=>saved.push(body),onChange:async()=>changes.push('refresh')});
 const select=dialog.querySelector('[name=orcaPermissionMode]');assert.equal(select.value,'ask');select.value='auto';
 await dialog.querySelector('form').onsubmit(new dom.window.Event('submit',{cancelable:true}));
 assert.deepEqual(saved,[{mode:'auto',revision:'rev-7'}]);assert.deepEqual(changes,['refresh']);assert.equal(dialog.isConnected,false);dom.window.close();
});

test('keeps the dialog open and reports a stale-host save error',async()=>{
 const dom=fixture();
 const dialog=showOrcaPermissionDialog({document:dom.window.document,policy:{mode:'ask',activeMode:'ask',choices:['auto','ask'],settable:true,revision:'old'},save:async()=>{throw Error('원본 Orca 채팅 설정이 다른 곳에서 변경됐어요. 다시 확인해줘.') }});
 await dialog.querySelector('form').onsubmit(new dom.window.Event('submit',{cancelable:true}));
 assert.equal(dialog.isConnected,true);assert.match(dialog.textContent,/다른 곳에서 변경/);assert.equal(dialog.querySelector('[type=submit]').disabled,false);dialog.close();dom.window.close();
});

test('renders readonly state and unreported active mode without a save control',()=>{
 const dom=fixture();
 const dialog=showOrcaPermissionDialog({document:dom.window.document,policy:{mode:'plan',activeMode:null,choices:[],settable:false,revision:'r'},save:async()=>{throw Error('must not save')}});
 assert.match(dialog.textContent,/현재 선택: 계획 전용/);assert.match(dialog.textContent,/현재 적용: 보고되지 않음/);assert.match(dialog.textContent,/변경 가능: 아니오/);assert.equal(dialog.querySelector('[name=orcaPermissionMode]'),null);const close=dialog.querySelector('button[type=button]');assert.equal(close.textContent,'닫기');close.click();assert.equal(dialog.isConnected,false);dom.window.close();
});

test('cancel removes the dialog without saving',()=>{
 const dom=fixture();let saves=0;
 const dialog=showOrcaPermissionDialog({document:dom.window.document,policy:{mode:'full-access',activeMode:'accept-edits',choices:['full-access','accept-edits','read-only','plan'],settable:true,revision:'r'},save:async()=>{saves++}});
 assert.match(dialog.textContent,/전체 접근/);assert.match(dialog.textContent,/편집 승인/);dialog.querySelector('button[type=button]').click();assert.equal(saves,0);assert.equal(dialog.isConnected,false);dom.window.close();
});
