import {createHash} from 'node:crypto';

// This is an operator grant for one active delivery. Only inspect the exact request
// that will run; explanatory text can change between two otherwise identical calls.
export function repeatedApproval(request, owner) {
  const {toolName,input,operationId,requestId}=request;
  if (!operationId || !requestId || !owner?.sessionId || !owner.roomId || !input) return null;
  const match = toolName === 'Bash' || toolName === 'PowerShell' || toolName === 'Codex 명령' ? '명령' : toolName === 'Read' ? '파일 읽기' : null;
  if (!match || (match === '명령' && typeof input.command !== 'string') ||
      (match === '파일 읽기' && typeof input.file_path !== 'string')) return null;
  const fields=Object.entries(input).filter(([key])=>!['description','reason'].includes(key)).sort(([a],[b])=>a.localeCompare(b));
  const key=createHash('sha256').update(JSON.stringify([owner.roomId,owner.sessionId,owner.cwd,operationId,requestId,toolName,fields])).digest('hex');
  return {key,label:`이번 요청에서 같은 ${match} 허용`};
}

// Claude Code may offer a ready-made permission update with a can_use_tool
// request.  We never manufacture one: accepting this option means echoing one
// exact suggestion for the exact command that is currently waiting.
export function nativePermissionSuggestion(request) {
  if (request?.provider !== 'claude' || !['Bash','PowerShell'].includes(request.toolName) ||
      typeof request.input?.command !== 'string') return null;
  const command=request.input.command;
  // Rules are interpreted by provider-specific command dialects.  Keep this
  // opt-in feature to literal single commands; suggestions using wildcards,
  // expansions, chaining, redirection, or pipelines remain one-time prompts.
  if (!command.trim() || command.length>500 || /[*?`$%|;&<>\r\n]/.test(command)) return null;
  const suggestions=request.permissionSuggestions;
  if (!Array.isArray(suggestions)) return null;
  for (const update of suggestions) {
    if (!update || typeof update !== 'object' || Array.isArray(update) ||
        Object.keys(update).some(key=>!['type','behavior','destination','rules'].includes(key)) ||
        update.type !== 'addRules' || update.behavior !== 'allow' ||
        !['session','localSettings'].includes(update.destination) ||
        !Array.isArray(update.rules) || update.rules.length !== 1) continue;
    const [rule]=update.rules;
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
        Object.keys(rule).some(key=>!['toolName','ruleContent'].includes(key)) ||
        rule.toolName !== request.toolName || rule.ruleContent !== request.input.command) continue;
    const destination={session:'이번 Claude 실행',localSettings:'.claude/settings.local.json'}[update.destination];
    return {update,toolName:rule.toolName,ruleContent:rule.ruleContent,destination,
      label:`${rule.toolName}(${rule.ruleContent}) · ${destination}`};
  }
  return null;
}
