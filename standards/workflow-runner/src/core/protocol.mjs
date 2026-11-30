import { assertCard } from './cards.mjs';

export const SCHEMA_VERSION = 'workflow-next/v1';
export const ACTIONS = Object.freeze(['RUN_NEXT', 'SHOW_CARD', 'WAIT_HUMAN', 'BLOCKED']);
export const PROTOCOL_FIELDS = Object.freeze([
  'schema',
  'workflow',
  'run_dir',
  'stage',
  'action',
  'summary',
  'command',
  'card_spec',
  'preview_url',
  'rework_target',
  'read_doc',
  'reason',
]);

const ACTION_SET = new Set(ACTIONS);
const FIELD_SET = new Set(PROTOCOL_FIELDS);

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function createNextAction(payload = {}) {
  const base = {
    schema: SCHEMA_VERSION,
    workflow: null,
    run_dir: null,
    stage: null,
    action: null,
    summary: null,
    command: null,
    card_spec: null,
    preview_url: null,
    rework_target: null,
    read_doc: null,
    reason: null,
  };
  return { ...base, ...payload, schema: SCHEMA_VERSION };
}

export function validateNextAction(payload, { packageRoot }) {
  const errors = [];
  if (!isPlainObject(payload)) {
    return { ok: false, errors: ['payload must be an object'] };
  }
  for (const key of Object.keys(payload)) {
    if (!FIELD_SET.has(key)) errors.push(`unknown field: ${key}`);
  }
  if (payload.schema !== SCHEMA_VERSION) errors.push(`schema must be ${SCHEMA_VERSION}`);
  if (!isNonEmptyString(payload.workflow)) errors.push('workflow must be a non-empty string');
  if (!isNonEmptyString(payload.run_dir)) errors.push('run_dir must be a non-empty string');
  if (!isNonEmptyString(payload.stage)) errors.push('stage must be a non-empty string');
  if (!ACTION_SET.has(payload.action)) {
    errors.push(`action must be one of ${ACTIONS.join(', ')}`);
  }
  if (!isNonEmptyString(payload.summary)) errors.push('summary must be a non-empty string');
  for (const key of ['command', 'card_spec', 'preview_url', 'rework_target']) {
    if (payload[key] !== null && payload[key] !== undefined && !isNonEmptyString(payload[key])) {
      errors.push(`${key} must be null or a non-empty string`);
    }
  }
  if (payload.read_doc !== null && payload.read_doc !== undefined) {
    try {
      assertCard(payload.read_doc, { packageRoot });
    } catch (err) {
      errors.push(`read_doc invalid: ${err.message}`);
    }
  }
  if (payload.reason !== null && payload.reason !== undefined && !isNonEmptyString(payload.reason)) {
    errors.push('reason must be null or a non-empty string');
  }
  return { ok: errors.length === 0, errors };
}

export function assertNextAction(payload, opts) {
  const result = validateNextAction(payload, opts);
  if (!result.ok) {
    const err = new Error(result.errors.join('; '));
    err.code = 'PROTOCOL_INVALID';
    throw err;
  }
  return payload;
}