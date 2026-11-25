import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline';
import { consultationTools, validateConsultationInput } from '../contracts/consultation-tools.js';

const token = process.env.ROOMS_CONSULT_TOKEN;
if (!token) {
  process.stderr.write('ROOMS_CONSULT_TOKEN is required\n');
  process.exit(2);
}
const endpointFile = process.env.ROOMS_ENDPOINT_FILE;
const respond = (id, data) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, ...data }) + '\n');
const requests = new Map();

async function endpoint() {
  const configured = endpointFile
    ? JSON.parse(await readFile(endpointFile, 'utf8')).baseUrl
    : process.env.ROOMS_URL || 'http://127.0.0.1:4318';
  const url = new URL(configured);
  if (
    url.protocol !== 'http:' ||
    url.hostname !== '127.0.0.1' ||
    url.username ||
    url.password ||
    url.pathname !== '/' ||
    url.search ||
    url.hash
  ) {
    throw new Error('Session Rooms requires a local loopback HTTP endpoint');
  }
  return url.origin;
}

async function handle(line) {
  let request;
  try {
    request = JSON.parse(line);
  } catch {
    respond(null, { error: { code: -32700, message: 'Invalid JSON' } });
    return;
  }
  if (!request || typeof request !== 'object' || request.jsonrpc !== '2.0') {
    respond(null, { error: { code: -32600, message: 'Invalid request' } });
    return;
  }
  const { id, method, params } = request;
  if (id === undefined) {
    if (method === 'notifications/cancelled') requests.get(params?.requestId)?.abort();
    return;
  }
  if (method === 'initialize') {
    const versions = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
    respond(id, {
      result: {
        protocolVersion: versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0],
        serverInfo: { name: 'session-rooms-consultation', version: '1.0.0' },
        capabilities: { tools: {} }
      }
    });
    return;
  }
  if (method === 'ping') {
    respond(id, { result: {} });
    return;
  }
  if (method === 'tools/list') {
    const workspace = process.env.ROOMS_WORKSPACE_REF;
    const tools = consultationTools.map((tool) =>
      workspace && tool.inputSchema.properties.workspaceRef
        ? {
            ...tool,
            inputSchema: {
              ...tool.inputSchema,
              properties: {
                ...tool.inputSchema.properties,
                workspaceRef: { type: 'string', const: workspace, default: workspace }
              }
            }
          }
        : tool
    );
    respond(id, { result: { tools } });
    return;
  }
  if (method !== 'tools/call') {
    respond(id, { error: { code: -32601, message: 'Method not found' } });
    return;
  }
  const tool = consultationTools.find((item) => item.name === params?.name);
  if (!tool || requests.has(id)) {
    respond(id, { error: { code: -32602, message: 'Unknown tool or duplicate request ID' } });
    return;
  }
  const controller = new AbortController();
  requests.set(id, controller);
  try {
    const input = params.arguments ?? {};
    validateConsultationInput(tool.inputSchema, input);
    const response = await fetch((await endpoint()) + '/consultation-mcp/' + tool.name, {
      method: 'POST',
      redirect: 'error',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
      body: JSON.stringify(input),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(35000)])
    });
    const result = await response.json();
    respond(id, {
      result: {
        content: [{ type: 'text', text: JSON.stringify(result) }],
        ...(response.ok ? {} : { isError: true })
      }
    });
  } catch (error) {
    const detail =
      error.code === 'invalid_input'
        ? error.message
        : 'Cannot reach Session Rooms or request interrupted. Retry with the same consultation ID or request key.';
    respond(id, {
      result: {
        isError: true,
        content: [
          {
            type: 'text',
            text: JSON.stringify({
              error: detail,
              code: error.code === 'invalid_input' ? 'invalid_input' : 'connection_failed'
            })
          }
        ]
      }
    });
  } finally {
    requests.delete(id);
  }
}

const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', (line) => {
  void handle(line);
});
lines.on('close', () => {
  for (const request of requests.values()) request.abort();
});
