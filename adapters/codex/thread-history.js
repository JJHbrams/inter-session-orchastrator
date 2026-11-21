import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {defaultCodexHome} from './thread-identity.js';

// Native history is an observation source only. Absence never authorizes a second submit.
export function findCodexTurn({threadId,clientUserMessageId,prompt,firstOnly=false}, {codexHome=defaultCodexHome()}={}) {
  const unknown = {status:'unknown'};
  if (!threadId || !clientUserMessageId || typeof prompt !== 'string' || !prompt) return unknown;
  let db;
  try {
    db = new DatabaseSync(join(codexHome,'thread_history_1.sqlite'),{readOnly:true});
    const matches = db.prepare(`SELECT u.turn_id,u.item_id,u.item_json,t.status,t.final_agent_item_id,
      a.item_json AS answer,
      (SELECT count(*) FROM thread_items x WHERE x.thread_id=u.thread_id AND x.turn_id=u.turn_id AND x.item_type='userMessage') AS users,
      CASE WHEN ? THEN EXISTS(SELECT 1 FROM thread_items x WHERE x.thread_id=u.thread_id AND x.item_type='userMessage'
        AND (x.rollout_ordinal,x.rowid)<(u.rollout_ordinal,u.rowid)) ELSE 0 END AS prior_users
      FROM thread_items u JOIN thread_turns t ON t.thread_id=u.thread_id AND t.turn_id=u.turn_id
      LEFT JOIN thread_items a ON a.thread_id=t.thread_id AND a.turn_id=t.turn_id
        AND a.item_id=t.final_agent_item_id AND a.item_type='agentMessage' AND a.rollout_ordinal>u.rollout_ordinal
      WHERE u.thread_id=? AND u.item_type='userMessage' AND json_extract(u.item_json,'$.clientId')=? LIMIT 2`).all(firstOnly?1:0,threadId,clientUserMessageId);
    if (matches.length !== 1 || matches[0].users !== 1 || (firstOnly&&matches[0].prior_users!==0)) return unknown;
    const row=matches[0], user=JSON.parse(row.item_json);
    if (user.id!==row.item_id || user.type!=='userMessage' || user.content?.length!==1 ||
        user.content[0].type!=='text' || user.content[0].text!==prompt) return unknown;
    if (row.status==='inProgress') return {status:'started',turnId:row.turn_id};
    if (row.status==='interrupted'||row.status==='failed') return {status:'failed',turnId:row.turn_id};
    if (row.status!=='completed'||!row.answer) return unknown;
    const reply=JSON.parse(row.answer);
    if (reply.type!=='agentMessage'||reply.id!==row.final_agent_item_id||reply.phase!=='final_answer'||
        typeof reply.text!=='string'||!reply.text.trim()||Buffer.byteLength(reply.text)>2_000_000) return unknown;
    return {status:'completed',turnId:row.turn_id,body:reply.text,itemIds:[row.item_id,reply.id]};
  } catch { return unknown; }
  finally { db?.close(); }
}
