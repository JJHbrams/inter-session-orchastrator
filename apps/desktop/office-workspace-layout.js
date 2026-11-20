import {canStand,floorPath,roomContains,segmentClear} from './office-scene-space.js';

const point=(x,y)=>Object.freeze({x,y});
export const DEVELOPMENT_PILOT_LAYOUT=Object.freeze({
  door:point(15,80),
  meetingSeat:point(64,86),
  meetingStand:point(62.22,86),
  developmentSeat:point(57,41.9),
  developmentStand:point(60.75,47.25),
  developmentContact:point(59.45,43.14),
  libraryStand:point(22,50),
  serverStand:point(85.8,52.5),
  helperPoints:Object.freeze([point(52,51),point(63,51),point(65,54)]),
  helperBounds:Object.freeze({left:50,right:68,top:48,bottom:56}),
  standDuration:450,
  interactionDuration:400,
  turnDuration:180,
  helperPause:1500,
  walkSpeed:18
});

export const copyPoint=({x,y})=>({x,y});
export const distance=(a,b)=>Math.hypot((b.x-a.x)*2.6,b.y-a.y);
export const validAnchor=anchor=>Boolean(anchor)&&canStand(anchor);
export function safePath(from,to){
  if(!validAnchor(from)||!validAnchor(to))return [];
  const path=floorPath(from,to);
  const nodes=[from,...path];
  return path.length&&nodes.every((node,index)=>index===0||segmentClear(nodes[index-1],node))?path.map(copyPoint):[];
}

export function validateDevelopmentPilotLayout(layout=DEVELOPMENT_PILOT_LAYOUT){
  const walkingAnchors=[layout.door,layout.meetingSeat,layout.meetingStand,layout.developmentStand,layout.libraryStand,layout.serverStand,...layout.helperPoints];
  return walkingAnchors.every(validAnchor)&&roomContains(layout.developmentSeat)&&layout.helperPoints.every(p=>p.x>=layout.helperBounds.left&&p.x<=layout.helperBounds.right&&p.y>=layout.helperBounds.top&&p.y<=layout.helperBounds.bottom);
}
