// Origin is the bottom centre of the curved band. The same artwork is used
// in the live scene and the animation previews.
const WIDTH = 100, HEIGHT = 55;

// Coordinates in the cropped, front-right chair sprite, in atlas pixels.
// Register the band to the filled top lobe/loop in idle, blink and talk frames.
const mounts = {
 claude: {width:64, centres:[[84,20],[85,20],[82,20]]},
 codex:  {width:65, centres:[[91,18],[92,18],[93,18]]}
};

export function createChairCrown(P) {
 const crown = new P.Graphics();
 crown.poly([-50,-39,-48,-43,-43,-43,-24,-29,-5,-53,-1,-55,3,-53,20,-30,43,-45,48,-45,50,-41,39,-8,35,-4,17,-1,0,0,-22,-2,-38,-6]).fill({color:0x4b301d});
 crown.poly([-44,-37,-24,-24,-1,-49,19,-25,44,-39,35,-11,18,-7,-1,-5,-34,-10]).fill({color:0xf1ae37});
 crown.poly([-43,-37,-24,-24,-1,-49,-4,-32,-15,-19,-34,-20]).fill({color:0xffdb70});
 crown.poly([19,-25,44,-39,35,-11,21,-9,27,-24]).fill({color:0xce822b});
 crown.poly([-39,-19,-19,-16,3,-15,23,-17,39,-21,35,-8,16,-4,-2,-3,-20,-5,-35,-8]).fill({color:0xffcf55});
 crown.poly([-36,-17,-17,-14,4,-13,23,-15,36,-18,35,-15,18,-11,-2,-10,-21,-12,-35,-14]).fill({color:0xffe99b});
 crown.poly([-7,-12,-1,-17,6,-12,0,-6]).fill({color:0x843a25});
 crown.poly([-4,-12,-1,-15,3,-12,0,-9]).fill({color:0xf77853});
 return crown;
}

export function fitChairCrown(crown, body, provider, row) {
 const mount=mounts[provider], [x,y]=mount.centres[row];
 const frame=body.texture.frame;
 crown.x=body.x+(x-frame.width*body.anchor.x)*body.scale.x;
 crown.y=body.y+(y-frame.height*body.anchor.y)*body.scale.y;
 crown.scale.set(mount.width*body.scale.x/WIDTH,mount.width*body.scale.y/WIDTH);
}

export function crownBounds(crown) {
 const width=WIDTH*crown.scale.x, height=HEIGHT*crown.scale.y;
 return {left:crown.x-width/2,top:crown.y-height,width,height};
}
