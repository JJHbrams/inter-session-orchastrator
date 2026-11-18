const keyFor=(width,height,ids)=>`${width}x${height}:${ids.join(',')}`;
const frameTexture=(P,base,frame)=>frame?new P.Texture({source:base.source,frame:new P.Rectangle(...frame)}):base;

// Registry entries are transparent object-only bitmaps, never background plates.
export function createOfficePilotObjectLayers({P,renderer,assets={},load,logical}){
 const cache=new Map();let destroyed=false;
 const usable=id=>{const asset=assets[id];return asset?.src||asset?.url?asset:null};
 const release=entry=>{entry.sprite?.destroy?.();entry.texture?.destroy?.(true)};
 const build=async ids=>{const {w,h}=logical(),key=keyFor(w,h,ids);if(cache.has(key))return cache.get(key);const specs=ids.map(usable);if(specs.some(x=>!x))return null;const bases=await Promise.all(specs.map(spec=>load(spec.src||spec.url)));if(destroyed)return null;const layer=new P.Container();for(let index=0;index<specs.length;index++){const spec=specs[index],placement=spec.placement||{},sprite=new P.Sprite(frameTexture(P,bases[index],spec.frame));sprite.x=(placement.x||0)*w/100;sprite.y=(placement.y||0)*h/100;if(placement.width!=null)sprite.width=placement.width*w/100;if(placement.height!=null)sprite.height=placement.height*h/100;layer.addChild(sprite)}const texture=P.RenderTexture.create({width:w,height:h,resolution:renderer.resolution||1});renderer.render({container:layer,target:texture,clear:true});for(const child of layer.removeChildren())child.destroy?.({texture:true,textureSource:false});layer.destroy?.({children:false});const sprite=new P.Sprite(texture),entry={key,texture,sprite,ids:[...ids]};cache.set(key,entry);return entry};
 const retain=async(display,ids)=>{if(destroyed||display.destroyed)return null;const {w,h}=logical(),key=keyFor(w,h,ids);if(display._objectMaskKey===key)return display._objectMask;display.mask=null;display._objectMask=null;display._objectMaskKey=key;if(!ids.length)return null;const entry=await build(ids);if(destroyed||display.destroyed||display._objectMaskKey!==key||!entry)return null;display._objectMask=entry;display.setMask?.({mask:entry.sprite,inverse:true,channel:'alpha'});return entry};
 return {retain,has(ids){return ids.every(id=>!!usable(id))},clear(){for(const entry of cache.values())release(entry);cache.clear()},destroy(){destroyed=true;this.clear()},get size(){return cache.size}};
}
