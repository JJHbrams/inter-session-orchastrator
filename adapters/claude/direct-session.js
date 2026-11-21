import {writeAtomicJson} from './atomic-file.js';
import {createHash, randomUUID} from 'node:crypto';
import {open, readFile, readdir, stat, mkdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {join, resolve, isAbsolute} from 'node:path';
import {spawn} from 'node:child_process';
import {ClaudeSessionLease, createProcessInspector} from './session-lease.js';
import {createDreyPeerTransport} from './drey-peer.js';

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const hash = value => createHash('sha256').update(value).digest('hex');
const normalize = value => String(value || '').replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase();
const nativeId = value => value?.nativeId || value?.native_id;
const fail = (reasonCode, reason = reasonCode, extra = {}) => ({ok:false, reasonCode, reason, ...extra});
const reasons = {
  native_session_busy:'원래 Claude 세션이 다른 프로세스에서 열려 있어. 기존 실행이 끝나면 같은 대화로 이어갈게.',
  native_owner_unverified:'Claude 세션 소유권을 확인하지 못해. 기존 작업을 보호하려고 새 실행을 보류했어.',
  session_lease_held:'같은 Claude 세션의 실행 또는 미확인 요청이 있어. 중복 실행 없이 결과를 기다리고 있어.',
  identity_changed:'원래 Claude 세션 ID와 작업 폴더를 확인하지 못했어.',
  journal_result_unknown:'이 Claude 요청의 실행 결과가 아직 확인되지 않았어. 같은 작업을 다시 보내지 않아.'
};
const refusal = (code, extra={}) => fail(code, reasons[code] || code, extra);
const predatesProcess = (info, actual) => {
  if (!info || !actual) return false;
  let started = actual.startMs;
  if (started == null && process.platform === 'win32' && /^[0-9]{17,20}$/.test(String(actual.start || ''))) {
    started = Number((BigInt(actual.start) - 116444736000000000n) / 10000n);
  }
  return Number.isFinite(started) && info.mtimeMs + 2000 < started;
};
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));
const atomicJson = writeAtomicJson;
const delay = ms => new Promise(done => setTimeout(done, ms));
const core = ['transport','requestId','operationId','nativeId','cwd','payloadFingerprint','leaseToken'];
const matchesReceipt = (left,right) => core.every(key => typeof left?.[key] === 'string' && left[key] === right?.[key]);

/** Only reads existing transcripts. A directory name or a caller-supplied UUID is not verification. */
export async function verifyClaudeTranscript(input, configDirectory) {
  const projects = join(configDirectory, 'projects');
  let directories;
  try { directories = await readdir(projects, {withFileTypes:true}); } catch { return false; }
  let found = 0;
  for (const directory of directories) {
    if (!directory.isDirectory()) continue;
    const path = join(projects, directory.name, input.nativeId + '.jsonl');
    let file;
    try {
      const info = await stat(path);
      if (!info.isFile()) continue;
      file = await open(path, 'r');
      const buffer = Buffer.alloc(Math.min(info.size, 2_000_000));
      const read = await file.read(buffer, 0, buffer.length, 0);
      const lines = buffer.subarray(0,read.bytesRead).toString('utf8').split('\n');
      if (info.size > buffer.length) lines.pop();
      let verified = false;
      for (const line of lines) {
        let row; try { row = JSON.parse(line); } catch { continue; }
        const id = row.sessionId || row.session_id;
        if (id === input.nativeId && typeof row.cwd === 'string' && normalize(row.cwd) === normalize(input.cwd)) {
          verified = true; break;
        }
      }
      if (verified) found++;
    } catch (error) {
      if (error.code !== 'ENOENT') return false;
    } finally { await file?.close(); }
  }
  return found === 1;
}

/** Native Claude metadata only; never reads peer .key files or calls an Orca service. */
export function createClaudeOwnershipGuard({configDirectory, processInspector}) {
  const registryDirectory = join(configDirectory, 'sessions');
  const uncertain = (diagnosticCode,reason) => fail('native_owner_unverified',reason,{diagnosticCode});
  const probeFailed = error => error?.killed || error?.code==='ETIMEDOUT' ?
    uncertain('owner_probe_timeout','Claude 프로세스 확인 시간이 초과됐어. 요청은 전송 전 대기 중이야.') :
    uncertain('owner_probe_unavailable','Claude 프로세스의 시작 시각을 조회할 수 없어. 소유권을 확인하면 전달할게.');
  async function rows() {
    const entries = await readdir(registryDirectory, {withFileTypes:true});
    return entries.filter(entry => entry.isFile() && /^\d+\.json$/.test(entry.name));
  }
  async function ownRegistration(pid) {
    try {
      const row = await readJson(join(registryDirectory, Number(pid) + '.json'));
      if (Number(row.pid) !== Number(pid)) return null;
      return row;
    } catch { return null; }
  }
  async function check(input, own=null) {
    let entries;
    try { entries = await rows(); } catch { return uncertain('owner_registry_unavailable','Claude의 실행 세션 목록을 열 수 없어. 다음 검사까지 전송을 기다려.'); }
    let externalOwner = null;
    for (const entry of entries) {
      const pid = Number(entry.name.slice(0,-5));
      let row, info;
      try {
        info = await stat(join(registryDirectory,entry.name));
        if (info.size > 131072) throw Error('registry record too large');
        row = await readJson(join(registryDirectory,entry.name));
      } catch { row=null; }
      if (!row || Number(row.pid) !== pid || typeof row.sessionId !== 'string' || !row.sessionId) {
        try {
          const actual=await processInspector.inspect(pid);
          if(actual && !predatesProcess(info,actual))
            return uncertain('owner_registry_record_invalid','실행 중인 Claude 세션의 등록 정보를 읽을 수 없어. 어느 대화인지 확인될 때까지 기다려.');
        } catch(error) { return probeFailed(error); }
        continue;
      }
      if (row.sessionId.toLowerCase() !== input.nativeId.toLowerCase()) continue;
      let actual;
      try { actual = await processInspector.inspect(pid); } catch(error) { return probeFailed(error); }
      if (!actual) continue;
      if (!row.procStart || !actual.start) return uncertain('owner_start_missing','원래 Claude 세션과 프로세스의 시작 시각을 대조할 수 없어.');
      // Stale PID reuse is not the recorded owner. Never decide this from process name.
      if (String(row.procStart) !== String(actual.start)) continue;
      if (own && own.pid === pid && String(own.start) === String(actual.start) &&
          normalize(row.cwd) === normalize(input.cwd)) continue;
      if (externalOwner) return uncertain('owner_ambiguous','같은 Claude 대화에 실행 중인 소유자가 둘 이상이어서 전달을 기다려.');
      externalOwner = {pid, start:String(actual.start), status:row.status || 'unknown'};
    }
    if(!externalOwner)return {ok:true};
    if(externalOwner.status==='busy')
      return fail('native_session_busy','원래 Claude 대화가 작업 중이야. 요청은 대기열에 있고, 현재 작업이 끝나면 다시 확인해.',{owner:externalOwner,diagnosticCode:'owner_busy'});
    return refusal('native_session_busy', {owner:externalOwner,diagnosticCode:'owner_open'});
  }
  return {check, ownRegistration};
}

export function createClaudeSessionAdapter({
  command = process.env.CLAUDE_SESSION_COMMAND || (process.platform === 'win32' ? join(homedir(),'.local','bin','claude.exe') : 'claude'),
  configDirectory = process.env.CLAUDE_CONFIG_DIR || join(homedir(),'.claude'),
  spawnProcess = spawn,
  processInspector = createProcessInspector(),
  lease = null,
  journalRoot = null,
  catalog = null,
  ownershipGuard = null,
  dreyPeerTransport = null,
  requestPermission = null,
  environment = process.env,
  startupTimeoutMs = 20000,
  pollIntervalMs = 100,
  maxLineBytes = 4_000_000,
  maxReplyBytes = 2_000_000
} = {}) {
  configDirectory = resolve(configDirectory);
  journalRoot = resolve(journalRoot || join(configDirectory,'session-rooms-journal'));
  const leases = lease || new ClaudeSessionLease({configDirectory,processInspector});
  const guard = ownershipGuard || createClaudeOwnershipGuard({configDirectory,processInspector});
  const dreyPeer = dreyPeerTransport || createDreyPeerTransport({configDirectory});
  const jobs = new Map();
  const journalPath = operation => {
    if (!uuid.test(operation || '')) throw Error('invalid direct operation ID');
    return join(journalRoot,operation + '.json');
  };
  const bindingFor = input => ({
    provider:'claude', nativeId:input.nativeId, cwd:input.cwd,
    host:input.host || 'claude/local', profile:input.profile || 'default',
    mode:'resume', ownership:'borrowed', handle:input.nativeId,
    incarnation:'claude-direct:' + hash(input.nativeId.toLowerCase() + '\0' + normalize(input.cwd) + '\0' + configDirectory),
    verified:true,
    capabilities:{transport:'claude-direct',automaticInput:true,followup:true,steer:false,rawInspect:false,mcpPull:false}
  });
  const identity = (binding, session) => binding?.provider === 'claude' && session?.provider === 'claude' &&
    nativeId(binding) === nativeId(session) && normalize(binding.cwd) === normalize(session.cwd);
  async function verify(input) {
    const id = nativeId(input);
    if (input?.provider !== 'claude' || !uuid.test(id || '') || typeof input.cwd !== 'string' ||
        !isAbsolute(input.cwd) || (input.profile && input.profile !== 'default')) return refusal('identity_changed');
    const value = {...input,nativeId:id};
    let valid;
    try {
      valid = catalog ? await catalog(value) : await verifyClaudeTranscript(value,configDirectory);
      if (!catalog && !(await stat(value.cwd)).isDirectory()) valid = false;
    } catch { valid = false; }
    return valid ? bindingFor(value) : refusal('identity_changed');
  }
  async function preflight(binding, session, {allowDreyPeer=false}={}) {
    if (!identity(binding,session)) return refusal('identity_changed');
    const verified = await verify({...binding,nativeId:nativeId(binding)});
    if (!verified.verified || binding.handle !== verified.handle || binding.incarnation !== verified.incarnation)
      return refusal('identity_changed');
    try {
      const readiness = await guard.check(verified);
      const owner = readiness.owner;
      if (allowDreyPeer && readiness.reasonCode === 'native_session_busy' && owner?.status === 'idle') {
        const peer = await dreyPeer.prepare(verified,owner);
        if (peer.ok) return {ok:true,peerPlan:peer.plan,peerOwner:owner};
        return fail('native_session_busy',peer.reason||'열린 Drey 대화와의 연결을 확인하고 있어.',{owner,diagnosticCode:peer.reasonCode||'peer_unverified'});
      }
      return readiness;
    } catch { return refusal('native_owner_unverified'); }
  }

  async function observeDreyPeer(journal, prompt) {
    const {receipt,peerPlan} = journal;
    let reply = journal.status === 'completed' ? journal.reply : null;
    if (!reply) {
      const result = await dreyPeer.observe(peerPlan,prompt,receipt.operationId);
      if (result.stage === 'turn_started') return {ok:true,stage:'turn_started',receipt};
      if (result.stage !== 'reply') {
        return fail('drey_reply_unconfirmed',
          result.reason || journal.submissionNote || '원래 Drey 대화에서 이 요청의 수신 및 응답 기록을 확인하고 있어.',
          {receipt,stage:'unknown'});
      }
      reply = result.reply;
      if (reply?.turnId !== receipt.operationId || !reply.body?.trim()) {
        return refusal('journal_result_unknown',{receipt,stage:'unknown'});
      }
      await atomicJson(journalPath(receipt.operationId),{
        ...journal,status:'completed',confirmedSessionId:receipt.nativeId,reply,updatedAt:new Date().toISOString()
      });
    }
    await leases.reconcilePeer(receipt.nativeId.toLowerCase(),{
      token:receipt.leaseToken,operationId:receipt.operationId
    }).catch(()=>{});
    return {ok:true,stage:'reply',receipt,reply};
  }

  async function sendDreyPeer(peerPlan, prompt, receipt, held, onPrepared) {
    const filename = journalPath(receipt.operationId);
    const journal = {version:1,method:'drey-peer',status:'peer_pending',receipt,peerPlan,createdAt:new Date().toISOString()};
    const notWritten = async reason => {
      // Durably distinguish pre-input refusal from a possibly admitted operation.
      await atomicJson(filename,{...journal,status:'not_recorded',reason});
      const closed = await leases.update(held,{phase:'closed'});
      await leases.release(closed);
      return {ok:false,notRecorded:true,receipt,reason};
    };
    try {
      await mkdir(journalRoot,{recursive:true});
      await atomicJson(filename,journal);
      await onPrepared?.(receipt);
      held = await leases.update(held,{phase:'peer_pending',operationId:receipt.operationId});
    } catch {
      try {
        return await notWritten('Drey 요청을 쓰기 전에 준비가 중단됐어.');
      } catch {
        const closed = await leases.update(held,{phase:'closed'});
        await leases.release(closed);
        throw Error('Drey 요청의 준비 상태를 저장하지 못했어.');
      }
    }
    // A failure during or after pipe writing is observed only. Never call the resume path.
    const result = await dreyPeer.send(peerPlan,prompt,receipt.operationId);
    if (result.state === 'not_written') return notWritten(result.reason || 'Drey 입력 전 연결이 바뀌었어.');
    if (result.state === 'unknown' && result.reason) {
      journal.submissionNote = result.reason;
      await atomicJson(filename,journal);
    }
    return observeDreyPeer(journal,prompt);
  }

  async function readJournal(receipt, requestId, prompt, binding, session) {
    if (!identity(binding,session) || receipt?.transport !== 'claude-direct' ||
        receipt.requestId !== requestId || receipt.nativeId !== nativeId(session) ||
        normalize(receipt.cwd) !== normalize(session.cwd) || receipt.payloadFingerprint !== hash(prompt))
      return fail('direct_receipt_incomplete','원래 Claude 요청의 전송 근거를 확인하지 못했어.');
    let journal;
    try { journal = await readJson(journalPath(receipt.operationId)); }
    catch { return refusal('journal_result_unknown',{receipt}); }
    if (!matchesReceipt(receipt,journal.receipt)) return fail('direct_receipt_changed','Claude 전송 근거가 원래 요청과 달라.',{receipt});
    if (journal.method === 'drey-peer' && journal.status !== 'not_recorded') {
      return observeDreyPeer(journal,prompt);
    }
    if (journal.status === 'completed' && journal.closeCode === 0 && journal.confirmedSessionId === nativeId(session) &&
        journal.reply?.body?.trim()) {
      // A coordinator may die between saving the closed result and releasing its lease.
      // Reap only a proven completed operation whose recorded owner and child both exited.
      try {
        await leases.reconcileCompleted?.(nativeId(session).toLowerCase(),{
          token:receipt.leaseToken,operationId:receipt.operationId,child:journal.child
        });
      } catch {} // Unverifiable ownership remains held; never turn it into permission to resend.
      return {ok:true,stage:'reply',receipt:journal.receipt,reply:journal.reply};
    }
    if (journal.status === 'not_recorded') return {ok:false,notRecorded:true,receipt:journal.receipt,reason:journal.reason || 'Claude 입력 전에 실행이 중단됐어.'};
    if (['accepted','running'].includes(journal.status)) {
      const job = jobs.get(receipt.operationId);
      // The startup registry check ties this ChildProcess to the original request.
      // Only a restarted coordinator needs to probe the recorded PID again.
      if (job) {
        const verified = job.verifiedChild;
        if (!verified || !matchesReceipt(journal.receipt,job.receipt) ||
            verified.pid !== journal.child?.pid || verified.start !== journal.child?.start || !job.isLive()) {
          return refusal('journal_result_unknown',{receipt:journal.receipt,stage:'unknown'});
        }
        return {ok:true,stage:journal.status === 'running' ? 'turn_started' : 'input_accepted',receipt:journal.receipt};
      }
      let actual;
      try { actual = await processInspector.inspect(journal.child?.pid); } catch {}
      if (actual && String(actual.start) === String(journal.child?.start))
        return {ok:true,stage:journal.status === 'running' ? 'turn_started' : 'input_accepted',receipt:journal.receipt};
    }
    return refusal('journal_result_unknown',{receipt:journal.receipt,stage:'unknown'});
  }
  async function send(binding,session,prompt,requestId,{observeOnly=false,receipt=null,onPrepared=null,allowDreyPeer=false}={}) {
    if (observeOnly) return readJournal(receipt,requestId,prompt,binding,session);
    // A durable receipt can only be observed, never used as permission to create another process.
    if (receipt) return readJournal(receipt,requestId,prompt,binding,session);
    const ready = await preflight(binding,session,{allowDreyPeer});
    if (!ready.ok) return ready;
    let held;
    try { held = await leases.acquire(nativeId(binding).toLowerCase()); }
    catch { return refusal('native_owner_unverified'); }
    if (held.ok === false) return refusal('session_lease_held');
    const releaseBeforeSpawn = async () => {
      held = await leases.update(held,{phase:'closed'});
      await leases.release(held);
    };
    let checked;
    try { checked = await guard.check({...binding,nativeId:nativeId(binding)}); }
    catch { await releaseBeforeSpawn(); return refusal('native_owner_unverified'); }
    if (ready.peerPlan) {
      const owner = checked.owner;
      if (checked.reasonCode !== 'native_session_busy' || owner?.pid !== ready.peerOwner.pid ||
          owner?.start !== ready.peerOwner.start || owner?.status !== 'idle') {
        await releaseBeforeSpawn();
        return checked.ok ? refusal('native_owner_unverified') : checked;
      }
    } else if (!checked.ok) {
      await releaseBeforeSpawn();
      return checked;
    }
    const operationId = randomUUID();
    const prepared = {
      transport:'claude-direct',requestId,operationId,nativeId:nativeId(binding),cwd:binding.cwd,
      payloadFingerprint:hash(prompt),leaseToken:held.token
    };
    if (ready.peerPlan) return sendDreyPeer(ready.peerPlan,prompt,prepared,held,onPrepared);
    let journal = {version:1,status:'prepared',receipt:prepared,createdAt:new Date().toISOString()};
    let queue = Promise.resolve();
    const persist = patch => {
      journal = {...journal,...patch,updatedAt:new Date().toISOString()};
      const snapshot = structuredClone(journal);
      queue = queue.then(() => atomicJson(journalPath(operationId),snapshot));
      return queue;
    };
    let child, childIdentity, closed = false, closeCode = null, inputSent = false;
    let buffer = '', protocolError = null, finalResult = null, lastAssistant = '';
    let failedBeforeInput = null;
    const pendingPermissions = new Map();
    let inputClosed = false;
    const closeInput = () => {
      if (inputClosed) return;
      inputClosed = true;
      try { child?.stdin?.end(); } catch {}
    };
    const settledPermissionIds = new Set();
    const abortPermissions = controlId => {
      if (typeof controlId === 'string') {
        const pending = pendingPermissions.get(controlId);
        if (pending) pending.controller.abort();
        pendingPermissions.delete(controlId);
        settledPermissionIds.add(controlId);
        return;
      }
      for (const pending of pendingPermissions.values()) pending.controller.abort();
      pendingPermissions.clear();
    };
    let finishResolve;
    const finished = new Promise(done => { finishResolve = done; });
    let finalizing = false;
    const finalize = async () => {
      if (finalizing) return;
      finalizing = true;
      try {
        if (inputSent && closeCode === 0 && !protocolError && finalResult?.session_id === nativeId(binding) &&
            finalResult.subtype === 'success' && !finalResult.is_error) {
          const body = typeof finalResult.result === 'string' && finalResult.result.trim() ? finalResult.result.trim() : lastAssistant.trim();
          if (!body || Buffer.byteLength(body) > maxReplyBytes) throw Error('Claude 결과 본문을 확인하지 못했어.');
          const reply = {body,turnId:operationId,itemIds:[finalResult.uuid || operationId]};
          await persist({status:'completed',reply,closeCode,confirmedSessionId:finalResult.session_id});
        } else if (!inputSent) {
          await persist({status:'not_recorded',closeCode,reason:failedBeforeInput || protocolError || 'Claude 입력 전에 종료됐어.'});
        } else {
          await persist({status:'unknown',closeCode,reason:protocolError || 'Claude 결과 또는 정상 종료를 확인하지 못했어.'});
        }
        // An unknown result keeps its lease as a durable no-resend marker.
        if (journal.status !== 'unknown') {
          held = await leases.update(held,{phase:'closed'});
          await leases.release(held);
        }
      } catch {
        // Journal write failures cannot become permission to resend.
        try { await leases.update(held,{phase:'unknown'}); } catch {}
      } finally { abortPermissions(); closeInput(); jobs.delete(operationId); finishResolve(); }
    };
    const permissionResponse = (requestId, allowed, input, message='Permission denied by host.') => ({
      type:'control_response',
      response:{subtype:'success',request_id:requestId,response:allowed
        ? {behavior:'allow',updatedInput:input}
        : {behavior:'deny',message}}
    });
    const permissionDenial = value => value && typeof value === 'object' && value.approved === false &&
      typeof value.message === 'string' && value.message.trim()
      ? value.message : 'Permission denied by host.';
    const handlePermission = event => {
      const controlId = event?.request_id;
      const request = event?.request;
      if (typeof controlId !== 'string' || !request || pendingPermissions.has(controlId) || settledPermissionIds.has(controlId) || closed || finalResult) return;
      const controller = new AbortController();
      const pending = {controller};
      pendingPermissions.set(controlId,pending);
      const respond = (allowed, message) => {
        if (pendingPermissions.get(controlId) !== pending || closed || finalResult || inputClosed) return;
        pendingPermissions.delete(controlId);
        settledPermissionIds.add(controlId);
        try { child.stdin.write(JSON.stringify(permissionResponse(controlId,allowed,request.input,message))+'\n'); }
        catch { protocolError ||= 'Claude 권한 승인 응답을 전달하지 못했어.'; }
      };
      if (request?.subtype !== 'can_use_tool' || typeof request.tool_name !== 'string') {
        respond(false,'Unsupported permission request.');
        return;
      }
      Promise.resolve().then(()=>requestPermission?.({
        sessionId:nativeId(binding),operationId,requestId,controlId,
        toolName:request.tool_name,input:request.input,signal:controller.signal
      })).then(value=>respond(value === true,permissionDenial(value)),()=>respond(false,'Permission request failed or was unavailable.'));
    };
    const consume = line => {
      if (!line.trim()) return;
      let event;
      try { event = JSON.parse(line); } catch { protocolError ||= 'Claude stdout JSON을 확인하지 못했어.'; return; }
      if (event.session_id && event.session_id !== nativeId(binding)) {
        protocolError ||= 'Claude 응답의 세션 ID가 원래 대화와 달라.'; return;
      }
      if (event.type === 'assistant') {
        lastAssistant = (event.message?.content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
        if (inputSent) persist({status:'running'}).catch(() => { protocolError ||= 'Claude 실행 상태 저장 실패'; });
      }
      if (event.type === 'control_request') {
        if (event.request?.subtype === 'can_use_tool') handlePermission(event);
        else if (event.request?.subtype === 'control_cancel_request') abortPermissions(event.request_id);
      }
      if (event.type === 'control_cancel_request') abortPermissions(event.request_id);
      if (event.type === 'result') { finalResult = event; abortPermissions(); closeInput(); }
    };
    try {
      await mkdir(journalRoot,{recursive:true});
      await persist({});
      await onPrepared?.(prepared);
      // This intent is durable BEFORE spawn. A coordinator crash here is conservative unknown.
      held = await leases.update(held,{phase:'launching',operationId});
      await persist({status:'launching'});
      const env = {...environment,CLAUDE_CONFIG_DIR:configDirectory};
      delete env.CLAUDECODE;
      child = spawnProcess(command,[
        '--resume',nativeId(binding),'--print','--input-format','stream-json',
        '--output-format','stream-json','--verbose','--permission-prompts','host',
        '--permission-prompt-tool','stdio'
      ],{cwd:binding.cwd,env,windowsHide:true,shell:false,stdio:['pipe','pipe','pipe']});
      const job = {
        child, finished, receipt:structuredClone(prepared), verifiedChild:null,
        isLive:() => !closed && !protocolError && child.exitCode == null && child.signalCode == null && !child.killed
      };
      jobs.set(operationId,job);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data',chunk => {
        buffer += chunk;
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) { consume(buffer.slice(0,end)); buffer = buffer.slice(end+1); }
        if (Buffer.byteLength(buffer) > maxLineBytes) { buffer=''; protocolError ||= 'Claude stdout 줄 크기 한도 초과'; }
      });
      // Do not retain tool output, paths or credentials from stderr.
      child.stderr.on('data',() => {});
      child.stdin.on('error',() => { protocolError ||= 'Claude 입력 스트림이 끊겼어.'; });
      child.once('error',error => {
        failedBeforeInput = error.code || 'Claude 프로세스 시작 실패';
        protocolError ||= 'Claude 프로세스를 시작하지 못했어.';
      });
      child.once('close',code => {
        closed=true; closeCode=code; abortPermissions(); closeInput(); consume(buffer); buffer='';
        // Before-input close is finalized after the startup loop has recorded its outcome.
        if (inputSent) finalize();
      });
      const deadline = Date.now()+startupTimeoutMs;
      while (!closed && Date.now()<deadline) {
        if (!child.pid) { await delay(pollIntervalMs); continue; }
        let row;
        try { row = await guard.ownRegistration(child.pid); } catch {}
        if (row) {
          if (row.sessionId !== nativeId(binding) || normalize(row.cwd)!==normalize(binding.cwd)) {
            failedBeforeInput='Claude 시작 세션 ID 또는 폴더가 원래 대화와 달라.'; break;
          }
          try { childIdentity = await processInspector.inspect(child.pid); } catch {}
          if (childIdentity?.start && String(childIdentity.start) === String(row.procStart)) break;
          childIdentity=null;
        }
        await delay(pollIntervalMs);
      }
      if (!childIdentity || closed || failedBeforeInput) {
        failedBeforeInput ||= 'Claude 시작 신원 확인이 끝나지 않아 작업을 보내지 않았어.';
        closeInput(); // EOF only; never kill an external or pre-existing process.
        if (closed) await finalize();
        else {
          child.once('close',() => finalize());
          await persist({status:'not_recorded',reason:failedBeforeInput});
        }
        return {ok:false,notRecorded:true,reason:failedBeforeInput,receipt:prepared};
      }
      held = await leases.update(held,{phase:'running',childPid:childIdentity.pid,childStart:childIdentity.start});
      await persist({child:childIdentity});
      const again = await guard.check({...binding,nativeId:nativeId(binding)},childIdentity);
      if (!again.ok) {
        failedBeforeInput=again.reason; closeInput();
        if (closed) await finalize(); else child.once('close',() => finalize());
        await persist({status:'not_recorded',reason:failedBeforeInput});
        return {...again,notRecorded:true,receipt:prepared};
      }
      // Persist potential submission before writing: crash after this point is NEVER retried.
      job.verifiedChild = {pid:childIdentity.pid,start:childIdentity.start};
      await persist({status:'accepted'});
      inputSent=true;
      child.stdin.write(JSON.stringify({
        type:'user',session_id:nativeId(binding),uuid:requestId,parent_tool_use_id:null,
        message:{role:'user',content:[{type:'text',text:prompt}]}
      })+'\n');
      if (closed) await finalize();
      return {ok:true,stage:'input_accepted',receipt:prepared};
    } catch (error) {
      if (!child) {
        failedBeforeInput=error.code || 'Claude 입력 전 준비 실패'; closeCode=null; closed=true;
        await finalize();
        return {ok:false,notRecorded:true,reason:failedBeforeInput,receipt:prepared};
      }
      if (!inputSent) {
        failedBeforeInput=error.code || 'Claude 입력 전 준비 실패';
        closeInput();
        if (closed) await finalize(); else child.once('close',() => finalize());
        return {ok:false,notRecorded:true,reason:failedBeforeInput,receipt:prepared};
      }
      await persist({status:'unknown',reason:'Claude 입력 결과를 확인하지 못했어.'}).catch(()=>{});
      return {ok:false,stage:'unknown',receipt:prepared,reason:'Claude 입력 결과를 확인하지 못했어.'};
    }
  }
  return {verify,preflight,send,observe:(binding,session,prompt,requestId,options={})=>send(binding,session,prompt,requestId,{...options,observeOnly:true})};
}
