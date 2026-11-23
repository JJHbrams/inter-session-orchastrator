import {spawn as nodeSpawn} from 'node:child_process';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import {verifyClaudeTranscript} from './direct-session.js';
import {claudeAutoPermissionPolicy} from './permission-policy.js';

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
export const isClaudeCreate=id=>typeof id==='string'&&uuid.test(id);
const readinessPrompt='Initialize this Session Rooms conversation. Do not use tools; reply with a brief readiness confirmation.';
const suppliedPrompt=input=>typeof input.initialPrompt==='string'&&input.initialPrompt.trim()!==''?input.initialPrompt:null;

// A UUID and a transcript file alone do not prove that this particular create request.
// The shared verifier requires one strict native identity and its first human text.
export const verifyClaudeInitialPrompt=({nativeId,cwd,prompt,configDirectory})=>
  verifyClaudeTranscript({nativeId,cwd,initialPrompt:prompt},configDirectory);

export function createClaudeSessionLauncher({
  command=process.env.CLAUDE_SESSION_COMMAND||(process.platform==='win32'?join(homedir(),'.local','bin','claude.exe'):'claude'),
  configDirectory=process.env.CLAUDE_CONFIG_DIR||join(homedir(),'.claude'),
  spawnProcess=nodeSpawn, verify=async()=>null,
  verifyInitialPrompt=verifyClaudeInitialPrompt, permissionPolicy=claudeAutoPermissionPolicy, startupTimeoutMs=120000
}={}) {
  const running=new Map();
  const observe=async input=>{
    if(input.provider!=='claude'||!isClaudeCreate(input.operationId)||(input.handle&&input.handle!==input.operationId))return null;
    const binding=await verify({provider:'claude',nativeId:input.operationId,cwd:input.cwd,host:'claude/local',profile:'default'});
    if(!binding?.verified||binding.provider!=='claude'||binding.nativeId!==input.operationId||
       binding.handle!==input.operationId||binding.cwd!==input.cwd||binding.host!=='claude/local'||
       binding.mode!=='resume'||binding.capabilities?.transport!=='claude-direct'||
       binding.capabilities?.automaticInput!==true||binding.capabilities?.followup!==true)return null;
    const prompt=suppliedPrompt(input);
    if(prompt!==null&&!await verifyInitialPrompt({nativeId:input.operationId,cwd:input.cwd,prompt,configDirectory}))return null;
    return {...binding,ownership:'owned'};
  };
  async function launch(input){
    if(input.provider!=='claude'||!isClaudeCreate(input.operationId))throw Error('invalid Claude creation operation ID');
    if(running.has(input.operationId))return running.get(input.operationId);
    const task=(async()=>{
      const nativeId=input.operationId;
      input.onCreated?.(nativeId);
      let child, timer;
      try {
        const prompt=suppliedPrompt(input),args=['--print','--session-id',nativeId];
        // Empty creation keeps the old, tool-free readiness turn.  A supplied first
        // user turn starts under Claude's native policy; only the room's explicit
        // decline rejects new approval requests without disabling allowed tools.
        // Do not synthesize approvals here.
        if(prompt===null)args.push('--tools','');
        if(input.model)args.push('--model',input.model);
        if(input.effort)args.push('--effort',input.effort);
        const policy=input.toolApproval==='auto'?await permissionPolicy({configDirectory,cwd:input.cwd}):null;
        if(input.toolApproval==='auto'&&policy?.allowAuto===true)args.push('--permission-mode','auto');
        if(prompt!==null&&input.toolApproval==='decline')args.push('--permission-prompts','none');
        // The positional prompt follows every option behind the CLI's supported
        // end-of-options delimiter so user text such as "--help" is never parsed
        // as a Claude flag.
        args.push('--',prompt??readinessPrompt);
        child=spawnProcess(command,args,{cwd:input.cwd,windowsHide:true,shell:false,stdio:['ignore','ignore','ignore']});
        const exit=new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',(code,signal)=>resolve({code,signal}));});
        timer=setTimeout(()=>{try{child.kill()}catch{}},startupTimeoutMs);
        const result=await exit;
        if(result.code===0)return reconcile({...input,handle:nativeId});
        if(Number.isInteger(result.code))return {status:'failed',error:`Claude가 대화를 초기화하지 못했어요. 종료 코드 ${result.code}.`};
        return {status:'pending',nativeId,handle:nativeId,error:'Claude의 시작 결과를 아직 확인하지 못했어요. 원래 대화 ID로 다시 확인해요.'};
      } catch(error) {
        if(error?.code==='ENOENT')return {status:'failed',error:'Claude CLI 실행 파일을 찾을 수 없어요.'};
        return {status:'pending',nativeId,handle:nativeId,error:'Claude의 시작 결과를 아직 확인하지 못했어요. 원래 대화 ID로 다시 확인해요.'};
      } finally {clearTimeout(timer)}
    })();
    running.set(input.operationId,task);try{return await task}finally{running.delete(input.operationId)}
  }
  async function reconcile(input){
    const binding=await observe(input);
    return binding?{status:'ready',nativeId:binding.nativeId,handle:binding.handle,binding}:{status:'pending',handle:input.handle||input.operationId,error:'Claude 기록에 해당 대화 ID와 작업 폴더가 나타나는지 확인 중이에요.'};
  }
  return {createOperationId:()=>randomUUID(),launch,reconcile,observe};
}
