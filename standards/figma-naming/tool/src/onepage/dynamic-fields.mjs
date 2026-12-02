import { parseDataPath } from './paths.mjs';

const AMOUNT = /[¥$€£￥]|元|万|金额|USD|CNY/;
const DATE = /\d{4}\s*[-/.年]\s*\d{1,2}\s*[-/.月]\s*\d{1,2}|\d{1,2}\s*[/-]\s*\d{1,2}/;
const DIGITS = /\d/;

export function looksDynamicText(text) {
  const value = String(text || '');
  return AMOUNT.test(value) || DATE.test(value) || DIGITS.test(value);
}

export function pathName(tokens) {
  return tokens.map((key, i) => typeof key === 'number' ? '[' + key + ']'
    : /^[A-Za-z_][A-Za-z_0-9]*$/.test(key) ? (i ? '.' : '') + key
      : '[' + JSON.stringify(key) + ']').join('');
}

export function sampleFields(sample, tokens = [], catalog = new Map(), collectItems = true) {
  const path = tokens.length ? pathName(tokens) : '$';
  if (tokens.some(key => key === '')) return [...catalog.values()];
  parseDataPath(path);
  const type = sample === null ? 'null' : Array.isArray(sample) ? 'array' : typeof sample;
  if (!catalog.has(path)) catalog.set(path, { path, types: [], values: [] });
  const row = catalog.get(path);
  if (!row.types.includes(type)) row.types.push(type);
  if (type === 'array') {
    sample.forEach((value, index) => sampleFields(value, [...tokens, index], catalog, collectItems));
    if (collectItems) {
      const items = new Map();
      for (const value of sample) sampleFields(value, [], items, false);
      row.items = [...items.values()];
    }
  } else if (type === 'object') {
    for (const key of Object.keys(sample).sort()) sampleFields(sample[key], [...tokens, key], catalog, collectItems);
  } else if (!row.values.includes(sample)) {
    row.values.push(sample);
  }
  return [...catalog.values()];
}

export function fieldWord(label, fallback) {
  if (typeof label !== 'string' || !/^[a-zA-Z][a-zA-Z0-9 _-]*$/.test(label)) return fallback;
  const words = label.trim().split(/[\s_-]+/);
  const first = words.shift();
  return (first === first.toUpperCase() ? first.toLowerCase() : first[0].toLowerCase() + first.slice(1))
    + words.map(word => word[0].toUpperCase() + word.slice(1).toLowerCase()).join('');
}

export function nameParameter(name, key, value) {
  if (value === true) return name + '@' + key;
  const literal = /[@"]/.test(value) ? JSON.stringify(value) : value;
  return name + '@' + key + '=' + literal;
}
