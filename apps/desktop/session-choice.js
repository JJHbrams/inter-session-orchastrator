const normalized = path => String(path||'').replaceAll('\\','/').replace(/^\/\/\?\/([a-z]:\/)/i,'$1').replace(/^\/\/\?\/UNC\//i,'//').replace(/\/+$/,'').toLowerCase();
export function matchingRuntimeSessions(sessions,provider,cwd){return sessions.filter(s=>!isNativeChatSession(s)&&s.provider===provider&&normalized(s.cwd)===normalized(cwd)&&s.handle&&s.incarnation);}
export function verifiedRuntimeBinding(exact,selected,confirmed){const binding=exact||(confirmed?selected:null);return !!(binding?.handle&&binding?.incarnation);}
export const isNativeChatSession=session=>session?.capabilities?.transport==='orca-native-chat';
export function usesCodexDirect(session){
 const host=session?.host;
 return session?.provider==='codex'&&!isNativeChatSession(session)&&session?.terminalTransport!==true&&(session?.directCodex===true||!host||host==='codex/local'||host==='local'||host==='orca/local');
}
export function nativeChatInvitation(session){if(!isNativeChatSession(session))return null;const {provider,nativeId,cwd,handle,incarnation}=session;return provider&&nativeId&&cwd&&handle?{provider,nativeId,cwd,handle,incarnation:incarnation||null}:null;}
export function codexDirectInvitation(session){
 const {provider,nativeId,sessionId,cwd,host,profile}=session||{},id=nativeId||sessionId;
 return provider==='codex'&&id&&cwd?{provider:'codex',nativeId:id,cwd,host:host||'codex/local',profile:profile||'default'}:null;
}
export function codexDirectInviteRequest(session,{roomId,writable=false,automaticInput=false}={}){
 const invitation=codexDirectInvitation(session);if(!invitation)return null;
 return roomId?{endpoint:'/api/sessions/codex-direct',body:{...invitation,roomId,readOnly:!writable,automaticInput:automaticInput===true}}:null;
}
export function mergeNativeCatalogSessions(terminalSessions,nativeSessions,query=''){
 const match=(a,b)=>a.provider===b.provider&&a.nativeId===b.nativeId&&normalized(a.cwd)===normalized(b.cwd),needle=String(query).trim().toLowerCase(),native=(nativeSessions||[]).map(item=>{const prior=(terminalSessions||[]).find(existing=>match(existing,item));return {...item,title:item.title||prior?.title||item.nativeId,nativeTitle:item.title||prior?.nativeTitle||item.nativeId,live:true};}).filter(item=>!needle||[item.title,item.nativeId,item.cwd,item.provider].some(value=>String(value||'').toLowerCase().includes(needle)));
 return [...(terminalSessions||[]).filter(item=>!native.some(candidate=>match(item,candidate))),...native];
}
