import test from 'node:test';
import assert from 'node:assert/strict';
import {JSDOM} from 'jsdom';
import {createPermissionPanel} from '../apps/desktop/participant-permissions.js';

function fixture(t) {
  const dom = new JSDOM('<section></section>');
  t.after(() => dom.window.close());
  const area = dom.window.document.querySelector('section');
  const calls = [], refreshes = [], state = {selected:'room', error:null};
  const panel = createPermissionPanel({
    area, selectedRoom:() => state.selected, refresh:id => refreshes.push(id),
    request:async (path, options) => {
      calls.push([path,JSON.parse(options.body)]);
      if (state.error) throw state.error;
    }
  });
  const permission = {id:'op', sessionId:'session', toolName:'Bash', cwd:'C:/project',
    input:{command:'printf "<img src=x>"'}, expiresAt:new Date(Date.now()+60000).toISOString()};
  const room = {id:'room',members:[{id:'membership',session_id:'session',alias:'하준'}],pendingPermissions:[permission]};
  return {area,panel,room,permission,state,calls,refreshes};
}

for (const [buttonIndex,allow] of [[0,true],[1,false]]) {
  test('operator sees the exact tool and submits one ' + (allow?'allow':'deny'),async t=>{
    const f=fixture(t); f.panel.render(f.room);
    assert.match(f.area.textContent,/하준 · Bash/);
    assert.equal(f.area.querySelector('pre').textContent,JSON.stringify(f.permission.input,null,2));
    assert.equal(f.area.querySelector('img'),null);
    const button=f.area.querySelectorAll('button')[buttonIndex];
    f.panel.render(f.room);
    assert.equal(f.area.querySelectorAll('button')[buttonIndex],button);
    button.click(); button.click(); await new Promise(setImmediate);
    assert.deepEqual(f.calls,[['/api/rooms/room/permissions/op',{allow}]]);
    assert.deepEqual(f.refreshes,['room']);
  });
}

test('expired prompts disappear and old cards cannot act after selection changes', t=>{
  const f=fixture(t); f.panel.render(f.room);
  const old=f.area.querySelector('button'); f.state.selected='other'; old.click();
  assert.equal(f.calls.length,0);
  f.permission.expiresAt=new Date(0).toISOString();
  f.panel.render(f.room); assert.equal(f.area.hidden,true); assert.equal(old.isConnected,false);
});

test('a failed decision shows the server error and restores the buttons',async t=>{
  const f=fixture(t); f.state.error=Error('권한 요청이 만료됐어'); f.panel.render(f.room);
  f.area.querySelector('button').click(); await new Promise(setImmediate);
  assert.match(f.area.textContent,/만료/); assert.equal(f.area.querySelector('button').disabled,false);
});

const room=prompt=>({id:'room',members:[{session_id:'session',alias:'Codex'}],pendingPermissions:[{id:'approval',sessionId:'session',cwd:'C:/work',toolName:'명령',input:{command:'git status'},expiresAt:new Date(Date.now()+60_000).toISOString(),...prompt}]});
test('approval card keeps one-time and deny defaults, exposing repeat only when broker labels it',async()=>{
 const dom=new JSDOM('<div id="area"></div>'),calls=[],panel=createPermissionPanel({area:dom.window.document.querySelector('#area'),selectedRoom:()=> 'room',refresh:async()=>{},request:async(_path,options)=>calls.push(JSON.parse(options.body))});panel.render(room({}));let buttons=[...dom.window.document.querySelectorAll('button')];assert.deepEqual(buttons.map(b=>b.textContent),['한 번 허용','거부']);await buttons[0].click();assert.deepEqual(calls,[{allow:true}]);calls.length=0;panel.render(room({repeatLabel:'같은 명령 반복 허용'}));buttons=[...dom.window.document.querySelectorAll('button')];assert.deepEqual(buttons.map(b=>b.textContent),['한 번 허용','같은 명령 반복 허용','거부']);assert.match(dom.window.document.body.textContent,/동일한 작업/);await buttons[1].click();assert.deepEqual(calls,[{allow:true,scope:'same-command'}]);dom.window.close();
});
test('native Claude rule choice displays its exact provider proposal and destination',async()=>{
 const dom=new JSDOM('<div id="area"></div>'),calls=[],panel=createPermissionPanel({area:dom.window.document.querySelector('#area'),selectedRoom:()=> 'room',refresh:async()=>{},request:async(_path,options)=>calls.push(JSON.parse(options.body))});
 panel.render(room({nativeRuleOption:{toolName:'Bash',ruleContent:'git status --short',destination:'.claude/settings.local.json',label:'Bash(git status --short) · .claude/settings.local.json'}}));
 const buttons=[...dom.window.document.querySelectorAll('button')];assert.deepEqual(buttons.map(button=>button.textContent),['한 번 허용','제안된 Claude 규칙 허용','거부']);assert.match(dom.window.document.body.textContent,/git status --short/);assert.match(dom.window.document.body.textContent,/settings.local/);await buttons[1].click();assert.deepEqual(calls,[{allow:true,scope:'native-rule'}]);dom.window.close();
});
