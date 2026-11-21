import {createHash} from 'node:crypto';

// This is an operator grant for one active delivery. Only inspect the exact request
// that will run; explanatory text can change between two otherwise identical calls.
export function repeatedApproval(request, owner) {
  const {toolName,input,operationId,requestId}=request;
  if (!operationId || !requestId || !owner?.sessionId || !owner.roomId || !input) return null;
  const match = toolName === 'Bash' || toolName === 'Codex 명령' ? '명령' : toolName === 'Read' ? '파일 읽기' : null;
  if (!match || (match === '명령' && typeof input.command !== 'string') ||
      (match === '파일 읽기' && typeof input.file_path !== 'string')) return null;
  const fields=Object.entries(input).filter(([key])=>!['description','reason'].includes(key)).sort(([a],[b])=>a.localeCompare(b));
  const key=createHash('sha256').update(JSON.stringify([owner.roomId,owner.sessionId,owner.cwd,operationId,requestId,toolName,fields])).digest('hex');
  return {key,label:`이번 요청에서 같은 ${match} 허용`};
}
