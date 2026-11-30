const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const REQUIRED_METHODS = ['detectState', 'planNext', 'planRework', 'executeStep', 'mapErrorToCard'];

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function validateWorkflowAdapter(adapter) {
  const errors = [];
  if (!isPlainObject(adapter)) {
    return { ok: false, errors: ['adapter must be an object'] };
  }
  if (typeof adapter.id !== 'string' || !SLUG_RE.test(adapter.id)) {
    errors.push('adapter.id must be a lowercase slug');
  }
  for (const name of REQUIRED_METHODS) {
    if (typeof adapter[name] !== 'function') {
      errors.push(`adapter.${name} must be a function`);
    }
  }
  return { ok: errors.length === 0, errors };
}

export function assertWorkflowAdapter(adapter) {
  const result = validateWorkflowAdapter(adapter);
  if (!result.ok) {
    const err = new Error(result.errors.join('; '));
    err.code = 'ADAPTER_INVALID';
    throw err;
  }
  return adapter;
}