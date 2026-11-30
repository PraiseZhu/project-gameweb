import { assertWorkflowAdapter } from './contract.mjs';

export class AdapterRegistry {
  #adapters = new Map();

  register(adapter) {
    const valid = assertWorkflowAdapter(adapter);
    if (this.#adapters.has(valid.id)) {
      const err = new Error(`adapter already registered: ${valid.id}`);
      err.code = 'ADAPTER_DUPLICATE';
      throw err;
    }
    this.#adapters.set(valid.id, valid);
    return valid;
  }

  get(id) {
    return this.#adapters.get(id) ?? null;
  }

  has(id) {
    return this.#adapters.has(id);
  }

  list() {
    return [...this.#adapters.keys()].sort();
  }
}

export function createAdapterRegistry() {
  return new AdapterRegistry();
}