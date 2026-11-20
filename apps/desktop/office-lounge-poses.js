import {OFFICE_ACTION_ASSETS} from './office-action-frames.js';

export const LOUNGE_REFERENCE_WIDTH = 1440;

const centeredAnchor = Object.freeze({x:.5,y:1});

export const LOUNGE_FLOOR_ASSETS = Object.freeze({
 claude:Object.freeze({asset:'claude-floor-rest',url:'/assets/office/claude-floor-rest-v1.png',size:Object.freeze([1223,1286]),frame:Object.freeze([216,152,759,909]),scale:.08}),
 codex:Object.freeze({asset:'codex-floor-rest',url:'/assets/office/codex-floor-rest-v1.png',size:Object.freeze([1312,1199]),frame:Object.freeze([359,214,592,777]),scale:.1})
});

// The sofa atlas looks down-right before mirroring. The floor art is drawn
// down-left, with the hips on the floor and knees bent toward the viewer.
export function loungeSpritePose(seat,provider){
 const key=provider==='claude'?'claude':'codex';
 const left=seat.facing==='front-left';
 const common={index:0,anchor:centeredAnchor,referenceWidth:LOUNGE_REFERENCE_WIDTH};
 if(seat.floor){
  const art=LOUNGE_FLOOR_ASSETS[key];
  const [x,y,width,height]=art.frame;
  return {...common,asset:art.asset,url:art.url,frame:{x,y,width,height},scale:art.scale,mirror:!left};
 }
 const asset=key+'-seated';
 return {...common,asset,url:OFFICE_ACTION_ASSETS[asset].url,scale:.26,mirror:left};
}
