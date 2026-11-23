import { DatabaseSync } from 'node:sqlite';
import {createHash} from 'node:crypto';
import { id, hashPayload, identityKey, MODES, REACTION_EMOJIS, REACTION_MEANINGS, requireText, exactIdentity, parseAliases, mentionSpans, resolveMentionTargets, normalizeChairSettings } from '../../packages/contracts/index.js';
import { decodeBase64, safeFilename, imageMimeFor, attachmentDigest, textSnippet, MAX_ATTACHMENTS_PER_MESSAGE, MAX_STAGED_ATTACHMENTS_PER_ROOM } from '../../packages/contracts/attachments.js';
import { participantEvidence, evidenceFilename } from '../../packages/contracts/participant-evidence.js';
import {codexCwdKey} from '../../adapters/codex/thread-identity.js';

const now = () => new Date().toISOString();
const ALIAS_POOL = ['지수','민수','유리아','알렉스','서준','하린','도윤','소피','태오','나린','준호','마야','이든','수아','루카','다은','노아','예린','카이','지민','리아','현우','아린','하준','엘라'];
const AVATARS = ['#ef6c79','#e89549','#c7a447','#67ad70','#39aeb0','#5b91e5','#9b72df','#d16aa8'];
const personaFor = (ordinal, used) => {
  const available = ALIAS_POOL.filter(name=>!used.has(name));
  const choices = available.length ? available : ALIAS_POOL;
  const base = choices[Math.floor(Math.random() * choices.length)];
  let alias = base, suffix = 2;
  while (used.has(alias)) alias = `${base}${suffix++}`;
  return { alias, avatar: AVATARS[Math.floor(Math.random() * AVATARS.length)] };
};
export class Store {
  constructor(path = ':memory:') { this.db = new DatabaseSync(path); this.db.exec('PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;'); this.migrate(); this.publishLegacyDecisions(); this.recover(); }
  migrate() { this.db.exec(`
    CREATE TABLE IF NOT EXISTS rooms(id TEXT PRIMARY KEY,name TEXT NOT NULL,archived_at TEXT,created_at TEXT NOT NULL,channel_id TEXT,paused_at TEXT,request_budget INTEGER NOT NULL DEFAULT 20,round_budget INTEGER NOT NULL DEFAULT 3,tool_approval TEXT NOT NULL DEFAULT 'inherit');
    CREATE TABLE IF NOT EXISTS channels(id TEXT PRIMARY KEY,name TEXT NOT NULL,archived_at TEXT,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,identity_key TEXT UNIQUE NOT NULL,provider TEXT NOT NULL,host TEXT NOT NULL,native_id TEXT NOT NULL,cwd TEXT NOT NULL,profile TEXT NOT NULL,display_name TEXT,alias TEXT,avatar TEXT,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bindings(id TEXT PRIMARY KEY,session_id TEXT NOT NULL REFERENCES sessions(id),mode TEXT NOT NULL,ownership TEXT NOT NULL,handle TEXT,incarnation TEXT,capabilities TEXT NOT NULL,policy_revision TEXT,verified_at TEXT,blocked_reason TEXT,active INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS memberships(id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),session_id TEXT NOT NULL REFERENCES sessions(id),role TEXT NOT NULL DEFAULT 'member',read_only INTEGER NOT NULL DEFAULT 1,automatic_input INTEGER,tool_approval TEXT NOT NULL DEFAULT 'room',joined_at TEXT NOT NULL,left_at TEXT,UNIQUE(room_id,session_id));
    CREATE TABLE IF NOT EXISTS messages(id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),sender_session_id TEXT,provenance TEXT NOT NULL,body TEXT NOT NULL,kind TEXT NOT NULL,reply_to TEXT,request_key TEXT,payload_hash TEXT,created_at TEXT NOT NULL,UNIQUE(room_id,sender_session_id,request_key));
    CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,message_id TEXT NOT NULL REFERENCES messages(id),membership_id TEXT NOT NULL REFERENCES memberships(id),request_id TEXT NOT NULL,state TEXT NOT NULL,kind TEXT NOT NULL,binding_id TEXT,policy_revision TEXT,expected_turn_id TEXT,outcome TEXT,blocked_reason TEXT,created_at TEXT NOT NULL,live_peer_eligible INTEGER NOT NULL DEFAULT 0,preflight_code TEXT,preflight_checked_at TEXT,tool_approval TEXT,UNIQUE(message_id,membership_id));
    CREATE TABLE IF NOT EXISTS attempts(id TEXT PRIMARY KEY,delivery_id TEXT NOT NULL REFERENCES deliveries(id),fence INTEGER NOT NULL,request_id TEXT NOT NULL,state TEXT NOT NULL,created_at TEXT NOT NULL,submitted_at TEXT,UNIQUE(delivery_id,fence));
    CREATE TABLE IF NOT EXISTS evidence(id TEXT PRIMARY KEY,attempt_id TEXT NOT NULL REFERENCES attempts(id),kind TEXT NOT NULL,source TEXT NOT NULL,reference TEXT,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS writers(session_id TEXT PRIMARY KEY,fence INTEGER NOT NULL DEFAULT 0,unresolved_delivery_id TEXT,lease_until TEXT);
    CREATE TABLE IF NOT EXISTS session_controls(session_id TEXT PRIMARY KEY REFERENCES sessions(id),operation_id TEXT NOT NULL,incarnation TEXT NOT NULL,status TEXT NOT NULL,error TEXT,updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS session_model_settings(session_id TEXT PRIMARY KEY REFERENCES sessions(id),incarnation TEXT NOT NULL,observed_json TEXT NOT NULL,observed_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS decisions(id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),body TEXT NOT NULL,status TEXT NOT NULL,owner TEXT,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS sources(decision_id TEXT NOT NULL REFERENCES decisions(id),message_id TEXT NOT NULL REFERENCES messages(id),PRIMARY KEY(decision_id,message_id));
    CREATE TABLE IF NOT EXISTS registrations(id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),session_id TEXT NOT NULL REFERENCES sessions(id),token_hash TEXT UNIQUE NOT NULL,created_at TEXT NOT NULL,revoked_at TEXT);
    CREATE TABLE IF NOT EXISTS events(id TEXT PRIMARY KEY,room_id TEXT,event TEXT NOT NULL,payload TEXT NOT NULL,created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS reactions(message_id TEXT NOT NULL REFERENCES messages(id),actor TEXT NOT NULL,emoji TEXT NOT NULL,created_at TEXT NOT NULL,PRIMARY KEY(message_id,actor,emoji));
    CREATE TABLE IF NOT EXISTS chairs(room_id TEXT PRIMARY KEY REFERENCES rooms(id),session_id TEXT UNIQUE REFERENCES sessions(id),native_id TEXT NOT NULL,status TEXT NOT NULL,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,provider TEXT NOT NULL DEFAULT 'claude',model TEXT,effort TEXT,settings_revision INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE IF NOT EXISTS chair_runs(id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),delivery_id TEXT REFERENCES deliveries(id),request_key TEXT,kind TEXT NOT NULL,status TEXT NOT NULL,error TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,provider TEXT,model TEXT,effort TEXT,settings_revision INTEGER,UNIQUE(room_id,request_key));
    CREATE TABLE IF NOT EXISTS attachments(id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),uploaded_by TEXT,filename TEXT NOT NULL,mime TEXT NOT NULL,size INTEGER NOT NULL,sha256 TEXT NOT NULL,data BLOB NOT NULL,request_key TEXT,created_at TEXT NOT NULL,UNIQUE(room_id,uploaded_by,request_key));
    CREATE TABLE IF NOT EXISTS message_attachments(message_id TEXT NOT NULL REFERENCES messages(id),attachment_id TEXT NOT NULL REFERENCES attachments(id),ordinal INTEGER NOT NULL,PRIMARY KEY(message_id,attachment_id),UNIQUE(message_id,ordinal));
  `); for(const sql of ["ALTER TABLE rooms ADD COLUMN cwd TEXT","ALTER TABLE rooms ADD COLUMN channel_id TEXT","ALTER TABLE rooms ADD COLUMN paused_at TEXT","ALTER TABLE rooms ADD COLUMN request_budget INTEGER NOT NULL DEFAULT 20","ALTER TABLE rooms ADD COLUMN round_budget INTEGER NOT NULL DEFAULT 3","ALTER TABLE rooms ADD COLUMN tool_approval TEXT NOT NULL DEFAULT 'inherit'","ALTER TABLE channels ADD COLUMN archived_at TEXT","ALTER TABLE messages ADD COLUMN reply_request_id TEXT","ALTER TABLE deliveries ADD COLUMN live_peer_eligible INTEGER NOT NULL DEFAULT 0","ALTER TABLE deliveries ADD COLUMN preflight_code TEXT","ALTER TABLE deliveries ADD COLUMN preflight_checked_at TEXT","ALTER TABLE deliveries ADD COLUMN tool_approval TEXT","ALTER TABLE messages ADD COLUMN sender_role TEXT","ALTER TABLE messages ADD COLUMN decision_id TEXT","ALTER TABLE chair_runs ADD COLUMN output_json TEXT","ALTER TABLE sessions ADD COLUMN alias TEXT","ALTER TABLE sessions ADD COLUMN avatar TEXT","ALTER TABLE memberships ADD COLUMN automatic_input INTEGER","ALTER TABLE memberships ADD COLUMN tool_approval TEXT NOT NULL DEFAULT 'room'","ALTER TABLE chairs ADD COLUMN provider TEXT NOT NULL DEFAULT 'claude'","ALTER TABLE chairs ADD COLUMN model TEXT","ALTER TABLE chairs ADD COLUMN effort TEXT","ALTER TABLE chairs ADD COLUMN settings_revision INTEGER NOT NULL DEFAULT 1","ALTER TABLE chair_runs ADD COLUMN provider TEXT","ALTER TABLE chair_runs ADD COLUMN model TEXT","ALTER TABLE chair_runs ADD COLUMN effort TEXT","ALTER TABLE chair_runs ADD COLUMN settings_revision INTEGER"])try{this.db.exec(sql)}catch{} this.db.exec("UPDATE rooms SET tool_approval=COALESCE(tool_approval,'inherit')"); this.db.exec('CREATE TABLE IF NOT EXISTS room_policy_migrations(key TEXT PRIMARY KEY)'); this.tx(()=>{const key='membership-tool-approval-room-default-v1';if(!this.db.prepare('SELECT 1 FROM room_policy_migrations WHERE key=?').get(key)){this.db.prepare("UPDATE memberships SET tool_approval='room' WHERE tool_approval IS NULL OR tool_approval='inherit'").run();this.db.prepare('INSERT INTO room_policy_migrations(key) VALUES(?)').run(key);}}); this.db.exec("UPDATE chairs SET provider=COALESCE(provider,'claude'),settings_revision=COALESCE(settings_revision,1)"); this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS sessions_alias_unique ON sessions(alias) WHERE alias IS NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS messages_reply_request_unique ON messages(reply_request_id) WHERE reply_request_id IS NOT NULL; CREATE UNIQUE INDEX IF NOT EXISTS evidence_unique ON evidence(attempt_id,kind,source,reference);'); this.assignPersonas(); this.db.exec('CREATE UNIQUE INDEX IF NOT EXISTS messages_decision_unique ON messages(decision_id) WHERE decision_id IS NOT NULL;'); }
  assignPersonas(){const rows=this.db.prepare('SELECT id,alias,avatar FROM sessions ORDER BY created_at,id').all();const used=new Set(rows.map(x=>x.alias).filter(Boolean));let ordinal=0;for(const row of rows){if(!row.alias||!row.avatar){const p=personaFor(ordinal,used);used.add(p.alias);this.db.prepare('UPDATE sessions SET alias=COALESCE(alias,?),avatar=COALESCE(avatar,?) WHERE id=?').run(p.alias,p.avatar,row.id);}ordinal++;}}
  tx(fn) { if(this._tx)return fn(); this._tx=true;this.db.exec('BEGIN IMMEDIATE'); try { const out = fn(); this.db.exec('COMMIT'); return out; } catch (e) { this.db.exec('ROLLBACK'); throw e; } finally {this._tx=false;} }
  event(roomId, event, payload) { this.db.prepare('INSERT INTO events VALUES(?,?,?,?,?)').run(id(), roomId, event, JSON.stringify(payload), now()); }
  recover() {
    this.tx(()=>{
      this.db.prepare("UPDATE session_controls SET status='unknown',error='설정 확인 중 서버가 재시작됐어. 원래 세션 연결 확인이 필요해.' WHERE status='active'").run();
      this.db.prepare("UPDATE chairs SET status='unknown',error='초기화 중 서버가 종료됐어. 같은 ID의 실행 이력 확인이 필요해.' WHERE status='initializing'").run();
      this.db.prepare("UPDATE chair_runs SET status='unknown',error='restart requires reconciliation' WHERE status IN ('submitting','running')").run();
      this.db.prepare("UPDATE deliveries SET state='unknown',blocked_reason='restart requires reconciliation' WHERE state IN ('submitting','accepted','running')").run();
      this.db.prepare("UPDATE deliveries SET state='queued' WHERE state='claimed' AND NOT EXISTS (SELECT 1 FROM attempts a WHERE a.delivery_id=deliveries.id)").run();
      this.db.prepare("UPDATE writers SET unresolved_delivery_id=NULL WHERE unresolved_delivery_id IN (SELECT id FROM deliveries WHERE state='queued')").run();
    });
  }
  createChannel(name){requireText(name,'name',80);const c={id:id(),name:name.trim(),archived_at:null,created_at:now()};this.db.prepare('INSERT INTO channels(id,name,archived_at,created_at) VALUES(?,?,?,?)').run(c.id,c.name,c.archived_at,c.created_at);return c;}
  renameChannel(channelId,name){requireText(name,'name',80);return this.tx(()=>{const r=this.db.prepare('UPDATE channels SET name=? WHERE id=?').run(name.trim(),channelId);if(!r.changes)throw Error('channel not found');const channel=this.db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);this.event(null,'channel.renamed',{channelId,name:channel.name});return channel;});}
  channels(){return this.db.prepare('SELECT * FROM channels ORDER BY created_at').all();}
  archiveChannel(channelId){return this.tx(()=>{const channel=this.db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);if(!channel)throw Error('channel not found');const activeChildCount=this.db.prepare('SELECT count(*) n FROM rooms WHERE channel_id=? AND archived_at IS NULL').get(channelId).n;if(activeChildCount){const e=Error(`channel has ${activeChildCount} active child room${activeChildCount===1?'':'s'}`);e.code='ACTIVE_CHILD_ROOMS';e.activeChildCount=activeChildCount;throw e;}if(!channel.archived_at)this.db.prepare('UPDATE channels SET archived_at=? WHERE id=?').run(now(),channelId);const archived=this.db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);this.event(null,'channel.archived',{channelId});return archived;});}
  restoreChannel(channelId){return this.tx(()=>{const channel=this.db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);if(!channel)throw Error('channel not found');if(channel.archived_at)this.db.prepare('UPDATE channels SET archived_at=NULL WHERE id=?').run(channelId);const restored=this.db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);this.event(null,'channel.restored',{channelId});return restored;});}
  createRoom(name,channelId=null,cwd=null) { requireText(name, 'name', 120); return this.tx(() => { if(channelId){const channel=this.db.prepare('SELECT * FROM channels WHERE id=?').get(channelId);if(!channel)throw Error('channel not found');if(channel.archived_at)throw Error('channel is archived');}const room = { id:id(), name:name.trim(), created_at:now(),channel_id:channelId,cwd,tool_approval:'inherit' }; this.db.prepare('INSERT INTO rooms(id,name,archived_at,created_at,channel_id,cwd,tool_approval) VALUES(?,?,NULL,?,?,?,?)').run(room.id,room.name,room.created_at,channelId,cwd,room.tool_approval); this.event(room.id,'room.created',room); return room; }); }
  setWorkspace(roomId,cwd){const r=this.db.prepare('UPDATE rooms SET cwd=? WHERE id=? AND archived_at IS NULL').run(cwd,roomId);if(!r.changes)throw Error('room unavailable');this.event(roomId,'room.workspace',{cwd});return this.room(roomId);}
  effectiveToolApproval(roomId,memberApproval='room') { const room=this.db.prepare('SELECT tool_approval FROM rooms WHERE id=?').get(roomId); if(!room)throw Error('room not found'); return memberApproval===null||memberApproval==='room'?room.tool_approval:memberApproval; }
  setRoomToolApproval(roomId,toolApproval) { if(!['inherit','auto','decline'].includes(toolApproval))throw Error('invalid room tool approval'); return this.tx(()=>{const room=this.db.prepare('SELECT * FROM rooms WHERE id=? AND archived_at IS NULL').get(roomId);if(!room)throw Error('room unavailable');if(room.tool_approval===toolApproval)return {toolApproval};this.db.prepare(`UPDATE deliveries SET tool_approval=COALESCE(deliveries.tool_approval,CASE WHEN m.tool_approval IS NULL OR m.tool_approval='room' THEN ? ELSE m.tool_approval END) FROM memberships m WHERE m.id=deliveries.membership_id AND m.room_id=? AND deliveries.state IN ('claimed','submitting','accepted','running','unknown')`).run(room.tool_approval,roomId);this.db.prepare('UPDATE rooms SET tool_approval=? WHERE id=?').run(toolApproval,roomId);this.event(roomId,'room.tool_approval',{toolApproval});return {toolApproval};}); }
  setAutomation(roomId,sessionId,enabled){if(typeof enabled!=='boolean')throw Error('enabled must be boolean');return this.tx(()=>{const m=this.db.prepare('SELECT * FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL AND read_only=0').get(roomId,sessionId),b=this.db.prepare('SELECT * FROM bindings WHERE session_id=? AND active=1').get(sessionId),caps=b&&JSON.parse(b.capabilities||'{}'),direct=caps?.transport==='claude-direct'||caps?.transport==='codex-direct';if(!m||!b||(!direct&&b.mode!=='live_attach')||!b.handle||!b.incarnation||!b.verified_at)throw Error('정확히 연결된 쓰기 가능한 세션이 필요해.');if(this.chair(roomId)?.session_id===sessionId)throw Error('좌장은 별도 자동 전달 경로를 사용해.');if(caps.transport==='codex-direct')this.db.prepare('UPDATE memberships SET automatic_input=? WHERE id=?').run(Number(enabled),m.id);else{caps.automaticInput=enabled;caps.wake=enabled;this.db.prepare('UPDATE bindings SET capabilities=? WHERE id=?').run(JSON.stringify(caps),b.id);}this.event(roomId,'session.automation',{sessionId,enabled});return {enabled};});}
  setToolApproval(roomId,sessionId,toolApproval) {
    if (!['room','inherit','auto','decline'].includes(toolApproval)) throw Error('invalid tool approval');
    return this.tx(()=>{
      const member=this.db.prepare(`SELECT m.id,m.role,m.tool_approval,b.capabilities,b.mode FROM memberships m
        JOIN rooms r ON r.id=m.room_id LEFT JOIN bindings b ON b.session_id=m.session_id AND b.active=1
        WHERE m.room_id=? AND m.session_id=? AND m.left_at IS NULL AND r.archived_at IS NULL`).get(roomId,sessionId);
      if (!member || member.role==='chair') throw Error('active participant membership required');
      if (member.tool_approval===toolApproval) return {toolApproval,effectiveToolApproval:this.effectiveToolApproval(roomId,toolApproval)};
      const transport=JSON.parse(member.capabilities||'{}').transport;
      if (['auto','decline'].includes(toolApproval) && member.mode!=='read_only' && !['claude-direct','codex-direct'].includes(transport))
        throw Error('이 연결의 도구 승인은 원래 세션에서 관리해.');
      const room=this.db.prepare('SELECT tool_approval FROM rooms WHERE id=?').get(roomId);
      this.db.prepare("UPDATE deliveries SET tool_approval=COALESCE(tool_approval,CASE WHEN ? IS NULL OR ?='room' THEN ? ELSE ? END) WHERE membership_id=? AND state IN ('claimed','submitting','accepted','running','unknown')").run(member.tool_approval,member.tool_approval,room.tool_approval,member.tool_approval,member.id);
      this.db.prepare('UPDATE memberships SET tool_approval=? WHERE id=?').run(toolApproval,member.id);
      this.event(roomId,'session.tool_approval',{sessionId,toolApproval});
      return {toolApproval,effectiveToolApproval:this.effectiveToolApproval(roomId,toolApproval)};
    });
  }
  renameRoom(roomId,name){requireText(name,'name',120);return this.tx(()=>{const r=this.db.prepare('UPDATE rooms SET name=? WHERE id=?').run(name.trim(),roomId);if(!r.changes)throw Error('room not found');const room=this.db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId);this.event(roomId,'room.renamed',{name:room.name});return room;});}
  limits(roomId,requestBudget,roundBudget){for(const n of [requestBudget,roundBudget])if(!Number.isInteger(n)||n<1||n>100)throw Error('limits must be integers from 1 to 100');const r=this.db.prepare('UPDATE rooms SET request_budget=?,round_budget=? WHERE id=? AND archived_at IS NULL').run(requestBudget,roundBudget,roomId);if(!r.changes)throw Error('room unavailable');}
  rooms() { return this.db.prepare('SELECT * FROM rooms ORDER BY created_at DESC').all(); }
  dialogueLoop(messageId) {
    let message=this.db.prepare('SELECT * FROM messages WHERE id=?').get(messageId),round=0,rootId=messageId;
    const seen=new Set();
    while(message&&!seen.has(message.id)){
      seen.add(message.id);rootId=message.id;
      if(!message.sender_session_id&&message.provenance==='user')break;
      if(message.sender_session_id&&['followup','steer'].includes(message.kind))round++;
      if(!message.reply_to)break;
      const parent=this.db.prepare('SELECT * FROM messages WHERE id=? AND room_id=?').get(message.reply_to,message.room_id);
      if(!parent)break;message=parent;
    }
    return {rootId,round};
  }
  loopBudget(roomId,messageId){
    const loop=this.dialogueLoop(messageId),room=this.db.prepare('SELECT request_budget,round_budget FROM rooms WHERE id=?').get(roomId);
    const deliveries=this.db.prepare("SELECT m.id,count(*) n FROM messages m JOIN deliveries d ON d.message_id=m.id WHERE m.room_id=? AND d.kind IN ('followup','steer') GROUP BY m.id").all(roomId);
    const requestsUsed=deliveries.reduce((n,m)=>n+(this.dialogueLoop(m.id).rootId===loop.rootId?m.n:0),0);
    return {...loop,requestsUsed,requestsRemaining:Math.max(0,room.request_budget-requestsUsed),roundsRemaining:Math.max(0,room.round_budget-loop.round)};
  }
  archiveRoom(roomId) { return this.tx(()=> { const r=this.db.prepare('UPDATE rooms SET archived_at=? WHERE id=? AND archived_at IS NULL').run(now(),roomId); if (!r.changes) throw new Error('room not found or already archived'); this.event(roomId,'room.archived',{}); }); }
  restoreRoom(roomId){return this.tx(()=>{const room=this.db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId);if(!room)throw Error('room not found');if(room.channel_id){const channel=this.db.prepare('SELECT * FROM channels WHERE id=?').get(room.channel_id);if(!channel)throw Error('channel not found');if(channel.archived_at){this.db.prepare('UPDATE channels SET archived_at=NULL WHERE id=?').run(channel.id);this.event(null,'channel.restored',{channelId:channel.id,byRoomId:roomId});}}if(room.archived_at){this.db.prepare('UPDATE rooms SET archived_at=NULL WHERE id=?').run(roomId);this.event(roomId,'room.restored',{});}return this.db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId);});}
  pause(roomId,paused=true){const r=this.db.prepare('UPDATE rooms SET paused_at=? WHERE id=? AND archived_at IS NULL').run(paused?now():null,roomId);if(!r.changes)throw Error('room unavailable');this.event(roomId,paused?'room.paused':'room.resumed',{});}
  registerSession(input) { exactIdentity(input); if (!MODES.includes(input.mode)) throw new Error('invalid connection mode'); if (input.mode !== 'read_only' && !input.verified) throw new Error('automatic input requires verified registration'); return this.tx(()=> { const key=identityKey(input); let s=this.db.prepare('SELECT * FROM sessions WHERE identity_key=?').get(key); if(!s){const candidates=this.db.prepare('SELECT * FROM sessions WHERE native_id=? AND profile=?').all(input.nativeId,input.profile).filter(x=>identityKey({provider:x.provider,host:x.host,nativeId:x.native_id,cwd:x.cwd,profile:x.profile})===key);if(candidates.length>1)throw Error('ambiguous registered session identity');if(candidates.length===1){s=candidates[0];this.db.prepare('UPDATE sessions SET identity_key=? WHERE id=?').run(key,s.id);}} if(!s){const used=new Set(this.db.prepare('SELECT alias FROM sessions').all().map(x=>x.alias).filter(Boolean));const p=personaFor(used.size,used);s={id:id(),identity_key:key,provider:input.provider,host:input.host,native_id:input.nativeId,cwd:input.cwd,profile:input.profile,display_name:input.displayName||null,...p,created_at:now()};this.db.prepare('INSERT INTO sessions(id,identity_key,provider,host,native_id,cwd,profile,display_name,alias,avatar,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(s));}
    if(input.mode==='read_only'){const active=this.db.prepare('SELECT * FROM bindings WHERE session_id=? AND active=1 AND verified_at IS NOT NULL').get(s.id);if(active)return {session:s,binding:active};}
    this.db.prepare('UPDATE bindings SET active=0 WHERE session_id=? AND active=1').run(s.id);const b={id:id(),session_id:s.id,mode:input.mode,ownership:input.ownership||'borrowed',handle:input.handle||null,incarnation:input.incarnation||null,capabilities:JSON.stringify(input.capabilities||{}),policy_revision:input.policyRevision||null,verified_at:input.verified?now():null,blocked_reason:input.verified?null:'discovered metadata only',active:1}; this.db.prepare('INSERT INTO bindings VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(b)); return {session:s,binding:b}; }); }
  migrateClaudeDirect(verified,{automaticInput=false}={}) { return this.tx(()=>{
    if(!verified?.verified||verified.provider!=='claude'||verified.capabilities?.transport!=='claude-direct'||verified.mode!=='resume')throw Error('verified Claude direct binding required');
    let session=this.db.prepare('SELECT * FROM sessions WHERE identity_key=?').get(identityKey(verified));
    if(!session){const matches=this.db.prepare('SELECT * FROM sessions WHERE provider=? AND native_id=? AND cwd=? AND profile=?').all('claude',verified.nativeId,verified.cwd,verified.profile);if(matches.length>1)throw Error('ambiguous existing Claude session identity');session=matches[0]||null;}
    if(!session)return this.registerSession({...verified,capabilities:{...verified.capabilities,automaticInput}});
    const prior=this.db.prepare('SELECT * FROM bindings WHERE session_id=? AND active=1').get(session.id);
    if(JSON.parse(prior?.capabilities||'{}').transport==='claude-direct')return {session,binding:prior};
    const active=this.db.prepare(`SELECT 1 FROM writers WHERE session_id=? AND unresolved_delivery_id IS NOT NULL`).get(session.id)||this.db.prepare('SELECT 1 FROM session_controls WHERE session_id=?').get(session.id)||this.db.prepare(`SELECT 1 FROM deliveries d JOIN memberships m ON m.id=d.membership_id WHERE m.session_id=? AND (d.state IN ('claimed','submitting','accepted','running','unknown') OR (d.state='queued' AND (EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=d.id) OR EXISTS(SELECT 1 FROM participant_dispatches p WHERE p.delivery_id=d.id))))`).get(session.id);
    if(active)throw Error('existing Claude delivery requires reconciliation before direct migration');
    const queued=this.db.prepare(`SELECT d.id,m.room_id FROM deliveries d JOIN memberships m ON m.id=d.membership_id WHERE m.session_id=? AND d.state='queued' AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=d.id) AND NOT EXISTS(SELECT 1 FROM participant_dispatches p WHERE p.delivery_id=d.id)`).all(session.id);
    const result=this.registerSession({...verified,host:session.host,capabilities:{...verified.capabilities,automaticInput},policyRevision:prior?.policy_revision||verified.policyRevision||null});
    if(result.session.id!==session.id)throw Error('direct migration must preserve the original session');
    for(const delivery of queued)this.db.prepare('UPDATE deliveries SET binding_id=?,policy_revision=?,blocked_reason=NULL WHERE id=?').run(result.binding.id,result.binding.policy_revision,delivery.id);
    for(const room of this.db.prepare('SELECT room_id FROM memberships WHERE session_id=? AND left_at IS NULL').all(session.id))this.event(room.room_id,'session.claude-direct',{sessionId:session.id,previousBindingId:prior?.id||null,bindingId:result.binding.id});
    return result;
  }); }
  migrateCodexDirect(roomId,verified,{automaticInput=false,readOnly=false,toolApproval}={}) { return this.tx(()=>{
    const localHosts=new Set(['orca/local','codex/local','local']),cwdKey=codexCwdKey(verified?.cwd);
    if(typeof readOnly!=='boolean'||!verified?.verified||verified.provider!=='codex'||verified.capabilities?.transport!=='codex-direct'||verified.mode!=='resume'||!cwdKey||!localHosts.has(verified.host)||verified.profile!=='default')throw Error('verified local Codex direct binding required');
    if(!this.db.prepare('SELECT 1 FROM rooms WHERE id=? AND archived_at IS NULL AND paused_at IS NULL').get(roomId))throw Error('room unavailable or paused');
    const matches=this.db.prepare('SELECT * FROM sessions WHERE provider=? AND native_id=? AND profile=?').all('codex',verified.nativeId,verified.profile).filter(candidate=>localHosts.has(candidate.host)&&codexCwdKey(candidate.cwd)===cwdKey);
    if(matches.length>1)throw Error('ambiguous existing local Codex session identity');
    const session=matches[0]||null;
    if(session&&this.db.prepare("SELECT 1 FROM memberships WHERE session_id=? AND left_at IS NULL AND role='chair'").get(session.id))throw Error('dedicated chair cannot migrate to Codex direct');
    const membership=session&&this.db.prepare('SELECT * FROM memberships WHERE room_id=? AND session_id=?').get(roomId,session.id);
    const prior=session&&this.db.prepare('SELECT * FROM bindings WHERE session_id=? AND active=1').get(session.id);
    if(readOnly){
      if(session)return {session,binding:prior,membership:this.join(roomId,session.id,true,{toolApproval})};
      const result=this.registerSession({...verified,mode:'read_only',verified:false,capabilities:{followup:false,automaticInput:false}});
      return {...result,membership:this.join(roomId,result.session.id,true,{toolApproval})};
    }
    if(session&&JSON.parse(prior?.capabilities||'{}').transport==='codex-direct'){
      if(typeof automaticInput!=='boolean')throw Error('automaticInput must be boolean');
      const joined=this.join(roomId,session.id,false,{toolApproval});
      this.db.prepare('UPDATE memberships SET automatic_input=? WHERE id=?').run(Number(automaticInput),joined.id);
      const previous=JSON.parse(prior.capabilities||'{}'), observed=verified.capabilities.nativeAccess||null;
      if(JSON.stringify(previous.nativeAccess||null)!==JSON.stringify(observed)){
        if(observed)previous.nativeAccess=observed;else delete previous.nativeAccess;
        prior.capabilities=JSON.stringify(previous);
        this.db.prepare('UPDATE bindings SET capabilities=? WHERE id=?').run(prior.capabilities,prior.id);
      }
      return {session,binding:prior,membership:{...joined,automatic_input:Number(automaticInput)}};
    }
    const hasDispatches=!!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='participant_dispatches'").get();
    const noDispatch=hasDispatches?'AND NOT EXISTS(SELECT 1 FROM participant_dispatches p WHERE p.delivery_id=d.id)':'';
    const unsafe=session&&this.db.prepare(`SELECT 1 FROM deliveries d JOIN memberships m ON m.id=d.membership_id
      WHERE m.session_id=? AND NOT (d.state='queued' AND m.room_id=? AND d.binding_id=?
        AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=d.id)
        ${noDispatch})
      AND d.state NOT IN ('completed','cancelled','blocked') LIMIT 1`).get(session.id,roomId,prior?.id||'');
    if(unsafe||session&&this.db.prepare('SELECT 1 FROM writers WHERE session_id=? AND unresolved_delivery_id IS NOT NULL').get(session.id)||session&&this.db.prepare('SELECT 1 FROM session_controls WHERE session_id=?').get(session.id))throw Error('existing Codex delivery requires reconciliation before direct migration');
    const safeQueued=session?this.db.prepare(`SELECT d.id FROM deliveries d JOIN memberships m ON m.id=d.membership_id
      WHERE m.session_id=? AND m.room_id=? AND d.binding_id=? AND d.state='queued'
        AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=d.id)
        ${noDispatch}`).all(session.id,roomId,prior?.id||''):[];
    const result=this.registerSession({...verified,host:session?.host||verified.host,cwd:session?.cwd||verified.cwd,profile:session?.profile||verified.profile,ownership:prior?.ownership||verified.ownership,capabilities:{...verified.capabilities,automaticInput},policyRevision:prior?.policy_revision||verified.policyRevision||null});
    if(session&&result.session.id!==session.id)throw Error('direct migration must preserve the original session');
    const joined=this.join(roomId,result.session.id,false,{toolApproval});
    this.db.prepare('UPDATE memberships SET automatic_input=? WHERE id=?').run(Number(automaticInput),joined.id);
    for(const delivery of safeQueued)this.db.prepare('UPDATE deliveries SET binding_id=?,policy_revision=? WHERE id=?').run(result.binding.id,result.binding.policy_revision,delivery.id);
    this.event(roomId,'session.codex-direct',{sessionId:result.session.id,previousBindingId:prior?.id||null,bindingId:result.binding.id});
    return {...result,membership:joined};
  }); }
  recordParticipantMetadata(sessionId,expectedBinding,observation){return this.tx(()=>{
    const binding=this.db.prepare('SELECT * FROM bindings WHERE id=? AND session_id=? AND active=1').get(expectedBinding?.id,sessionId),session=this.db.prepare('SELECT * FROM sessions WHERE id=?').get(sessionId);
    if(!binding||!session||binding.handle!==expectedBinding.handle||binding.incarnation!==expectedBinding.incarnation||session.provider!==expectedBinding.provider||session.native_id!==expectedBinding.nativeId||session.cwd!==expectedBinding.cwd)return {saved:false,reasonCode:'identity_changed'};
    const metadata=observation?.metadata||observation,observed={model:typeof metadata?.model==='string'&&metadata.model.trim()?metadata.model.trim():null,effort:typeof metadata?.effort==='string'&&metadata.effort.trim()?metadata.effort.trim():null,reasonCode:typeof metadata?.reasonCode==='string'?metadata.reasonCode:null,source:typeof metadata?.source==='string'?metadata.source:'orca agentSession.options',observedAt:now(),provider:session.provider};
    this.db.prepare('INSERT OR REPLACE INTO session_model_settings VALUES(?,?,?,?)').run(sessionId,binding.incarnation,JSON.stringify(observed),observed.observedAt);
    for(const row of this.db.prepare('SELECT room_id FROM memberships WHERE session_id=? AND left_at IS NULL').all(sessionId))this.event(row.room_id,'session.model-settings',{sessionId,model:observed.model,effort:observed.effort,action:'observe'});
    return {saved:true,observed};
  });}
  join(roomId, sessionId, readOnly=true,{toolApproval}={}) { return this.tx(()=> { if(toolApproval!==undefined&&!['room','inherit','auto','decline'].includes(toolApproval))throw Error('invalid tool approval'); if(!this.db.prepare('SELECT 1 FROM rooms WHERE id=? AND archived_at IS NULL').get(roomId)) throw new Error('room unavailable'); const m={id:id(),room_id:roomId,session_id:sessionId,role:'member',read_only:readOnly?1:0,automatic_input:null,tool_approval:'room',joined_at:now(),left_at:null}; this.db.prepare("INSERT INTO memberships(id,room_id,session_id,role,read_only,automatic_input,tool_approval,joined_at,left_at) VALUES(?,?,?,?,?,?,?,?,?) ON CONFLICT(room_id,session_id) DO UPDATE SET read_only=excluded.read_only,joined_at=excluded.joined_at,left_at=NULL,role='member'").run(...Object.values(m)); if(toolApproval!==undefined)this.setToolApproval(roomId,sessionId,toolApproval);const actual=this.db.prepare('SELECT id,automatic_input,tool_approval FROM memberships WHERE room_id=? AND session_id=?').get(roomId,sessionId);m.id=actual.id;m.automatic_input=actual.automatic_input;m.tool_approval=actual.tool_approval; this.event(roomId,'membership.joined',{sessionId,readOnly}); return m; }); }
  leave(roomId,sessionId) {
    return this.tx(()=>{
      if(this.chair(roomId)?.session_id===sessionId)throw Error('전용 좌장은 토론장 중지로 제어해줘.');
      this.db.prepare('UPDATE memberships SET left_at=? WHERE room_id=? AND session_id=? AND left_at IS NULL').run(now(),roomId,sessionId);
      this.db.prepare('UPDATE registrations SET revoked_at=? WHERE room_id=? AND session_id=? AND revoked_at IS NULL').run(now(),roomId,sessionId);
      this.db.prepare(`UPDATE deliveries SET state='cancelled',blocked_reason='membership left before submission'
        WHERE membership_id IN(SELECT id FROM memberships WHERE room_id=? AND session_id=?)
        AND state IN('queued','blocked','claimed') AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=deliveries.id)`).run(roomId,sessionId);
      this.db.prepare("UPDATE writers SET unresolved_delivery_id=NULL WHERE unresolved_delivery_id IN(SELECT id FROM deliveries WHERE state='cancelled')").run();
      this.event(roomId,'membership.left',{sessionId});
    });
  }
  role(roomId,sessionId,role){if(!['chair','member'].includes(role))throw Error('invalid role');return this.tx(()=>{if(this.chair(roomId)?.session_id===sessionId||role==='chair'&&this.db.prepare("SELECT 1 FROM chairs WHERE room_id=? AND status='ready'").get(roomId))throw Error('dedicated chair already owns this room');if(!this.db.prepare('SELECT 1 FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL').get(roomId,sessionId))throw Error('active membership required');if(role==='chair')this.db.prepare("UPDATE memberships SET role='member' WHERE room_id=? AND left_at IS NULL").run(roomId);this.db.prepare('UPDATE memberships SET role=? WHERE room_id=? AND session_id=? AND left_at IS NULL').run(role,roomId,sessionId);});}
  chair(roomId){return this.db.prepare('SELECT c.*,s.provider AS session_provider,s.host,s.cwd,s.profile FROM chairs c LEFT JOIN sessions s ON s.id=c.session_id WHERE c.room_id=?').get(roomId);}
  beginChair(roomId,nativeId,settings={}){return this.tx(()=>{const room=this.db.prepare('SELECT * FROM rooms WHERE id=? AND archived_at IS NULL').get(roomId);if(!room)throw Error('room unavailable');const old=this.chair(roomId);if(old)return old;const chair={room_id:roomId,session_id:null,native_id:nativeId,status:'initializing',error:null,created_at:now(),updated_at:now(),...normalizeChairSettings(settings),settings_revision:1};this.db.prepare('INSERT INTO chairs(room_id,session_id,native_id,status,error,created_at,updated_at,provider,model,effort,settings_revision) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(chair.room_id,chair.session_id,chair.native_id,chair.status,chair.error,chair.created_at,chair.updated_at,chair.provider,chair.model,chair.effort,chair.settings_revision);this.event(roomId,'chair.initializing',{nativeId,provider:chair.provider});return chair;});}
  bindChairNativeId(roomId,nativeId){return this.tx(()=>{const chair=this.chair(roomId);if(!chair||chair.status!=='initializing'||chair.session_id)throw Error('chair native ID can only bind while initializing');requireText(nativeId,'nativeId',1024);this.db.prepare('UPDATE chairs SET native_id=?,updated_at=? WHERE room_id=?').run(nativeId,now(),roomId);this.event(roomId,'chair.native_bound',{nativeId,provider:chair.provider});return this.chair(roomId);});}
  readyChair(roomId,{nativeId,cwd}){return this.tx(()=>{const chair=this.chair(roomId);if(!chair)throw Error('chair not found');if(chair.status==='ready')return chair;const registered=this.registerSession({provider:chair.provider,host:'local',nativeId,cwd,profile:'dedicated-chair',mode:'new',ownership:'owned',verified:true,capabilities:{followup:true,automaticInput:true,tools:false},policyRevision:'chair-tool-free-manual-v1',displayName:'전용 좌장'});const member=this.join(roomId,registered.session.id,false);this.db.prepare("UPDATE memberships SET role='member' WHERE room_id=? AND id<>? AND left_at IS NULL AND role='chair'").run(roomId,member.id);this.db.prepare("UPDATE memberships SET role='chair' WHERE id=?").run(member.id);this.db.prepare("UPDATE chairs SET session_id=?,native_id=?,status='ready',error=NULL,updated_at=? WHERE room_id=?").run(registered.session.id,nativeId,now(),roomId);this.event(roomId,'chair.ready',{sessionId:registered.session.id,nativeId,provider:chair.provider});return this.chair(roomId);});}
  updateChairSettings(roomId,input,options){return this.tx(()=>{const chair=this.chair(roomId);if(!chair)throw Error('chair not found');const next=normalizeChairSettings(input,{current:chair,options});const changed=next.model!==chair.model||next.effort!==chair.effort;if(changed)this.db.prepare('UPDATE chairs SET model=?,effort=?,settings_revision=settings_revision+1,updated_at=? WHERE room_id=?').run(next.model,next.effort,now(),roomId);const saved=this.chair(roomId);if(changed)this.event(roomId,'chair.settings',{provider:saved.provider,model:saved.model,effort:saved.effort,settingsRevision:saved.settings_revision});return saved;});}
  failChair(roomId,error){this.db.prepare("UPDATE chairs SET status='failed',error=?,updated_at=? WHERE room_id=? AND status='initializing'").run(String(error).slice(0,500),now(),roomId);this.event(roomId,'chair.failed',{});return this.chair(roomId);}
  chairRun(roomId,requestKey,kind='turn'){return this.tx(()=>{const old=this.db.prepare('SELECT * FROM chair_runs WHERE room_id=? AND request_key IS ?').get(roomId,requestKey);if(old)return old;const run={id:id(),room_id:roomId,delivery_id:null,request_key:requestKey,kind,status:'queued',error:null,created_at:now(),updated_at:now()};this.db.prepare('INSERT INTO chair_runs(id,room_id,delivery_id,request_key,kind,status,error,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').run(...Object.values(run));return run;});}
  claimChairRun(runId,deliveryId){return this.tx(()=>{const run=this.db.prepare('SELECT * FROM chair_runs WHERE id=?').get(runId),chair=this.chair(run?.room_id);if(!run||!chair)throw Error('chair run not found');if(run.provider!==null)return run;this.db.prepare('UPDATE chair_runs SET delivery_id=?,provider=?,model=?,effort=?,settings_revision=?,updated_at=? WHERE id=?').run(deliveryId,chair.provider,chair.model,chair.effort,chair.settings_revision,now(),runId);return this.db.prepare('SELECT * FROM chair_runs WHERE id=?').get(runId);});}
  updateChairRun(runId,status,error=null,deliveryId=null){this.db.prepare('UPDATE chair_runs SET status=?,error=?,delivery_id=COALESCE(?,delivery_id),updated_at=? WHERE id=?').run(status,error?String(error).slice(0,500):null,deliveryId,now(),runId);return this.db.prepare('SELECT * FROM chair_runs WHERE id=?').get(runId);}
  provision(roomId, sessionId, tokenHash) { return this.tx(()=> { if(!this.db.prepare('SELECT 1 FROM rooms WHERE id=? AND archived_at IS NULL').get(roomId))throw Error('room unavailable');const member=this.db.prepare('SELECT * FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL').get(roomId,sessionId); if(!member) throw new Error('active room membership required'); const reg={id:id(),room_id:roomId,session_id:sessionId,token_hash:tokenHash,created_at:now(),revoked_at:null}; this.db.prepare('INSERT INTO registrations VALUES(?,?,?,?,?,?)').run(...Object.values(reg)); this.event(roomId,'registration.provisioned',{sessionId}); return reg; }); }
  registration(tokenHash) { return this.db.prepare(`SELECT r.*,m.id membership_id,m.read_only FROM registrations r JOIN memberships m ON m.room_id=r.room_id AND m.session_id=r.session_id WHERE r.token_hash=? AND r.revoked_at IS NULL AND m.left_at IS NULL`).get(tokenHash); }
  // Server-derived identity for an authenticated registration: the same session (provider+native+cwd+profile)
  // can hold separate memberships/registrations in multiple rooms. This lets a participant verify that a new
  // room config is additional room membership for its own stable identity, not a different identity.
  identity(registration) {
    const row = this.db.prepare(`SELECT s.id sessionId,s.provider,s.native_id nativeId,s.alias,s.display_name displayName,m.id membershipId,m.role,m.read_only readOnly
      FROM sessions s JOIN memberships m ON m.session_id=s.id
      WHERE s.id=? AND m.id=? AND m.room_id=? AND m.left_at IS NULL`).get(registration.session_id, registration.membership_id, registration.room_id);
    if (!row) throw new Error('membership not found');
    return { sessionId: row.sessionId, provider: row.provider, nativeId: row.nativeId, alias: row.alias, displayName: row.displayName, membershipId: row.membershipId, role: row.role, readOnly: !!row.readOnly, roomId: registration.room_id };
  }
  attachmentMeta(row){if(!row)return undefined;const {data,request_key,...meta}=row;return meta;}
  uploadAttachment(roomId,{filename,mime,base64,requestKey},senderSessionId=null){return this.tx(()=>{const room=this.db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId);if(!room||room.archived_at)throw Error('room is archived or unavailable');if(senderSessionId&&!this.db.prepare('SELECT * FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL AND read_only=0').get(roomId,senderSessionId))throw Error('active writable membership required');if(typeof requestKey!=='string'||!requestKey||requestKey.length>160)throw Error('requestKey is required');const bytes=decodeBase64(base64),digest=attachmentDigest(bytes),old=this.db.prepare('SELECT * FROM attachments WHERE room_id=? AND uploaded_by IS ? AND request_key=?').get(roomId,senderSessionId,requestKey);if(old){if(old.sha256!==digest||old.filename!==safeFilename(filename)){const e=Error('attachment idempotency conflict');e.code='CONFLICT';throw e;}return this.attachmentMeta(old);}const staged=this.db.prepare('SELECT count(*) n FROM attachments a WHERE a.room_id=? AND NOT EXISTS(SELECT 1 FROM message_attachments ma WHERE ma.attachment_id=a.id)').get(roomId).n;if(staged>=MAX_STAGED_ATTACHMENTS_PER_ROOM)throw Error('too many staged attachments');const row={id:id(),room_id:roomId,uploaded_by:senderSessionId,filename:safeFilename(filename),mime:imageMimeFor(bytes)||'application/octet-stream',size:bytes.length,sha256:digest,data:bytes,request_key:requestKey,created_at:now()};this.db.prepare('INSERT INTO attachments VALUES(?,?,?,?,?,?,?,?,?,?)').run(...Object.values(row));return this.attachmentMeta(row);});}
  messageAttachments(messageId){return this.db.prepare('SELECT a.id,a.room_id,a.filename,a.mime,a.size,a.sha256,a.created_at,a.uploaded_by FROM message_attachments ma JOIN attachments a ON a.id=ma.attachment_id WHERE ma.message_id=? ORDER BY ma.ordinal').all(messageId);}
  readAttachment(roomId,attachmentId,sessionId=null){const row=this.db.prepare('SELECT * FROM attachments WHERE id=? AND room_id=?').get(attachmentId,roomId);if(!row)throw Error('attachment is outside this room');if(sessionId){const member=this.db.prepare('SELECT * FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL').get(roomId,sessionId);if(!member)throw Error('active room membership required');const linked=this.db.prepare('SELECT 1 FROM message_attachments WHERE attachment_id=?').get(attachmentId);if(!linked&&row.uploaded_by!==sessionId)throw Error('attachment is not shared with this participant');}const meta=this.attachmentMeta(row),base64=Buffer.from(row.data).toString('base64'),text=textSnippet(row.data);return text===null?{...meta,base64}:{...meta,base64,text};}
  discardAttachment(roomId,attachmentId,sessionId=null){return this.tx(()=>{const row=this.db.prepare('SELECT * FROM attachments WHERE id=? AND room_id=?').get(attachmentId,roomId);if(!row)return {discarded:false};if(row.uploaded_by!==sessionId)throw Error('only the uploader may discard an unshared draft');if(this.db.prepare('SELECT 1 FROM message_attachments WHERE attachment_id=?').get(attachmentId))return {discarded:false,retained:true};this.db.prepare('DELETE FROM attachments WHERE id=?').run(attachmentId);return {discarded:true};});}
  validateAttachments(roomId,attachmentIds,senderSessionId){if(!Array.isArray(attachmentIds)||attachmentIds.length>MAX_ATTACHMENTS_PER_MESSAGE||attachmentIds.some(x=>typeof x!=='string'||!x)||new Set(attachmentIds).size!==attachmentIds.length)throw Error('invalid attachment IDs');if(attachmentIds.length&&senderSessionId&&!this.db.prepare('SELECT 1 FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL AND read_only=0').get(roomId,senderSessionId))throw Error('active writable membership required');for(const attachmentId of attachmentIds){const row=this.db.prepare('SELECT * FROM attachments WHERE id=? AND room_id=?').get(attachmentId,roomId);if(!row)throw Error('attachment is outside this room');const linked=this.db.prepare('SELECT 1 FROM message_attachments WHERE attachment_id=?').get(attachmentId);if(senderSessionId&&row.uploaded_by!==senderSessionId&&!linked)throw Error('unshared attachment belongs to another participant');}}
  evidenceAttachment(roomId,senderSessionId,requestKey,attachmentIds,evidence){
    const normalized=participantEvidence(evidence);if(!normalized)return attachmentIds;
    if(!senderSessionId||typeof requestKey!=='string'||!requestKey)throw Error('evidence requires a requestKey');
    const member=this.db.prepare('SELECT * FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL AND read_only=0').get(roomId,senderSessionId);
    if(!member||member.role==='chair')throw Error('evidence requires an active writable participant');
    this.validateAttachments(roomId,attachmentIds,senderSessionId);
    if(attachmentIds.length>=MAX_ATTACHMENTS_PER_MESSAGE)throw Error('invalid attachment IDs');
    const evidenceKey=`evidence:${hashPayload({roomId,senderSessionId,requestKey}).slice(0,48)}`;
    const file=this.uploadAttachment(roomId,{filename:evidenceFilename(normalized.title),mime:'text/markdown',base64:Buffer.from(normalized.body,'utf8').toString('base64'),requestKey:evidenceKey},senderSessionId);
    return [...attachmentIds,file.id];
  }
  postWithEvidence({evidence=null,...options}){return this.tx(()=>{if(evidence&&!options.requestKey)options.requestKey=`evidence:${hashPayload({body:options.body,attachmentIds:options.attachmentIds||[],kind:options.kind,targets:options.targets||[],replyTo:options.replyTo||null,evidence}).slice(0,48)}`;return this.post({...options,attachmentIds:this.evidenceAttachment(options.roomId,options.senderSessionId,options.requestKey,options.attachmentIds||[],evidence)});});}
  reactionFeedback(roomId,recipientSessionId,limit=20) { return this.db.prepare(`SELECT r.message_id,m.body,r.actor,r.emoji,r.created_at,ms.id membership_id,ms.left_at,s.alias,s.avatar,s.provider
    FROM reactions r JOIN messages m ON m.id=r.message_id
    LEFT JOIN memberships ms ON ms.room_id=m.room_id AND ms.session_id=CASE WHEN r.actor LIKE 'session:%' THEN substr(r.actor,9) ELSE NULL END
    LEFT JOIN sessions s ON s.id=ms.session_id
    WHERE m.room_id=? AND m.sender_session_id=? AND r.actor<>? ORDER BY r.created_at DESC LIMIT ?`).all(roomId,recipientSessionId,`session:${recipientSessionId}`,limit).map(r=>({
      messageId:r.message_id,bodyExcerpt:r.body.slice(0,240),reactionActorAlias:r.alias||(r.actor==='local-human'?'사용자':r.actor),reactionActorProvider:r.provider||(r.actor==='local-human'?'human':null),reactionActorAvatar:r.avatar||null,reactionActorSessionId:r.actor.startsWith('session:')?r.actor.slice(8):null,membershipId:r.membership_id||null,leftAt:r.left_at||null,emoji:r.emoji,label:REACTION_MEANINGS[r.emoji]?.label||r.emoji,hint:REACTION_MEANINGS[r.emoji]?.hint||'',createdAt:r.created_at
    })); }
  inbox(registration,requestId=null) { return this.tx(()=>{const reactionFeedback=this.reactionFeedback(registration.room_id,registration.session_id);if(registration.read_only)return {inbox:[],reactionFeedback,note:'read-only membership has no actionable inbox'};const w=this.db.prepare('SELECT * FROM writers WHERE session_id=?').get(registration.session_id);if(w?.unresolved_delivery_id){if(requestId){const d=this.db.prepare("SELECT d.*,m.body,m.reply_to,a.id attempt_id,a.state attempt_state FROM deliveries d JOIN messages m ON m.id=d.message_id JOIN attempts a ON a.delivery_id=d.id AND a.fence=? WHERE d.id=? AND d.request_id=? AND d.membership_id=? AND d.state IN ('submitting','accepted','running','unknown')").get(w.fence,w.unresolved_delivery_id,requestId,registration.membership_id);if(d&&d.attempt_state==='automatic')return {inbox:[{...d,attachments:this.messageAttachments(d.message_id),reactionFeedback,offer:'same automatic request; not new execution'}],reactionFeedback};}return {inbox:[],reactionFeedback,note:'a prior offered request is unresolved'};}const d=this.db.prepare("SELECT d.*,m.body,m.reply_to FROM deliveries d JOIN messages m ON m.id=d.message_id JOIN rooms r ON r.id=m.room_id WHERE d.membership_id=? AND d.state='queued' AND d.kind IN ('followup','steer') AND r.paused_at IS NULL AND r.archived_at IS NULL AND (? IS NULL OR d.request_id=?) ORDER BY d.created_at,d.rowid").all(registration.membership_id,requestId,requestId).find(d=>!this.debates||this.debates.canDispatch(d.message_id));if(!d)return {inbox:[],reactionFeedback,note:'no actionable request'};const claim=this.claim(d.id);const a=this.fence(d.id,claim.fence);this.db.prepare("UPDATE attempts SET state='offered' WHERE id=?").run(a.id);return {inbox:[{...d,attempt_id:a.id,attachments:this.messageAttachments(d.message_id),reactionFeedback,offer:'cooperative pull; not provider-start evidence'}],reactionFeedback,note:'Offering does not prove a running model.'};}); }
  reply(registration, requestId, body,attachmentIds=[],evidence=null) { return this.tx(()=>{const d=this.db.prepare('SELECT * FROM deliveries WHERE request_id=? AND membership_id=?').get(requestId,registration.membership_id);if(!d)throw Error('request is not addressed to this registration');if(['blocked','cancelled','failed'].includes(d.state))throw Error('request cannot accept a reply');attachmentIds=this.evidenceAttachment(registration.room_id,registration.session_id,requestId,attachmentIds,evidence);const normalized=typeof body==='string'&&body.trim()?body.trim():attachmentIds.length?'첨부파일 공유':'';const old=this.db.prepare('SELECT * FROM messages WHERE reply_request_id=?').get(requestId);if(old){if(old.body!==normalized||JSON.stringify(this.messageAttachments(old.id).map(x=>x.id))!==JSON.stringify(attachmentIds)){const e=Error('reply idempotency conflict');e.code='CONFLICT';throw e;}return this.snapshot(old.id);}const reply=this.post({roomId:registration.room_id,senderSessionId:registration.session_id,body,attachmentIds,kind:'post',replyTo:d.message_id,targets:[],allowArchivedReply:true});this.db.prepare('UPDATE messages SET reply_request_id=? WHERE id=?').run(requestId,reply.message.id);const a=this.db.prepare('SELECT * FROM attempts WHERE delivery_id=? ORDER BY created_at DESC LIMIT 1').get(d.id);if(a)this.evidence(a.id,'reply','mcp',reply.message.id);else {this.db.prepare("UPDATE deliveries SET state='completed' WHERE id=? AND state IN ('queued','unknown')").run(d.id);this.db.prepare('UPDATE writers SET unresolved_delivery_id=NULL WHERE unresolved_delivery_id=?').run(d.id);}return this.snapshot(reply.message.id);}); }
  // Only the coordinator's native adapter calls this path. No registration token
  // or externally supplied transcript is accepted as proof of a participant reply.
  replyFromAdapter(deliveryId, attemptId, { bindingId, incarnation, receipt, reply } = {}) {
    return this.tx(() => {
      const d = this.db.prepare(`SELECT d.*,m.room_id,mb.session_id,mb.left_at,mb.read_only,s.native_id,s.cwd
        FROM deliveries d JOIN messages m ON m.id=d.message_id JOIN memberships mb ON mb.id=d.membership_id
        JOIN sessions s ON s.id=mb.session_id WHERE d.id=?`).get(deliveryId);
      const b = d && this.db.prepare('SELECT * FROM bindings WHERE id=? AND session_id=? AND active=1').get(bindingId,d.session_id);
      const a = this.db.prepare('SELECT * FROM attempts WHERE id=? AND delivery_id=?').get(attemptId,deliveryId);
      const record = this.db.prepare('SELECT * FROM participant_dispatches WHERE delivery_id=? AND attempt_id=?').get(deliveryId,attemptId);
      if(!d||d.left_at||d.read_only||!b||b.id!==d.binding_id||b.incarnation!==incarnation||b.policy_revision!==d.policy_revision||!b.verified_at||!a||a.request_id!==d.request_id||!record)
        throw Error('stale native reply binding or attempt');
      const caps = JSON.parse(b.capabilities||'{}'), saved = JSON.parse(record.receipt_json||'null');
      const direct=caps.transport==='claude-direct'||caps.transport==='codex-direct';
      if((!direct&&caps.transport!=='orca-native-chat')||!receipt||!saved||
        (direct&&(receipt.transport!==caps.transport||saved.transport!==caps.transport||b.mode!=='resume'||b.handle!==d.native_id||receipt.requestId!==d.request_id||saved.requestId!==d.request_id||receipt.operationId!==saved.operationId||!receipt.operationId||reply?.turnId!==receipt.operationId||receipt.nativeId!==d.native_id||receipt.cwd!==d.cwd||saved.nativeId!==d.native_id||saved.cwd!==d.cwd||receipt.payloadFingerprint!==saved.payloadFingerprint||receipt.payloadFingerprint!==createHash('sha256').update(record.prompt).digest('hex')||receipt.leaseToken!==saved.leaseToken||!receipt.leaseToken||!reply?.turnId||!Array.isArray(reply.itemIds)||!reply.itemIds.length||reply.itemIds.some(x=>typeof x!=='string'||!x)||typeof reply.body!=='string'||!reply.body.trim()))||
        (!direct&&(
        b.mode!=='live_attach'||
        receipt.requestId!==d.request_id||saved.requestId!==d.request_id||saved.clientOperationId!==receipt.clientOperationId||
        (saved.submissionClientMessageId!=null&&saved.submissionClientMessageId!==receipt.submissionClientMessageId)||
        !/^\d{13}-[0-9a-f]{32}$/.test(receipt.clientOperationId||'')||
        receipt.sessionId!==b.handle||saved.sessionId!==b.handle||receipt.nativeId!==d.native_id||
        !b.incarnation.startsWith(receipt.runtimeId+':')||(caps.nativeChat?.runtimeId&&caps.nativeChat.runtimeId!==receipt.runtimeId)||saved.runtimeId!==receipt.runtimeId||saved.fence!==receipt.fence||!Number.isInteger(receipt.fence)||receipt.fence<1||
        !receipt.payloadFingerprint||saved.payloadFingerprint!==receipt.payloadFingerprint||
        (saved.bodyPayloadFingerprint!=null&&saved.bodyPayloadFingerprint!==receipt.bodyPayloadFingerprint)||
        !reply?.turnId||!Array.isArray(reply.itemIds)||!reply.itemIds.length||reply.itemIds.some(x=>typeof x!=='string'||!x)||
        typeof reply.body!=='string'||!reply.body.trim()))) throw Error('uncorrelated native reply');
      const fullBody=reply.body.trim(), long=fullBody.length>8000;
      const body=long?`${fullBody.slice(0,7400)}\n\n… 전체 세션 답변은 첨부에 보존했어.`:fullBody;
      const old = this.db.prepare('SELECT * FROM messages WHERE reply_request_id=?').get(d.request_id);
      if(old){if(old.body!==body||(long&&this.messageAttachments(old.id)[0]?.sha256!==attachmentDigest(Buffer.from(fullBody))))throw Error('native reply idempotency conflict');return this.snapshot(old.id);}
      const w = this.db.prepare('SELECT * FROM writers WHERE session_id=?').get(d.session_id);
      if(!w||w.fence!==a.fence||w.unresolved_delivery_id!==d.id||!['submitting','accepted','running','unknown'].includes(d.state)) throw Error('stale native reply fence');
      const attachmentIds=long?[this.uploadAttachment(d.room_id,{filename:'native-session-answer.md',mime:'text/markdown',base64:Buffer.from(fullBody).toString('base64'),requestKey:`native-reply:${d.request_id}`},d.session_id).id]:[];
      const response = this.post({roomId:d.room_id,senderSessionId:d.session_id,body,attachmentIds,kind:'post',replyTo:d.message_id,targets:[],allowArchivedReply:true});
      this.db.prepare("UPDATE messages SET reply_request_id=?,provenance='native_session' WHERE id=?").run(d.request_id,response.message.id);
      this.evidence(attemptId,'reply',caps.transport,JSON.stringify({requestId:d.request_id,operationId:direct?receipt.operationId:receipt.clientOperationId,turnId:reply.turnId,itemIds:reply.itemIds}));
      this.event(d.room_id,'native.reply',{requestId:d.request_id,turnId:reply.turnId,messageId:response.message.id});
      return this.snapshot(response.message.id);
    });
  }
  terminalNativeFailureFromAdapter(deliveryId,attemptId,{bindingId,incarnation,receipt,terminalTurnId,terminalWithoutReply,reason,reasonCode}={}) {
    return this.tx(()=>{
      const d=this.db.prepare(`SELECT d.*,m.room_id,mb.session_id,mb.left_at,mb.read_only,s.native_id,s.cwd
        FROM deliveries d JOIN messages m ON m.id=d.message_id JOIN memberships mb ON mb.id=d.membership_id
        JOIN sessions s ON s.id=mb.session_id WHERE d.id=?`).get(deliveryId);
      const b=d&&this.db.prepare('SELECT * FROM bindings WHERE id=? AND session_id=? AND active=1').get(bindingId,d.session_id);
      const a=this.db.prepare('SELECT * FROM attempts WHERE id=? AND delivery_id=?').get(attemptId,deliveryId);
      const record=this.db.prepare('SELECT * FROM participant_dispatches WHERE delivery_id=? AND attempt_id=?').get(deliveryId,attemptId);
      if(!d||d.left_at||d.read_only||!b||b.id!==d.binding_id||b.incarnation!==incarnation||b.policy_revision!==d.policy_revision||!b.verified_at||!a||a.request_id!==d.request_id||!record)throw Error('stale native failure binding or attempt');
      const caps=JSON.parse(b.capabilities||'{}'),saved=JSON.parse(record.receipt_json||'null');
      const claudeClosed = caps.transport === 'claude-direct' &&
        ['claude_turn_closed_without_reply','claude_peer_turn_superseded'].includes(reasonCode) &&
        terminalWithoutReply === true && terminalTurnId === receipt?.operationId;
      const codexFailed = caps.transport === 'codex-direct' && (reasonCode === undefined || reasonCode === 'codex_turn_failed');
      if ((!claudeClosed && !codexFailed) || b.mode !== 'resume' || !receipt || !saved ||
          receipt.transport !== caps.transport || saved.transport !== caps.transport ||
          receipt.requestId !== d.request_id || saved.requestId !== d.request_id ||
          !receipt.operationId || receipt.operationId !== saved.operationId ||
          receipt.nativeId !== d.native_id || saved.nativeId !== d.native_id ||
          receipt.cwd !== d.cwd || saved.cwd !== d.cwd ||
          receipt.payloadFingerprint !== saved.payloadFingerprint ||
          receipt.payloadFingerprint !== createHash('sha256').update(record.prompt).digest('hex') ||
          !receipt.leaseToken || receipt.leaseToken !== saved.leaseToken ||
          typeof terminalTurnId !== 'string' || !terminalTurnId) {
        throw Error('uncorrelated native terminal failure');
      }
      const state = claudeClosed ? 'failed' : 'blocked';
      const error = String(reason || 'Native turn failed').slice(0,500);
      if (a.state === 'failed' && d.outcome === 'failed') {
        if (d.state === state && record.status === 'failed') return {duplicate:true,deliveryId,state};
        // A 1.6.19 callback could mark an already recorded terminal result unknown after releasing its writer.
        const attested = d.state === 'unknown' && record.status === 'unknown' &&
          this.db.prepare(`SELECT 1 FROM events WHERE room_id=? AND event='native.failed'
            AND json_extract(payload,'$.requestId')=? AND json_extract(payload,'$.operationId')=?
            AND json_extract(payload,'$.turnId')=? LIMIT 1`).get(d.room_id,d.request_id,receipt.operationId,terminalTurnId);
        if (attested) {
          this.db.prepare('UPDATE deliveries SET state=?,blocked_reason=? WHERE id=?').run(state,error,d.id);
          this.db.prepare("UPDATE participant_dispatches SET status='failed',error=?,updated_at=? WHERE delivery_id=? AND attempt_id=?").run(error,now(),d.id,a.id);
          return {duplicate:true,deliveryId,state};
        }
      }
      const w=this.db.prepare('SELECT * FROM writers WHERE session_id=?').get(d.session_id);
      if(!w||w.fence!==a.fence||w.unresolved_delivery_id!==d.id||!['submitting','accepted','running','unknown'].includes(d.state))throw Error('stale native failure fence');
      this.db.prepare("UPDATE attempts SET state='failed' WHERE id=?").run(a.id);
      this.db.prepare("UPDATE deliveries SET state=?,outcome='failed',blocked_reason=? WHERE id=?").run(state,error,d.id);
      this.db.prepare("UPDATE participant_dispatches SET status='failed',error=?,updated_at=? WHERE delivery_id=? AND attempt_id=?").run(error,now(),deliveryId,attemptId);
      this.db.prepare('UPDATE writers SET unresolved_delivery_id=NULL WHERE session_id=? AND fence=? AND unresolved_delivery_id=?').run(d.session_id,a.fence,d.id);
      this.event(d.room_id,'native.failed',{requestId:d.request_id,operationId:receipt.operationId,turnId:terminalTurnId});
      return {duplicate:false,deliveryId,state,message:error};
    });
  }
  publishDecision(decision){
    const old=this.db.prepare('SELECT * FROM messages WHERE decision_id=?').get(decision.id);if(old)return old;
    const role=this.db.prepare('SELECT role FROM memberships WHERE room_id=? AND session_id=?').get(decision.room_id,decision.owner)?.role||'chair';
    const message={id:id(),room_id:decision.room_id,sender_session_id:decision.owner,provenance:'decision',body:decision.body,kind:'post',reply_to:null,request_key:'decision:'+decision.id,payload_hash:hashPayload({body:decision.body,kind:'post',replyTo:null,targets:[],expectedTurnId:null}),created_at:decision.created_at,sender_role:role,decision_id:decision.id};
    this.db.prepare('INSERT INTO messages(id,room_id,sender_session_id,provenance,body,kind,reply_to,request_key,payload_hash,created_at,sender_role,decision_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(message));return message;
  }
  publishLegacyDecisions(){this.tx(()=>{for(const d of this.db.prepare('SELECT * FROM decisions').all())this.publishDecision(d);this.db.prepare("UPDATE messages SET sender_role='chair' WHERE sender_role IS NULL AND kind='followup' AND body LIKE '좌장 질문:%' AND sender_session_id IN (SELECT owner FROM decisions)").run();});}
  result(registration,body,sourceIds=[],attachmentIds=[]){return this.tx(()=>{
    if(!Array.isArray(sourceIds)||sourceIds.length>100)throw Error('invalid source list');
    const member=this.db.prepare('SELECT * FROM memberships WHERE id=? AND session_id=? AND left_at IS NULL AND read_only=0').get(registration.membership_id,registration.session_id);if(!member)throw Error('membership not found');
    const x={id:id(),room_id:member.room_id,body:requireText(body,'body'),status:'proposed',owner:registration.session_id,created_at:now()};
    for(const sourceId of sourceIds)if(!this.db.prepare('SELECT 1 FROM messages WHERE id=? AND room_id=?').get(sourceId,x.room_id))throw Error('decision source is outside this room');
    this.db.prepare('INSERT INTO decisions VALUES(?,?,?,?,?,?)').run(...Object.values(x));for(const sourceId of new Set(sourceIds))this.db.prepare('INSERT INTO sources VALUES(?,?)').run(x.id,sourceId);
    const message=this.publishDecision(x);this.validateAttachments(x.room_id,attachmentIds,registration.session_id);attachmentIds.forEach((attachmentId,ordinal)=>this.db.prepare('INSERT INTO message_attachments VALUES(?,?,?)').run(message.id,attachmentId,ordinal));this.event(x.room_id,'decision.proposed',{decisionId:x.id});return {...x,attachments:this.messageAttachments(message.id)};
  });}
  resultForChair(roomId,sessionId,body,sourceIds=[],attachmentIds=[]){const member=this.db.prepare("SELECT * FROM memberships WHERE room_id=? AND session_id=? AND role='chair' AND left_at IS NULL").get(roomId,sessionId);if(!member)throw Error('active dedicated chair required');return this.result({membership_id:member.id,session_id:sessionId},body,sourceIds,attachmentIds);}
  confirmDecision(roomId,decisionId){const r=this.db.prepare("UPDATE decisions SET status='confirmed' WHERE id=? AND room_id=? AND status='proposed'").run(decisionId,roomId);if(!r.changes)throw Error('proposed decision not found');this.event(roomId,'decision.confirmed',{decisionId});}
  participantModelState(sessionId,incarnation){const setting=this.db.prepare('SELECT * FROM session_model_settings WHERE session_id=?').get(sessionId),control=this.db.prepare('SELECT status,error,updated_at FROM session_controls WHERE session_id=?').get(sessionId);return {observed:setting?.incarnation===incarnation?JSON.parse(setting.observed_json):null,control:control||null};}
  writerBlocker(sessionId){
    if(!this.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='participant_dispatches'").get())return null;
    const hasReceipt=this.db.prepare('PRAGMA table_info(participant_dispatches)').all().some(column=>column.name==='receipt_json');
    const row=this.db.prepare(`SELECT d.id delivery_id,d.request_id,d.state,d.blocked_reason,m.room_id${hasReceipt?',p.receipt_json':''}
      FROM writers w JOIN deliveries d ON d.id=w.unresolved_delivery_id JOIN messages m ON m.id=d.message_id
      ${hasReceipt?'LEFT JOIN participant_dispatches p ON p.delivery_id=d.id':''} WHERE w.session_id=?`).get(sessionId);
    if(!row)return null;
    let correlation=null;try{correlation=JSON.parse(row.receipt_json||'null')?.correlation||null;}catch{}
    return {deliveryId:row.delivery_id,requestId:row.request_id,roomId:row.room_id,state:row.state,reason:row.blocked_reason||correlation||null,correlation};
  }
  memberCapabilities(member) {
    const capabilities=JSON.parse(member.capabilities||'{}');
    if(capabilities.transport!=='codex-direct' || (!member.read_only && member.automatic_input==null))return member.capabilities;
    const enabled=!member.read_only && member.automatic_input===1;
    return JSON.stringify({...capabilities,automaticInput:enabled,wake:enabled});
  }
  room(roomId) { const room=this.db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId); if(!room) throw new Error('room not found'); const messages=this.db.prepare('SELECT * FROM messages WHERE room_id=? ORDER BY created_at,rowid').all(roomId).map(message=>({...message,attachments:this.messageAttachments(message.id)})); const reactions=this.db.prepare(`SELECT r.message_id,r.actor,r.emoji,r.created_at,mship.session_id,mship.left_at,s.alias,s.avatar,s.provider FROM reactions r JOIN messages m ON m.id=r.message_id LEFT JOIN memberships mship ON mship.room_id=m.room_id AND mship.session_id=CASE WHEN r.actor LIKE 'session:%' THEN substr(r.actor,9) ELSE NULL END LEFT JOIN sessions s ON s.id=mship.session_id WHERE m.room_id=? ORDER BY r.created_at`).all(roomId).map(r=>({...r,actor_type:r.actor==='local-human'?'human':'agent',session_id:r.session_id||null,alias:r.alias||(r.actor==='local-human'?'사용자':r.actor),avatar:r.avatar||null,provider:r.provider||(r.actor==='local-human'?'human':null)})); return {...room,chair:this.chair(roomId)||null,chair_runs:this.db.prepare('SELECT * FROM chair_runs WHERE room_id=? ORDER BY created_at').all(roomId),members:this.db.prepare(`SELECT m.*,s.provider,s.host,s.native_id,s.cwd,s.profile,s.display_name,s.alias,s.avatar,b.mode,b.ownership,b.handle,b.incarnation,b.capabilities,b.policy_revision,b.verified_at,b.blocked_reason FROM memberships m JOIN sessions s ON s.id=m.session_id LEFT JOIN bindings b ON b.session_id=s.id AND b.active=1 WHERE m.room_id=?`).all(roomId).map(member=>({...member,effective_tool_approval:member.tool_approval==null||member.tool_approval==='room'?room.tool_approval:member.tool_approval,capabilities:this.memberCapabilities(member),modelSettings:this.participantModelState(member.session_id,member.incarnation),writerBlocker:this.writerBlocker(member.session_id)})),messages,deliveries:this.db.prepare('SELECT d.*,m.body,mb.session_id FROM deliveries d JOIN messages m ON m.id=d.message_id JOIN memberships mb ON mb.id=d.membership_id WHERE m.room_id=? ORDER BY d.created_at').all(roomId).map(d=>({...d,attachments:this.messageAttachments(d.message_id)})),reactions,decisions:this.db.prepare('SELECT d.*,group_concat(s.message_id) source_ids FROM decisions d LEFT JOIN sources s ON s.decision_id=d.id WHERE d.room_id=? GROUP BY d.id').all(roomId).map(d=>({...d,attachments:this.messageAttachments(this.db.prepare('SELECT id FROM messages WHERE decision_id=?').get(d.id)?.id||'')}))}; }
  setReaction(roomId,messageId,emoji,active,actor='local-human'){if(!REACTION_EMOJIS.includes(emoji))throw Error('unsupported reaction emoji');return this.tx(()=>{if(!this.db.prepare('SELECT 1 FROM messages WHERE id=? AND room_id=?').get(messageId,roomId))throw Error('message is outside this room');if(active!==true&&active!==false)throw Error('reaction active must be boolean');if(active)this.db.prepare('INSERT INTO reactions(message_id,actor,emoji,created_at) VALUES(?,?,?,?) ON CONFLICT(message_id,actor,emoji) DO NOTHING').run(messageId,actor,emoji,now());else this.db.prepare('DELETE FROM reactions WHERE message_id=? AND actor=? AND emoji=?').run(messageId,actor,emoji);return {messageId,emoji,active};});}
  react(registration,messageId,emoji,active){if(registration.read_only)throw Error('read-only membership is view-only');if(!this.db.prepare('SELECT 1 FROM memberships WHERE id=? AND room_id=? AND session_id=? AND left_at IS NULL AND read_only=0').get(registration.membership_id,registration.room_id,registration.session_id))throw Error('active writable membership required');return this.setReaction(registration.room_id,messageId,emoji,active,`session:${registration.session_id}`);}
  post({roomId,senderSessionId=null,body,attachmentIds=[],kind='post',requestKey=null,replyTo=null,targets=[],routingMode=null,expectedTurnId=null,allowArchivedReply=false,coordinator=false}) { if(!Array.isArray(attachmentIds))throw Error('invalid attachment IDs');body=typeof body==='string'&&body.trim()?requireText(body,'body'):attachmentIds.length?'첨부파일 공유':requireText(body,'body');if(!Array.isArray(targets)||targets.length>100)throw Error('targets must be at most 100 membership IDs');targets=[...new Set(targets)].sort(); if(!['post','notify','followup','steer'].includes(kind)) throw new Error('invalid message kind'); if(routingMode!==null&&!['auto','mentions','chair'].includes(routingMode))throw Error('invalid routing mode'); return this.tx(()=> { const room=this.db.prepare('SELECT * FROM rooms WHERE id=?').get(roomId);if(!room||(room.archived_at&&!allowArchivedReply))throw Error('room is archived or unavailable');if(room.paused_at&&['followup','steer'].includes(kind)&&!requestKey)throw Error('room is paused; new requests are stopped');if(kind==='steer'&&!expectedTurnId)throw Error('steer requires expectedTurnId');if(replyTo&&!this.db.prepare('SELECT 1 FROM messages WHERE id=? AND room_id=?').get(replyTo,roomId))throw Error('reply target is outside this room'); const payload={body,kind,replyTo,targets,expectedTurnId}; if(attachmentIds.length)payload.attachmentIds=attachmentIds;if(routingMode)payload.routingMode=routingMode; const hash=hashPayload(payload); if(requestKey){const old=this.db.prepare('SELECT * FROM messages WHERE room_id=? AND sender_session_id IS ? AND request_key=?').get(roomId,senderSessionId,requestKey);if(old){if(old.payload_hash!==hash) {const e=new Error('idempotency conflict');e.code='CONFLICT';throw e;} return this.snapshot(old.id);}}
    if(senderSessionId&&!this.db.prepare('SELECT 1 FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL').get(roomId,senderSessionId))throw Error('sender is outside this room');
    if(senderSessionId&&!replyTo){const offered=this.db.prepare('SELECT m.id FROM writers w JOIN deliveries d ON d.id=w.unresolved_delivery_id JOIN messages m ON m.id=d.message_id WHERE w.session_id=? AND m.room_id=?').get(senderSessionId,roomId);if(offered)replyTo=offered.id;}

    if(room.paused_at&&['followup','steer'].includes(kind))throw Error('room is paused; new requests are stopped');
    if(routingMode==='mentions'&&['followup','steer'].includes(kind)){
      if(mentionSpans(body,true).some(span=>!span.alias))throw Error('incomplete mention: choose an alias');
      const aliases=parseAliases(body);
      const activeMembers=this.db.prepare(`SELECT m.*,s.alias FROM memberships m JOIN sessions s ON s.id=m.session_id WHERE m.room_id=? AND m.left_at IS NULL`).all(roomId);
      if(aliases.length){
        targets=resolveMentionTargets(aliases,activeMembers,this.chair(roomId)?.session_id).map(m=>m.id).sort();
    }else targets=activeMembers.filter(m=>!m.read_only&&m.session_id!==this.chair(roomId)?.session_id).map(m=>m.id).sort();
    }
    if(routingMode==='chair'&&['followup','steer'].includes(kind)){
      const chairs=this.db.prepare(`SELECT m.* FROM memberships m WHERE m.room_id=? AND m.left_at IS NULL AND m.role='chair'`).all(roomId);
      if(chairs.length!==1)throw Error('exactly one active chair is required');
      if(chairs[0].read_only)throw Error('chair is read-only and cannot receive execution');
      targets=[chairs[0].id];
    }
    if(routingMode==='auto'&&['followup','steer'].includes(kind)){
      if(mentionSpans(body,true).some(span=>!span.alias))throw Error('incomplete mention: choose an alias');
      const activeMembers=this.db.prepare(`SELECT m.*,s.alias FROM memberships m JOIN sessions s ON s.id=m.session_id WHERE m.room_id=? AND m.left_at IS NULL`).all(roomId);
      const requireReadyDedicatedChair=()=>{const chair=this.chair(roomId),chairs=activeMembers.filter(m=>m.role==='chair');if(!chair||chair.status!=='ready'||!chair.session_id||chairs.length!==1||chairs[0].session_id!==chair.session_id||chairs[0].read_only)throw Error('a ready writable dedicated chair is required');if(this.db.prepare("SELECT 1 FROM deliveries WHERE membership_id=? AND state='unknown' LIMIT 1").get(chairs[0].id))throw Error('chair has an unknown pending delivery');return chairs[0];};
      const aliases=parseAliases(body);
      if(aliases.length){
        targets=resolveMentionTargets(aliases,activeMembers,this.chair(roomId)?.session_id).map(m=>m.id).sort();
        if(activeMembers.some(m=>m.role==='chair'&&targets.includes(m.id)))requireReadyDedicatedChair();
      }else{
        targets=[requireReadyDedicatedChair().id];
      }
    }
    if(['followup','steer'].includes(kind)&&!targets.length)throw Error('execution request needs recipients');
    if(senderSessionId&&['followup','steer'].includes(kind)){
      const parent=replyTo?this.dialogueLoop(replyTo):{round:0};
      if(parent.round+1>room.round_budget)throw Object.assign(Error('dialogue round budget reached'),{code:'LOOP_BUDGET'});
    }
    this.validateAttachments(roomId,attachmentIds,senderSessionId);const senderRole=senderSessionId?this.db.prepare('SELECT role FROM memberships WHERE room_id=? AND session_id=? AND left_at IS NULL').get(roomId,senderSessionId)?.role||null:null;const msg={id:id(),room_id:roomId,sender_session_id:senderSessionId,provenance:coordinator?'coordinator':senderSessionId?'registered_session':'user',body,kind,reply_to:replyTo,request_key:requestKey,payload_hash:hash,created_at:now(),sender_role:coordinator?'system':senderRole};this.db.prepare('INSERT INTO messages(id,room_id,sender_session_id,provenance,body,kind,reply_to,request_key,payload_hash,created_at,sender_role) VALUES(?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(msg));attachmentIds.forEach((attachmentId,ordinal)=>this.db.prepare('INSERT INTO message_attachments VALUES(?,?,?)').run(msg.id,attachmentId,ordinal));
    const memberships=targets.length?this.db.prepare(`SELECT * FROM memberships WHERE room_id=? AND id IN (${targets.map(()=>'?').join(',')}) AND left_at IS NULL`).all(roomId,...targets):[];
    if(memberships.length!==new Set(targets).size)throw new Error('each target must be an active membership in this room');
    if(['followup','steer'].includes(kind)){const count=(senderSessionId||coordinator)&&replyTo?this.loopBudget(roomId,replyTo).requestsUsed:0;if(!(coordinator&&/^agenda[:-]/.test(requestKey||''))&&count+memberships.length>room.request_budget)throw Object.assign(Error('dialogue request budget reached'),{code:'LOOP_BUDGET'});}
    for(const m of memberships){ const b=this.db.prepare('SELECT * FROM bindings WHERE session_id=? AND active=1 ORDER BY verified_at DESC LIMIT 1').get(m.session_id); let blocked=null; if(kind==='post'||kind==='notify') blocked=null; else if(m.read_only||!b?.verified_at||b.mode==='read_only') blocked='read-only or unverified binding'; else if(!JSON.parse(b.capabilities||'{}').followup) blocked='followup capability is not verified'; else if(kind==='steer' && !JSON.parse(b.capabilities||'{}').steer) blocked='steer capability is not verified'; const d={id:id(),message_id:msg.id,membership_id:m.id,request_id:id(),state:blocked?'blocked':'queued',kind,binding_id:b?.id||null,policy_revision:b?.policy_revision||null,expected_turn_id:expectedTurnId,outcome:'unknown',blocked_reason:blocked,created_at:now(),live_peer_eligible:Number(kind==='followup')};this.db.prepare('INSERT INTO deliveries(id,message_id,membership_id,request_id,state,kind,binding_id,policy_revision,expected_turn_id,outcome,blocked_reason,created_at,live_peer_eligible) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(d)); }
    this.event(roomId,'message.posted',{messageId:msg.id,deliveries:memberships.length});return this.snapshot(msg.id); }); }
  snapshot(messageId){const message=this.db.prepare('SELECT * FROM messages WHERE id=?').get(messageId);return {message:{...message,attachments:this.messageAttachments(messageId)},deliveries:this.db.prepare('SELECT * FROM deliveries WHERE message_id=?').all(messageId)};}
  claim(deliveryId) { return this.tx(()=> { const target=this.db.prepare("SELECT session_id FROM memberships WHERE id=(SELECT membership_id FROM deliveries WHERE id=?)").get(deliveryId);if(target&&this.db.prepare("SELECT 1 FROM session_controls WHERE session_id=?").get(target.session_id))throw Error("이 세션의 모델 설정 확인이 진행 중이거나 미확인이야."); const d=this.db.prepare('SELECT d.*,m.session_id,m.left_at,m.tool_approval AS member_tool_approval,r.tool_approval AS room_tool_approval,r.archived_at,r.paused_at FROM deliveries d JOIN memberships m ON m.id=d.membership_id JOIN messages x ON x.id=d.message_id JOIN rooms r ON r.id=x.room_id WHERE d.id=?').get(deliveryId); this.dispatchEligibility(deliveryId); if(!d||d.state!=='queued'||d.left_at||d.archived_at||d.paused_at) throw new Error('delivery is no longer eligible'); const w=this.db.prepare('SELECT * FROM writers WHERE session_id=?').get(d.session_id)||{session_id:d.session_id,fence:0,unresolved_delivery_id:null,lease_until:null}; if(w.unresolved_delivery_id) throw new Error('session has unresolved submission'); const fence=w.fence+1,toolApproval=d.tool_approval??(d.member_tool_approval==null||d.member_tool_approval==='room'?d.room_tool_approval:d.member_tool_approval); this.db.prepare('INSERT INTO writers(session_id,fence,unresolved_delivery_id,lease_until) VALUES(?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET fence=excluded.fence,unresolved_delivery_id=excluded.unresolved_delivery_id,lease_until=excluded.lease_until').run(d.session_id,fence,d.id,null); this.db.prepare("UPDATE deliveries SET state='claimed',tool_approval=?,blocked_reason=NULL,preflight_code=NULL,preflight_checked_at=NULL WHERE id=?").run(toolApproval,deliveryId); return {delivery:{...d,tool_approval:toolApproval},fence}; }); }
  reconnectNativeSession(sessionId,previousBindingId,verified) {
    return this.tx(()=>{
      const session=this.db.prepare('SELECT * FROM sessions WHERE id=?').get(sessionId),previous=this.db.prepare('SELECT * FROM bindings WHERE id=? AND session_id=? AND active=1').get(previousBindingId,sessionId);
      const caps=JSON.parse(previous?.capabilities||'{}'),fresh=verified?.capabilities;
      if(!session||!previous?.verified_at||previous.mode!=='live_attach'||previous.ownership!=='borrowed'||caps.transport!=='orca-native-chat'||!verified?.verified||verified.mode!=='live_attach'||verified.ownership!=='borrowed'||fresh?.transport!=='orca-native-chat'||!verified.handle||!verified.incarnation||!fresh.nativeChat?.runtimeId||identityKey(verified)!==identityKey({provider:session.provider,host:session.host,nativeId:session.native_id,cwd:session.cwd,profile:session.profile}))throw Error('native reconnect identity or active binding changed');
      if(this.db.prepare('SELECT 1 FROM writers WHERE session_id=? AND unresolved_delivery_id IS NOT NULL').get(sessionId)||this.db.prepare('SELECT 1 FROM session_controls WHERE session_id=?').get(sessionId)||this.db.prepare(`SELECT 1 FROM deliveries d JOIN memberships m ON m.id=d.membership_id WHERE m.session_id=? AND (d.state IN ('claimed','submitting','accepted','running','unknown') OR (d.state='queued' AND (EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=d.id) OR EXISTS(SELECT 1 FROM participant_dispatches p WHERE p.delivery_id=d.id))))`).get(sessionId))throw Error('native reconnect requires reconciliation of the prior submission');
      const queued=this.db.prepare(`SELECT d.id,m.room_id FROM deliveries d JOIN memberships m ON m.id=d.membership_id JOIN rooms r ON r.id=m.room_id WHERE d.binding_id=? AND d.state='queued' AND m.left_at IS NULL AND m.read_only=0 AND r.archived_at IS NULL AND NOT EXISTS(SELECT 1 FROM attempts a WHERE a.delivery_id=d.id) AND NOT EXISTS(SELECT 1 FROM participant_dispatches p WHERE p.delivery_id=d.id)`).all(previousBindingId);
      const result=this.registerSession({...verified,policyRevision:previous.policy_revision,capabilities:{...caps,nativeChat:fresh.nativeChat}});
      if(result.session.id!==sessionId)throw Error('native reconnect must retain the original room session');
      for(const delivery of queued)this.rebindQueuedDelivery(delivery.room_id,delivery.id,result.binding.id);
      for(const room of this.db.prepare('SELECT DISTINCT room_id FROM memberships WHERE session_id=? AND left_at IS NULL').all(sessionId))this.event(room.room_id,'session.reconnected',{sessionId,previousBindingId,bindingId:result.binding.id,nativeId:session.native_id});
      return result;
    });
  }
  rebindQueuedDelivery(roomId,deliveryId,bindingId) {
    return this.tx(()=>{
      const d=this.db.prepare(`SELECT d.*,mb.session_id,mb.left_at,mb.read_only,r.archived_at FROM deliveries d
        JOIN messages m ON m.id=d.message_id JOIN memberships mb ON mb.id=d.membership_id JOIN rooms r ON r.id=m.room_id
        WHERE d.id=? AND m.room_id=?`).get(deliveryId,roomId);
      const b=d&&this.db.prepare('SELECT * FROM bindings WHERE id=? AND session_id=? AND active=1').get(bindingId,d.session_id);
      if(!d||d.state!=='queued'||d.left_at||d.read_only||d.archived_at||!b||!b.verified_at||b.mode!=='live_attach'||JSON.parse(b.capabilities||'{}').transport!=='orca-native-chat')throw Error('only an unsent request can confirm its current native binding');
      if(this.db.prepare('SELECT 1 FROM attempts WHERE delivery_id=?').get(deliveryId)||this.db.prepare('SELECT unresolved_delivery_id FROM writers WHERE session_id=?').get(d.session_id)?.unresolved_delivery_id)throw Error('a prior submission is unresolved; binding cannot be changed');
      if(d.binding_id!==b.id){this.db.prepare('UPDATE deliveries SET binding_id=?,policy_revision=?,blocked_reason=NULL WHERE id=?').run(b.id,b.policy_revision,deliveryId);this.event(roomId,'delivery.binding-confirmed',{deliveryId,requestId:d.request_id,previousBindingId:d.binding_id,bindingId:b.id});}
      return this.db.prepare('SELECT * FROM deliveries WHERE id=?').get(deliveryId);
    });
  }
  dispatchEligibility(deliveryId) {
    const d=this.db.prepare(`SELECT d.*,m.session_id,m.left_at,m.read_only,m.automatic_input,r.paused_at,r.archived_at
      FROM deliveries d JOIN memberships m ON m.id=d.membership_id JOIN messages x ON x.id=d.message_id
      JOIN rooms r ON r.id=x.room_id WHERE d.id=?`).get(deliveryId);
    if(!d||d.left_at||d.read_only||d.paused_at||d.archived_at)throw Error('delivery is no longer eligible');
    const binding=this.db.prepare('SELECT * FROM bindings WHERE session_id=? AND active=1').get(d.session_id);
    if(!binding||binding.id!==d.binding_id||binding.policy_revision!==d.policy_revision||!binding.verified_at||binding.mode==='read_only')throw Error('binding or policy changed; confirmation required');
    const caps=JSON.parse(binding.capabilities);
    if(!caps.followup)throw Error('followup capability unavailable');
    if(d.state==='queued'&&caps.transport==='codex-direct'&&!(d.automatic_input===null||d.automatic_input===undefined?caps.automaticInput:d.automatic_input))throw Error('automatic input disabled for this room');
    if(d.kind==='steer'&&(!caps.steer||!d.expected_turn_id||caps.currentTurnId!==d.expected_turn_id))throw Error('expected current turn is not verified');
    return d;
  }
  fence(deliveryId,fence) {
    return this.tx(()=>{
      const d=this.dispatchEligibility(deliveryId),w=this.db.prepare('SELECT * FROM writers WHERE session_id=?').get(d.session_id);
      if(d.state!=='claimed'||!w||w.fence!==fence||w.unresolved_delivery_id!==deliveryId)throw Error('writer fence is no longer valid');
      const a={id:id(),delivery_id:deliveryId,fence,request_id:d.request_id,state:'submitting',created_at:now(),submitted_at:null};
      this.db.prepare('INSERT INTO attempts VALUES(?,?,?,?,?,?,?)').run(...Object.values(a));
      this.db.prepare("UPDATE deliveries SET state='submitting' WHERE id=?").run(deliveryId);return a;
    });
  }
  evidence(attemptId,kind,source,reference=null) {
    return this.tx(()=>{
      const a=this.db.prepare('SELECT * FROM attempts WHERE id=?').get(attemptId);if(!a)throw Error('attempt not found');
      const prior=this.db.prepare('SELECT * FROM evidence WHERE attempt_id=? AND kind=? AND source=? AND reference IS ?').get(attemptId,kind,source,reference);
      const d=this.db.prepare('SELECT d.*,m.session_id FROM deliveries d JOIN memberships m ON m.id=d.membership_id WHERE d.id=?').get(a.delivery_id);
      if(!['host_receipt','turn_started','reply'].includes(kind))throw Error('unknown evidence kind');
      if(d.state==='completed')return {duplicate:true};
      const w=this.db.prepare('SELECT * FROM writers WHERE session_id=?').get(d.session_id);
      if(!w||w.fence!==a.fence||w.unresolved_delivery_id!==d.id||!['submitting','accepted','running','unknown'].includes(d.state))throw Error('stale attempt evidence');
      const e={id:id(),attempt_id:attemptId,kind,source,reference,created_at:now()};
      if(!prior)this.db.prepare('INSERT INTO evidence VALUES(?,?,?,?,?,?)').run(...Object.values(e));
      const state=kind==='reply'?'completed':kind==='turn_started'?'running':d.state==='running'?'running':'accepted';
      this.db.prepare("UPDATE deliveries SET state=?,blocked_reason=CASE WHEN ? IN ('completed','running','accepted') THEN NULL ELSE blocked_reason END WHERE id=?").run(state,state,d.id);
      if(state==='completed')this.db.prepare('UPDATE writers SET unresolved_delivery_id=NULL WHERE session_id=? AND fence=? AND unresolved_delivery_id=?').run(d.session_id,a.fence,d.id);
      return e;
    });
  }
}
