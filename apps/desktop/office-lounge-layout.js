// Measured in the 1440 × 554 view of the painted room. Positions mark the feet,
// while approaches are on the floor in front of the furniture.
const point = ([x,y]) => ({x:x*100/1440,y:y*100/554});
const polygon = vertices => vertices.map(point);
const seat = (id, feet, approach, floor=false, facing='front-left') => Object.freeze({
 id,zone:'lounge',seat:true,floor,facing,...point(feet),approach:{...point(approach),zone:'lounge'}
});

export const SOFA_SEATS = [
 seat('sofa-left', [1066,426], [1040,440]),
 seat('sofa-middle', [1111,439], [1130,472]),
 seat('sofa-right', [1156,453], [1160,483])
];
// The floor spots ring the rug. Additional guests may share a floor spot.
const floorPoints = [[978,455],[1202,489],[992,488],[970,413],[1193,476],[948,459]];
const floorSeats = floorPoints.map((p,i)=>seat('rug-'+i,p,p,true,i%2?'front-left':'front-right'));
export const loungeSeatFor = index => SOFA_SEATS[index] || floorSeats[(index-SOFA_SEATS.length)%floorSeats.length];

// Floor collision is measured at each object's feet. It differs from the
// camera silhouette of the tabletop, which can hide the feet of passers-by.
export const LOUNGE_FOOTPRINTS = [
 [[1038,425],[1086,399],[1209,440],[1203,451],[1167,471]],
 [[1010,469],[1049,449],[1116,470],[1116,479],[1085,494]],
 [[1222,454],[1255,439],[1282,451],[1280,471],[1248,480]],
 [[1018,394],[1027,389],[1057,390],[1071,397],[1065,404],[1035,408],[1019,403]]
].map(polygon);

const shape = (id,vertices) => ({id,visual:polygon(vertices)});
const coffee = [
 shape('coffee-top',[[1004,440],[1043,421],[1121,447],[1121,456],[1085,474],[1004,448]]),
 shape('coffee-mug',[[1040,425],[1045,422],[1058,422],[1063,425],[1060,425],[1067,427],[1068,434],[1060,438],[1058,443],[1043,442]]),
 shape('coffee-leg-left',[[1009,448],[1019,451],[1019,472],[1011,472]]),
 shape('coffee-leg-front',[[1080,471],[1090,471],[1090,492],[1081,494]]),
 shape('coffee-leg-right',[[1110,459],[1117,456],[1117,479],[1111,480]])
];
const sofaArm = shape('sofa-near-arm',[[1157,437],[1197,414],[1210,417],[1210,445],[1174,466],[1157,460]]);

export function loungeForegroundAt(p, seatOnSofa) {
 const x=p.x*14.4, y=p.y*5.54;
 const foreground=[];
 if(x>=969 && x<=1151 && y<Math.min(492,471+(x-1014)*.30))foreground.push(...coffee);
 if(seatOnSofa)foreground.push(sofaArm);
 return foreground;
}
