export const PILOT_FACINGS=['right','front-right','front','front-left','left','back-left','back','back-right'];

export const facingForMovement=(from,to,fallback='front')=>{
 const dx=to.x-from.x,dy=to.y-from.y;
 if(dx===0&&dy===0)return fallback;
 return PILOT_FACINGS[((Math.round(Math.atan2(dy,dx*2.6)/(Math.PI/4))%8)+8)%8];
};

export const pilotTravelDirection=facing=>{
 const rear=['back','back-left','back-right'].includes(facing);
 const mirror=['left','front-left','back-left'].includes(facing);
 const x=['right','front-right','back-right'].includes(facing)?1:mirror?-1:0;
 const y=['front','front-right','front-left'].includes(facing)?1:rear?-1:0;
 return {rear,mirror,x,y};
};
