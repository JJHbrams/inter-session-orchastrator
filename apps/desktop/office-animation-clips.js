// Pure pose contracts for the development animation pilot.  Values are local rig
// coordinates; the controller owns world movement and never swaps an actor image.
export const CLIP_DURATION={sit:420,stand:420,align:220,walk:520,type:1400,read:1200,hold:180};
export function poseForActor(actor,time=0){
 const phase=actor.phase||'seated',seatMix=Math.max(0,Math.min(1,actor.seatMix??(actor.seat?1:0))),walking=['walking','localMoving','exiting','entering'].includes(phase),work=actor.observedState==='running'&&['working','localWork'].includes(phase),gait=walking?Math.sin((actor.walkDistance||0)*.58):0,type=work?Math.sin(time/1000*7+(actor.id||'').length):0,bodyY=-18-17*seatMix;
 // The root is the floor contact; seated feet hang above the floor.
 return {seatMix,bodyY,walking,work,gait,type};
}

export const clipBoundary=Object.freeze({sit:['seated','standing'],stand:['standing','seated'],walk:['standing','walking'],align:['walking','working'],type:['working','working']});
