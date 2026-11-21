import test from 'node:test';
import assert from 'node:assert/strict';
import {deliveryPresentation} from '../apps/desktop/delivery-status.js';

test('queued delivery with a preflight reason is visibly blocked without changing its scheduler state',()=>{
 const view=deliveryPresentation({state:'queued',blocked_reason:'draft_exists'});
 assert.deepEqual(view,{state:'blocked',label:'전송 전 대기',reason:'Orca가 입력란의 문구를 감지해 전달을 보류했어요. 현재 연동은 실제 초안과 추천 문구를 구분하지 못해요.',blocked:true,pending:false});
 assert.deepEqual(deliveryPresentation({state:'queued',blocked_reason:null}),{state:'queued',label:'요청 대기',reason:null,blocked:false,pending:true});
});

test('accepted delivery stays visibly pending and does not claim a completed response',()=>{
 const accepted=deliveryPresentation({state:'accepted'}),completed=deliveryPresentation({state:'completed'});
 assert.deepEqual(accepted,{state:'accepted',label:'호스트 접수 · 실행 확인 중',reason:'호스트가 요청을 접수했어요. 모델 실행이나 응답 회수는 아직 확인되지 않았어요.',blocked:false,pending:true});
 assert.deepEqual(completed,{state:'completed',label:'응답 회수 완료',reason:'응답을 회수해 토론장에 기록했어요.',blocked:false,pending:false});
});

test('legacy English composer reason remains a Korean blocked explanation',()=>{
 const view=deliveryPresentation({state:'queued',blocked_reason:'composer is not exactly empty and idle'});
 assert.equal(view.label,'전송 전 대기');
 assert.match(view.reason,/입력창이 비어 있는지 확인할 수 없어/);
});

test('adapter Korean reasons are shown once without a generic prefix',()=>{
 const reason=deliveryPresentation({state:'queued',blocked_reason:'draft_exists'}).reason;
 assert.equal(deliveryPresentation({state:'queued',blocked_reason:reason}).reason,reason);
});

test('Claude direct ownership refusal remains a pre-send wait with its original reason',()=>{
 const view=deliveryPresentation({state:'queued',blocked_reason:'native_owner_unverified'});
 assert.equal(view.label,'전송 전 대기');
 assert.match(view.reason,/실행 소유권/);
 assert.equal(view.reason.includes('전달 조건을 다시 확인'),false);
});

test('a proved native closure displays its reason without suggesting another preflight',()=>{
 const reason='Claude가 최종 답변 없이 요청을 종료했어.';
 const view=deliveryPresentation({state:'failed',outcome:'failed',blocked_reason:reason});
 assert.deepEqual(view,{state:'failed',label:'실패',reason,blocked:false,pending:false});
});
