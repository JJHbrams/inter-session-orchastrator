const text = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
const integer = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const object = (properties, required) => ({ type: 'object', properties, required, additionalProperties: false });
const list = (items, maxItems, minItems = 0) => ({ type: 'array', items, minItems, maxItems });
const workspaceRef = text(300);
const participant = object(
  { kind: { const: 'existing', type: 'string' }, candidateRef: text(200), role: text(240) },
  ['kind', 'candidateRef']
);
const material = object({ title: text(120), body: text(16000) }, ['title', 'body']);

export const consultationTools = [
  {
    name: 'rooms_candidates',
    description:
      'List explicitly permitted existing review sessions for this project. Use candidateRef to select the participants. A busy session may need to finish its current turn first.',
    inputSchema: object(
      {
        workspaceRef,
        query: text(200, 0),
        provider: { enum: ['codex', 'claude'] },
        offset: integer(0, 10000),
        limit: integer(1, 100)
      },
      ['workspaceRef']
    )
  },
  {
    name: 'rooms_consult',
    description:
      'Convene the selected existing sessions and a chair in a Session Rooms discussion visible to the user. Reuse the same requestKey and inputs when retrying. Record consultationId and continue your work.',
    inputSchema: object(
      {
        requestKey: text(200),
        workspaceRef,
        title: text(180),
        question: text(8000),
        participants: list(participant, 32, 1),
        completionCriteria: list(text(2000), 20),
        materials: list(material, 10),
        requestBudget: integer(1, 200),
        roundBudget: integer(2, 20)
      },
      ['requestKey', 'workspaceRef', 'title', 'question', 'participants']
    )
  },
  {
    name: 'rooms_wait',
    description:
      'Read this consultation or wait for a change. Send the last cursor to wait, or timeoutMs=0 to poll. Check outcome, revision, conditions, missing participants, sources and human approval before using the result.',
    inputSchema: object(
      {
        consultationId: text(200),
        afterCursor: integer(0, Number.MAX_SAFE_INTEGER),
        timeoutMs: integer(0, 25000)
      },
      ['consultationId']
    )
  }
];

// Validate at the coordinator boundary as well as describing the public MCP contract.
export function validateConsultationInput(schema, value, field = 'arguments') {
  const invalid = () => {
    throw Object.assign(new Error('Invalid consultation field: ' + field), { code: 'invalid_input' });
  };
  if (schema.const !== undefined && value !== schema.const) invalid();
  if (schema.enum && !schema.enum.includes(value)) invalid();
  if (schema.type === 'object') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) invalid();
    for (const key of schema.required) if (!Object.hasOwn(value, key)) invalid();
    for (const [key, entry] of Object.entries(value)) {
      if (!Object.hasOwn(schema.properties, key)) invalid();
      validateConsultationInput(schema.properties[key], entry, field + '.' + key);
    }
  } else if (schema.type === 'array') {
    if (!Array.isArray(value) || value.length < schema.minItems || value.length > schema.maxItems) invalid();
    for (const entry of value) validateConsultationInput(schema.items, entry, field + '[]');
  } else if (schema.type === 'string') {
    if (typeof value !== 'string' || value.trim().length < schema.minLength || value.length > schema.maxLength)
      invalid();
  } else if (schema.type === 'integer') {
    if (!Number.isSafeInteger(value) || value < schema.minimum || value > schema.maximum) invalid();
  }
}
