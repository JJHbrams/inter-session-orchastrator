import {randomUUID} from 'node:crypto';
import {validateWorkspace} from './workspace.js';
import {isCodexCreate} from '../../adapters/codex/session-create.js';
import {isClaudeCreate} from '../../adapters/claude/session-create.js';
const now=()=>new Date().toISOString(),providers=new Set(['codex','claude']);
const MAX_INITIAL_PROMPT=8000;
function fingerprint(input) {
  const fields=[input.provider,input.cwd,input.model||null,input.effort||null];
  // Keep the legacy shape for operations created before first prompts existed.
  if(input.toolApproval==='decline')fields.push('decline');
  if(input.initialPrompt!=null)fields.push({initialPrompt:input.initialPrompt});
  return JSON.stringify(fields);
}
function validateInitialPrompt(value) {
  if(value==null)return null;
  if(typeof value!=='string')throw Error('첫 프롬프트는 문자열이어야 해.');
  if(value.length>MAX_INITIAL_PROMPT)throw Error(`첫 프롬프트는 ${MAX_INITIAL_PROMPT}자 이하여야 해.`);
  if(value.includes('\0'))throw Error('첫 프롬프트에 사용할 수 없는 문자가 있어.');
  return value.trim()?value:null;
}
export class SessionCreationService {
  constructor(store,{launcher,observe=null}={}) {
    if(!store?.db||!launcher?.launch)throw Error('store and session launcher are required');
    this.store=store;
    this.launcher=launcher;
    this.observe=observe;
    this.inFlight=new Map();
    store.db.exec(`CREATE TABLE IF NOT EXISTS session_creations(
      id TEXT PRIMARY KEY,room_id TEXT NOT NULL REFERENCES rooms(id),request_key TEXT NOT NULL,request_fingerprint TEXT NOT NULL,
      provider TEXT NOT NULL,cwd TEXT NOT NULL,model TEXT,effort TEXT,initial_prompt TEXT,tool_approval TEXT NOT NULL DEFAULT 'room',
      operation_id TEXT NOT NULL UNIQUE,status TEXT NOT NULL,native_id TEXT,handle TEXT,session_id TEXT,membership_id TEXT,error TEXT,reviewer_restore TEXT,
      binding_json TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(room_id,request_key))`);
    const columns=new Set(store.db.prepare('PRAGMA table_info(session_creations)').all().map(col=>col.name));
    if(!columns.has('binding_json'))store.db.exec('ALTER TABLE session_creations ADD COLUMN binding_json TEXT');
    if(!columns.has('tool_approval'))store.db.exec("ALTER TABLE session_creations ADD COLUMN tool_approval TEXT NOT NULL DEFAULT 'room'");
    if(!columns.has('reviewer_restore'))store.db.exec('ALTER TABLE session_creations ADD COLUMN reviewer_restore TEXT');
    store.tx(()=>{const key='session-creation-tool-approval-room-default-v1';if(!store.db.prepare('SELECT 1 FROM room_policy_migrations WHERE key=?').get(key)){store.db.prepare("UPDATE session_creations SET tool_approval='room' WHERE tool_approval IS NULL OR tool_approval='inherit'").run();store.db.prepare('INSERT INTO room_policy_migrations(key) VALUES(?)').run(key);}});
    if(!columns.has('initial_prompt'))store.db.exec('ALTER TABLE session_creations ADD COLUMN initial_prompt TEXT');
  }
  _row(id){return this.store.db.prepare('SELECT * FROM session_creations WHERE id=?').get(id)}
  _shape(row){
    if(!row)return null;
    return {id:row.id,roomId:row.room_id,requestKey:row.request_key,provider:row.provider,cwd:row.cwd,
      model:row.model,effort:row.effort,initialPrompt:row.initial_prompt??null,toolApproval:row.tool_approval,
      operationId:row.operation_id,status:row.status,nativeId:row.native_id,handle:row.handle,sessionId:row.session_id,
      membershipId:row.membership_id,error:row.error,reviewerRestore:row.reviewer_restore??null,workspace:{cwd:row.cwd},binding:row.binding_json?JSON.parse(row.binding_json):null,
      createdAt:row.created_at,updatedAt:row.updated_at};
  }
  _validate(roomId,input){
    if(!this.store.db.prepare('SELECT 1 FROM rooms WHERE id=? AND archived_at IS NULL AND paused_at IS NULL').get(roomId))throw Error('room unavailable or paused');
    if(!providers.has(input.provider))throw Error('unsupported provider');
    if(typeof input.requestKey!=='string'||!input.requestKey.trim()||input.requestKey.length>200)throw Error('requestKey is required');
    if((input.model!=null&&typeof input.model!=='string')||(input.effort!=null&&typeof input.effort!=='string'))throw Error('invalid model settings');
    const initialPrompt=validateInitialPrompt(input.initialPrompt);
    if(input.toolApproval!==undefined&&!['room','inherit','auto','decline'].includes(input.toolApproval))throw Error('room, inherit, auto 또는 decline 승인 정책을 선택해줘.');
    return {...input,initialPrompt,toolApproval:input.toolApproval??'room',provider:input.provider,cwd:validateWorkspace(input.cwd),
      requestKey:input.requestKey.trim(),model:input.model||null,effort:input.effort||null};
  }
  create(roomId,input={}){const request=this._validate(roomId,input),hash=fingerprint(request);let inserted=false;const row=this.store.tx(()=>{const old=this.store.db.prepare('SELECT * FROM session_creations WHERE room_id=? AND request_key=?').get(roomId,request.requestKey);if(old){if(old.request_fingerprint!==hash||old.tool_approval!==request.toolApproval)throw Error('session creation idempotency conflict');return old}const made={id:randomUUID(),room_id:roomId,request_key:request.requestKey,request_fingerprint:hash,provider:request.provider,cwd:request.cwd,model:request.model,effort:request.effort,initial_prompt:request.initialPrompt,tool_approval:request.toolApproval,operation_id:this.launcher.createOperationId?.(request.provider)||`${Date.now()}-${randomUUID().replaceAll('-','')}`,status:'pending',native_id:null,handle:null,session_id:null,membership_id:null,error:null,reviewer_restore:null,binding_json:null,created_at:now(),updated_at:now()};this.store.db.prepare('INSERT INTO session_creations(id,room_id,request_key,request_fingerprint,provider,cwd,model,effort,initial_prompt,tool_approval,operation_id,status,native_id,handle,session_id,membership_id,error,reviewer_restore,binding_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(...Object.values(made));inserted=true;return made});return inserted?this._start(row.id):this.inFlight.get(row.id)||this._shape(row)}
  _start(id){if(this.inFlight.has(id))return this.inFlight.get(id);const task=this._launch(id).finally(()=>this.inFlight.delete(id));this.inFlight.set(id,task);return task}
  async _launch(id){
    const row=this._row(id);
    if(!row||row.status!=='pending'||row.native_id)return this._shape(row);
    const onCreated=handle=>{
      if(!this.store.db.prepare("UPDATE session_creations SET handle=?,updated_at=? WHERE id=? AND status='pending' AND (handle IS NULL OR handle=?)").run(handle,now(),id,handle).changes)throw Error('session creation identity changed');
    };
    const onReviewerPrepared=({threadId,reviewerRestore}={})=>this.store.tx(()=>{const saved=this._row(id);if(!saved||saved.status!=='pending'||(saved.handle&&saved.handle!==threadId)||typeof reviewerRestore!=='string')throw Error('session creation reviewer identity changed');this.store.db.prepare('UPDATE session_creations SET handle=COALESCE(handle,?),reviewer_restore=?,updated_at=? WHERE id=?').run(threadId,reviewerRestore,now(),id);});
    const onReviewerRestored=({threadId}={})=>this.store.tx(()=>{const saved=this._row(id);if(!saved||saved.status!=='pending'||saved.handle!==threadId)throw Error('session creation reviewer restore identity changed');this.store.db.prepare('UPDATE session_creations SET reviewer_restore=NULL,updated_at=? WHERE id=?').run(now(),id);});
    let result;
    try{ result=await this.launcher.launch({provider:row.provider,cwd:row.cwd,operationId:row.operation_id,model:row.model,effort:row.effort,initialPrompt:row.initial_prompt??null,toolApproval:this.store.effectiveToolApproval(row.room_id,row.tool_approval),pendingReviewerRestore:row.reviewer_restore?{threadId:row.handle,reviewerRestore:row.reviewer_restore}:null,onCreated,onReviewerPrepared,onReviewerRestored}); }
    catch(error){result={status:'unknown',error:error.message};}
    return this.store.tx(()=>this._apply(this._row(id),result));
  }
  _apply(row,result={}){if(!row||row.native_id)return this._shape(row);const stamp=now();if(result.handle&&!row.handle)this.store.db.prepare('UPDATE session_creations SET handle=?,updated_at=? WHERE id=?').run(result.handle,stamp,row.id);row=this._row(row.id);const room=this.store.db.prepare('SELECT 1 FROM rooms WHERE id=? AND archived_at IS NULL AND paused_at IS NULL').get(row.room_id);if(result.status==='ready'&&result.binding&&room){const b=result.binding;if(b.provider!==row.provider||b.nativeId!==result.nativeId||b.cwd!==row.cwd||b.handle!==row.handle||!this._matchesCreationRoute(row,b)||!b.incarnation||!b.verified)throw Error('verified native binding changed before registration');const registered=this.store.registerSession({...b,ownership:'owned',profile:b.profile||'default'}),membership=this.store.join(row.room_id,registered.session.id,false,{toolApproval:row.tool_approval});this.store.db.prepare("UPDATE session_creations SET status='ready',native_id=?,session_id=?,membership_id=?,binding_json=?,error=NULL,updated_at=? WHERE id=?").run(b.nativeId,registered.session.id,membership.id,JSON.stringify(b),stamp,row.id)}else if(result.status==='failed')this.store.db.prepare("UPDATE session_creations SET status='failed',error=?,updated_at=? WHERE id=?").run(String(result.error||'Session creation was declined').slice(0,500),stamp,row.id);else this.store.db.prepare("UPDATE session_creations SET status='pending',error=?,updated_at=? WHERE id=?").run(!room&&result.status==='ready'?'room unavailable or paused before session join':result.error?String(result.error).slice(0,500):null,stamp,row.id);return this._shape(this._row(row.id))}
  _matchesCreationRoute(row,binding){
    if(isCodexCreate(row.operation_id)){
      return row.provider==='codex' && binding.host==='codex/local' && binding.mode==='resume' &&
        binding.capabilities?.transport==='codex-direct' && binding.nativeId===binding.handle;
    }
    if(isClaudeCreate(row.operation_id))return row.provider==='claude'&&binding.host==='claude/local'&&binding.mode==='resume'&&binding.capabilities?.transport==='claude-direct'&&binding.nativeId===binding.handle;
    return binding.host==='orca/local' && binding.mode==='live_attach';
  }
  reconcile(roomId,id){const row=this.store.db.prepare('SELECT * FROM session_creations WHERE id=? AND room_id=?').get(id,roomId);if(!row)throw Error('session creation not found');if(row.status!=='pending')return this._shape(row);if(this.inFlight.has(id))return this.inFlight.get(id);const onReviewerRestored=({threadId}={})=>this.store.tx(()=>{const saved=this._row(id);if(!saved||saved.status!=='pending'||saved.handle!==threadId)throw Error('session creation reviewer restore identity changed');this.store.db.prepare('UPDATE session_creations SET reviewer_restore=NULL,updated_at=? WHERE id=?').run(now(),id);});const task=(async()=>{let result;try{result=await this.launcher.reconcile?.({operationId:row.operation_id,provider:row.provider,cwd:row.cwd,handle:row.handle,model:row.model,effort:row.effort,initialPrompt:row.initial_prompt??null,toolApproval:this.store.effectiveToolApproval(row.room_id,row.tool_approval),pendingReviewerRestore:row.reviewer_restore?{threadId:row.handle,reviewerRestore:row.reviewer_restore}:null,onReviewerRestored,observe:this.observe})||{status:'pending'}}catch(error){result={status:'pending',error:error.message}}return this.store.tx(()=>this._apply(this._row(row.id),result))})().finally(()=>this.inFlight.delete(id));this.inFlight.set(id,task);return task}
  observePending(roomId,id) {
    const row=this.store.db.prepare('SELECT * FROM session_creations WHERE id=? AND room_id=?').get(id,roomId);
    if(!row||row.status!=='pending'||!row.handle)return Promise.resolve(this._shape(row));
    if(this.inFlight.has(id))return this.inFlight.get(id);
    // Native first-turn reconciliation reads the existing conversation and preserves terminal failures.
    // Older Orca operations have a separate observe-only path for background polling.
    if(row.initial_prompt&&this.launcher.reconcile&&(isCodexCreate(row.operation_id)||isClaudeCreate(row.operation_id))){
      return this.reconcile(roomId,id);
    }
    if(typeof this.observe!=='function')return Promise.resolve(this._shape(row));
    const task=(async()=>{
      try{
        const binding=await this.observe({provider:row.provider,cwd:row.cwd,handle:row.handle,operationId:row.operation_id,initialPrompt:row.initial_prompt});
        return binding?this.store.tx(()=>this._apply(this._row(id),{status:'ready',nativeId:binding.nativeId,handle:binding.handle,binding})):this._shape(this._row(id));
      }catch{return this._shape(this._row(id));}
    })().finally(()=>this.inFlight.delete(id));
    this.inFlight.set(id,task);
    return task;
  }
  get(roomId,id){return this._shape(this.store.db.prepare('SELECT * FROM session_creations WHERE id=? AND room_id=?').get(id,roomId))}
  forRoom(roomId){return this.store.db.prepare('SELECT * FROM session_creations WHERE room_id=? ORDER BY created_at DESC').all(roomId).map(row=>this._shape(row))}
}
