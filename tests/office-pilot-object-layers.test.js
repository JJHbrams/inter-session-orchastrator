import assert from 'node:assert/strict';
import test from 'node:test';
import {createOfficePilotObjectLayers} from '../apps/desktop/office-pilot-object-layers.js';

function pixi(){
 const api={renders:[],textures:[]};
 class Container{constructor(){this.children=[]}addChild(child){this.children.push(child)}destroy(){this.destroyed=true}}
 class Sprite{constructor(texture){this.texture=texture;this.x=this.y=0}destroy(){this.destroyed=true}}
 class Texture{constructor(options){Object.assign(this,options);api.textures.push(this)}}
 api.P={Container,Sprite,Texture,Rectangle:class {constructor(...values){this.values=values}},RenderTexture:{create:options=>({options,destroy(){this.destroyed=true}})}};
 api.renderer={resolution:1,render:options=>api.renders.push(options)};return api;
}
const assets={whiteboard:{src:'/white.png',frame:[0,0,6,4],placement:{x:20,y:10,width:30,height:20}},sofa:{src:'/sofa.png',frame:[3,2,8,5],placement:{x:50,y:60,width:20,height:20}}};

test('transparent object source mask is cached by viewport and selected object union',async()=>{const f=pixi(),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:async url=>({source:{url}}),logical:()=>({w:200,h:100})}),display={setMask(options){this.options=options}};await layers.retain(display,['whiteboard','sofa']);assert.equal(f.renders.length,1);assert.equal(f.renders[0].container.children.length,2);assert.deepEqual([f.renders[0].container.children[0].x,f.renders[0].container.children[0].y],[40,10]);assert.equal(display.options.inverse,true);assert.equal(layers.size,1);await layers.retain(display,['whiteboard','sofa']);assert.equal(f.renders.length,1);layers.clear();assert.equal(layers.size,0);assert.equal(display.options.mask.texture.destroyed,true)});

test('an unknown selected cutout never falls back to a polygon or fake opaque mask',async()=>{const f=pixi(),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:async()=>({source:{}}),logical:()=>({w:100,h:50})}),display={setMask(){throw Error('must not mask')}};assert.equal(layers.has(['whiteboard','missing']),false);assert.equal(await layers.retain(display,['whiteboard','missing']),null);assert.equal(f.renders.length,0)});

test('destroy releases only generated render textures',async()=>{const f=pixi(),layers=createOfficePilotObjectLayers({P:f.P,renderer:f.renderer,assets,load:async()=>({source:{shared:true}}),logical:()=>({w:100,h:50})}),display={setMask(){}};await layers.retain(display,['whiteboard']);const generated=f.renders[0].target;layers.destroy();assert.equal(generated.destroyed,true)});
