import assert from 'node:assert/strict';
import test from 'node:test';
import {createOfficePilotObjectLayers} from '../apps/desktop/office-pilot-object-layers.js';
import {OFFICE_PILOT_OBJECT_ASSETS} from '../apps/desktop/office-pilot-object-assets.js';

function pixi(){
 const api={renders:[],textures:[]};
 class Container{constructor(){this.children=[]}addChild(child){this.children.push(child)}removeChildren(){const children=this.children;this.children=[];return children}destroy(){this.destroyed=true}}
 class Sprite{constructor(texture){this.texture=texture;this.x=this.y=0}destroy(){this.destroyed=true}}
 class Texture{constructor(options){Object.assign(this,options);api.textures.push(this)}}
 api.P={Container,Sprite,Texture,Rectangle:class {constructor(...values){this.values=values}},RenderTexture:{create:options=>({options,destroy(){this.destroyed=true}})}};
 api.renderer={resolution:1,render:options=>api.renders.push({...options,childCount:options.container.children.length})};return api;
}
const assets={whiteboard:{src:'/white.png',frame:[0,0,6,4],placement:{x:20,y:10,width:30,height:20}},sofa:{src:'/sofa.png',frame:[3,2,8,5],placement:{x:50,y:60,width:20,height:20}}};

test('the real registry supplies all policy-selected foreground objects as alpha-atlas frames',()=>{const ids=['whiteboard','meeting-table','library-desk','development-desk','server-desk','sofa','partition-wall'];assert.deepEqual(Object.keys(OFFICE_PILOT_OBJECT_ASSETS),ids);for(const id of ids){const asset=OFFICE_PILOT_OBJECT_ASSETS[id];assert.equal(asset.src,'/assets/office/office-objects-v2.png');assert.equal(asset.frame.length,4);assert.ok(asset.frame.every(Number.isFinite));assert.ok(asset.placement.width>0&&asset.placement.height>0)}});

test('transparent object source mask is cached by viewport and selected object union',async()=>{const f=pixi(),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:async url=>({source:{url}}),logical:()=>({w:200,h:100})}),display={setMask(options){this.options=options}};await layers.retain(display,['whiteboard','sofa']);assert.equal(f.renders.length,1);assert.equal(f.renders[0].childCount,2);assert.equal(display.options.inverse,true);assert.equal(display.options.channel,'alpha');assert.equal(layers.size,1);await layers.retain(display,['whiteboard','sofa']);assert.equal(f.renders.length,1);layers.clear();assert.equal(layers.size,0);assert.equal(display.options.mask.texture.destroyed,true)});

test('an unknown selected cutout never falls back to a polygon or fake opaque mask',async()=>{const f=pixi(),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:async()=>({source:{}}),logical:()=>({w:100,h:50})}),display={setMask(){throw Error('must not mask')}};assert.equal(layers.has(['whiteboard','missing']),false);assert.equal(await layers.retain(display,['whiteboard','missing']),null);assert.equal(f.renders.length,0)});

test('destroy releases only generated render textures',async()=>{const f=pixi(),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:async()=>({source:{shared:true}}),logical:()=>({w:100,h:50})}),display={setMask(){}};await layers.retain(display,['whiteboard']);const generated=f.renders[0].target;layers.destroy();assert.equal(generated.destroyed,true)});

test('an actor destroyed during an atlas load never receives a late mask',async()=>{
 const f=pixi();let resolveLoad;
 const layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:()=>new Promise(resolve=>{resolveLoad=resolve}),logical:()=>({w:100,h:50})});
 let attached=0;const display={setMask(){attached++}};
 const pending=layers.retain(display,['whiteboard']);display.destroyed=true;resolveLoad({source:{}});
 assert.equal(await pending,null);assert.equal(attached,0);layers.destroy();
});

test('concurrent actors share one pending object union without duplicate render textures',async()=>{
 const f=pixi();let done,loads=0;const base=new Promise(resolve=>done=resolve),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:()=>{loads++;return base},logical:()=>({w:200,h:100})});
 const a={setMask(o){this.options=o}},b={setMask(o){this.options=o}},pa=layers.retain(a,['whiteboard']),pb=layers.retain(b,['whiteboard']);done({source:{}});await Promise.all([pa,pb]);assert.equal(loads,1);assert.equal(f.renders.length,1);assert.equal(a.options.mask.texture,b.options.mask.texture);layers.destroy();
});
test('resize invalidates a pending mask build before it can allocate or attach an old-size matte',async()=>{
 const f=pixi();let done;const base=new Promise(resolve=>done=resolve);let width=200;const layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:()=>base,logical:()=>({w:width,h:100})}),display={setMask(o){this.options=o}};
 const pending=layers.retain(display,['whiteboard']);width=320;layers.clear();done({source:{}});assert.equal(await pending,null);assert.equal(f.renders.length,0);await layers.retain(display,['whiteboard']);assert.equal(f.renders.length,1);assert.equal(display.options.mask.texture.options.width,320);layers.destroy();
});
