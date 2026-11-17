import test from 'node:test';
import assert from 'node:assert/strict';
import {pilotSpriteChoice,createOfficeDevelopmentSprite} from '../apps/desktop/office-development-sprites.js';

test('whole-character asset selection honors seats and development direction',()=>{
 assert.deepEqual(pilotSpriteChoice({seat:'meeting',seatMix:1,facing:'back-left',phase:'seated'}),{kind:'composite',asset:'claude-chair-composite',row:0,column:5});
 assert.deepEqual(pilotSpriteChoice({seat:'development',seatMix:1,phase:'working',kind:'session'}),{kind:'transition',clip:'typing',index:0});
 assert.equal(pilotSpriteChoice({phase:'walking',walkDistance:8}).kind,'sprites');
});

test('unknown and local stationary states do not select a walking frame',()=>{
 assert.equal(pilotSpriteChoice({phase:'hold'}).row,0);
 assert.deepEqual(pilotSpriteChoice({phase:'hold',observedState:'unknown',seat:'meeting',seatMix:1,facing:'back-left'}),{kind:'composite',asset:'claude-chair-composite',row:0,column:5});
 assert.equal(pilotSpriteChoice({phase:'localWork',zone:'development'}).row,0);
});

test('transition direction follows the approved seat contract',()=>{
 assert.deepEqual(pilotSpriteChoice({phase:'standing',seat:'meeting',phaseProgress:0}),{kind:'transition',clip:'meetingRise',reverse:false,index:0});
 assert.deepEqual(pilotSpriteChoice({phase:'sitting',seat:'meeting',phaseProgress:.99}),{kind:'transition',clip:'meetingRise',reverse:true,index:5});
 assert.deepEqual(pilotSpriteChoice({phase:'standing',seat:'development',phaseProgress:0}),{kind:'transition',clip:'developmentSit',reverse:true,index:0});
 assert.deepEqual(pilotSpriteChoice({phase:'sitting',seat:'development',phaseProgress:.99}),{kind:'transition',clip:'developmentSit',reverse:false,index:5});
});

// Exercise the actual sprite player without Graphics support: characters must
// remain one whole bitmap, including every transition's chair and limbs.
function spriteRuntime() {
 const views=[];
 class Container { constructor(){this.children=[]} addChild(child){this.children.push(child)} destroy(){this.destroyed=true} }
 class Texture { static EMPTY={empty:true}; constructor(options){Object.assign(this,options);views.push(this)} destroy(){this.destroyed=true} }
 class Sprite { constructor(texture){this.texture=texture;this.anchor={set:(x,y)=>this.origin={x,y}};this.scale={set:(x,y)=>this.sizeScale={x,y}}} }
 class Rectangle { constructor(x,y,width,height){Object.assign(this,{x,y,width,height})} }
 const atlas={source:{shared:true}},atlases=new Proxy({}, {get:()=>atlas});
 return {P:{Container,Texture,Sprite,Rectangle},atlases,views,atlas};
}

test('the actual transition player registers the whole sprite at the source body scale',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'parent',atlases:env.atlases});
 player.update({phase:'sitting',seat:'development',seatMix:.5,phaseProgress:.4,observedState:'running'},120);
 assert.equal(player.root.children.length,1);
 assert.equal(player.root.children[0].sizeScale.y,52/144);
 assert.equal(player.root._bodyBounds.index,2);
 assert.equal(player.root._sourceURL,'/assets/office/claude-pilot-docking-v4.png');
 assert.ok(Number.isFinite(player.root.children[0].origin.x));
 player.update({phase:'standing',seat:'development',phaseProgress:0,observedState:'running'},180);
 assert.equal(player.root._bodyBounds.index,5);
 player.destroy();
 assert.ok(env.views.every(view=>view.destroyed));
 assert.equal(env.atlas.source.shared,true);
});

test('typing reuses four raster views and finishing or unknown retains the actual frame',()=>{
 const env=spriteRuntime(),player=createOfficeDevelopmentSprite(env.P,{id:'parent',atlases:env.atlases});
 const actor={phase:'working',seat:'development',seatMix:1,observedState:'running'};
 for(let n=0;n<120;n++)player.update(actor,n*180);
 assert.equal(env.views.length,4);
 const rendered=player.root.children[0].texture;
 player.update({...actor,phase:'finishing',observedState:'completed'},40_000);
 assert.equal(player.root.children[0].texture,rendered);
 player.update({...actor,phase:'hold',observedState:'unknown'},60_000);
 assert.equal(player.root.children[0].texture,rendered);
 const firstUnknown=createOfficeDevelopmentSprite(env.P,{id:'unknown',atlases:env.atlases});
 firstUnknown.update({phase:'hold',observedState:'unknown',seat:'meeting',seatMix:1,facing:'back-left'},0);
 assert.notEqual(firstUnknown.root.children[0].texture,env.P.Texture.EMPTY);
 assert.equal(firstUnknown.root.children.length,1);
 firstUnknown.destroy();player.destroy();
});
