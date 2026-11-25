import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { consultationTools, validateConsultationInput } from '../../packages/contracts/consultation-tools.js';

const settled = new Set(['finished', 'failed', 'cancelled']);

export async function consultationMcp(req, res, url, ctx) {
  const { grants, engine, body, json, baseUrl, localHost, closing } = ctx;
  if (!localHost(req) || (req.headers.origin && req.headers.origin !== baseUrl()))
    return json(res, 403, { error: 'Invalid host or origin' });
  if (req.method !== 'POST') return json(res, 405, { error: 'POST required' });
  const token = /^Bearer ([^\s]+)$/.exec(req.headers.authorization || '')?.[1];
  const authorize = () => token && grants.authenticate(token);
  const grant = authorize();
  if (!grant) return json(res, 401, { code: 'invalid_grant', error: 'Valid consultation grant required' });
  const tool = consultationTools.find((item) => url.pathname === '/consultation-mcp/' + item.name);
  if (!tool) return json(res, 404, { error: 'Unknown consultation tool' });
  try {
    const input = await body(req);
    validateConsultationInput(tool.inputSchema, input);
    if (!authorize())
      return json(res, 401, { code: 'invalid_grant', error: 'Consultation grant is no longer active' });
    if (tool.name === 'rooms_candidates') return json(res, 200, await engine.candidates(grant, input));
    if (tool.name === 'rooms_consult') return json(res, 200, await engine.consult(grant, input));
    const timeout = input.timeoutMs ?? 10000,
      deadline = Date.now() + timeout;
    while (!closing() && !res.destroyed) {
      if (!authorize())
        return json(res, 401, { code: 'invalid_grant', error: 'Consultation grant is no longer active' });
      const snapshot = engine.snapshot(grant, input.consultationId);
      if (!snapshot) return json(res, 404, { code: 'not_found', error: 'Consultation not found' });
      const changed = input.afterCursor === undefined || input.afterCursor !== snapshot.cursor;
      const done = settled.has(snapshot.state);
      if (changed || done || timeout === 0 || Date.now() >= deadline) {
        return json(res, 200, { ...snapshot, waitExpired: !done && !changed && Date.now() >= deadline });
      }
      await delay(Math.min(200, Math.max(0, deadline - Date.now())));
    }
    if (!res.destroyed) json(res, 503, { error: 'Coordinator is closing', code: 'closing' });
  } catch (error) {
    const status = {
      not_found: 404,
      request_conflict: 409,
      quota_exceeded: 429,
      UPDATE_BUSY: 409,
      forbidden: 403
    };
    return json(res, status[error.code] || 400, { code: error.code || 'invalid_input', error: error.message });
  }
}

export async function consultationAdmin(req, res, url, ctx) {
  const path = url.pathname,
    base = '/api/consultation-grants';
  const cancel = path.match(/^\/api\/rooms\/([^/]+)\/consultation\/cancel$/);
  if (!(path === base || path.startsWith(base + '/') || cancel)) return false;
  const { grants, engine, json, mutation, approvalHost, mustBeDesktop, baseUrl, body, root, endpointFile } = ctx;
  if (req.headers.origin && req.headers.origin !== baseUrl()) {
    json(res, 403, { error: 'Invalid origin' });
    return true;
  }
  if (req.method === 'GET' && path === base) {
    json(res, 200, grants.list());
    return true;
  }
  if (req.method === 'GET' && path === base + '/options') {
    json(res, 200, grants.options());
    return true;
  }
  if (req.method !== 'POST' || !mutation(req)) {
    json(res, 403, { error: 'Invalid operator request' });
    return true;
  }
  if (cancel) {
    json(res, 200, engine.cancel(cancel[1]));
    return true;
  }
  if (mustBeDesktop && !approvalHost(req)) {
    json(res, 403, { error: 'Grant changes require the desktop window' });
    return true;
  }
  if (path === base) {
    const result = grants.create(await body(req));
    const env = { ROOMS_CONSULT_TOKEN: result.token, ROOMS_WORKSPACE_REF: result.grant.workspaceRef };
    if (endpointFile) env.ROOMS_ENDPOINT_FILE = endpointFile;
    else env.ROOMS_URL = baseUrl();
    json(res, 201, {
      ...result,
      config: { command: process.execPath, args: [join(root, 'packages', 'mcp', 'consultation-server.js')], env }
    });
    return true;
  }
  const revoke = path.match(/^\/api\/consultation-grants\/([^/]+)\/revoke$/);
  if (revoke) {
    json(res, 200, grants.revoke(revoke[1]));
    return true;
  }
  json(res, 404, { error: 'Unknown grant operation' });
  return true;
}
