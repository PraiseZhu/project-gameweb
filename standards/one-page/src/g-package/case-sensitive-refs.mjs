import { lstatSync, readdirSync } from 'node:fs';
import { join, posix } from 'node:path';

const resource = /\.(?:html?|css|m?js|json|svg|png|jpe?g|gif|webp|avif|ico|mp4|webm|mov|m4v|ogv|mp3|wav|ogg|woff2?|otf|ttf)(?:[?#]|$)/i;
const entities = (value) => value.replace(/&(?:amp|quot|apos|lt|gt|#\d+|#x[0-9a-f]+);/gi, (entity) => {
  const key = entity.slice(1,-1).toLowerCase();
  if (key.startsWith('#')) return String.fromCodePoint(key[1] === 'x' ? parseInt(key.slice(2),16) : Number(key.slice(1)));
  return { amp:'&',quot:'"',apos:"'",lt:'<',gt:'>' }[key];
});

function cssReferences(text, add) {
  for (const match of text.replace(/\/\*[\s\S]*?\*\//g,'').matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)]*))\s*\)|@import\s+(?:"([^"]+)"|'([^']+)')/gi)) {
    add(match.slice(1).find((part) => part !== undefined));
  }
}

export function referencesIn(file,text) {
  const refs = [];
  const add = (ref,base = file) => refs.push({ ref:ref.trim(),base });
  if (/\.(?:html?|svg)$/i.test(file)) {
    const markup = text.replace(/<!--[\s\S]*?-->/g,'');
    if (/<base\b/i.test(markup)) throw new Error(file + ' 禁止改变本地引用基准 <base>');
    for (const tag of markup.matchAll(/<[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi)) {
      for (const attr of tag[0].matchAll(/\s(src|href|xlink:href|poster|srcset|data-srcset|data-src|data-poster|action|formaction|style|background|data)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/gi)) {
        const value = entities(attr[2] ?? attr[3] ?? attr[4]);
        const name = attr[1].toLowerCase();
        if (name === 'style') cssReferences(value,add);
        else if (name.endsWith('srcset')) {
          for (const candidate of value.matchAll(/(?:^|,)\s*(data:[^\s]+|[^\s,]+)(?:\s+[^,]+)?/gi)) add(candidate[1]);
        } else if (name !== 'data' || /^<object\b/i.test(tag[0])) add(value);
      }
    }
    for (const match of markup.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) cssReferences(match[1],add);
    for (const match of markup.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) refs.push(...referencesIn(file + '.js',match[1]).map((row) => ({ ...row,base:file })));
  } else if (/\.css$/i.test(file)) cssReferences(text,add);
  else if (/\.m?js$/i.test(file)) {
    const script = text.replace(/\/\*[\s\S]*?\*\//g,'');
    for (const match of script.matchAll(/\b(?:import\s*(?:\(\s*|[^;"'\n]*?\s+from\s*)?|export\s+[^;"'\n]*?\s+from\s*)["']([^"'\n]+)["']/g)) add(match[1]);
    for (const match of script.matchAll(/\b(?:fetch|Worker|Audio|URL)\s*\(\s*["']([^"'\n]+)["']/g)) add(match[1], /import\.meta\.url/.test(script.slice(match.index + match[0].length,match.index + match[0].length + 40)) ? file : 'index.html');
    for (const match of script.matchAll(/(["'])((?:\.{1,2}\/|(?:assets|css|js)\/)[^"'\n]+)\1/g)) {
      if (resource.test(match[2]) && !refs.some(({ref}) => ref === match[2])) add(match[2],match[2].startsWith('.') ? file : 'index.html');
    }
    const config = /^window\.OnePageConfig\s*=\s*JSON\.parse\(("(?:[^"\\]|\\.)*")\);\s*$/s.exec(script.trim());
    if (config) {
      const visit = (value) => {
        if (typeof value === 'string' && /^(?:\.{1,2}\/|\/|(?:assets|css|js)\/)/.test(value)) add(value,'index.html');
        else if (value && typeof value === 'object') Object.values(value).forEach(visit);
      };
      visit(JSON.parse(JSON.parse(config[1])));
    }
  }
  return refs;
}

export function exactFile(root,path) {
  let current = root;
  const parts = path.split('/');
  for (const [index,part] of parts.entries()) {
    if (!part || part === '.' || part === '..' || !readdirSync(current).includes(part)) return false;
    current = join(current,part);
    const stat = lstatSync(current);
    if (!(index === parts.length - 1 ? stat.isFile() : stat.isDirectory())) return false;
  }
  return true;
}

export function localTarget(base,ref) {
  if (!ref || /^(?:[#?]|https?:|\/\/|data:|mailto:|tel:)/i.test(ref)) return null;
  if (/^[a-z][a-z\d+.-]*:/i.test(ref) || ref.includes('\\')) throw new Error('不允许的本地引用：' + ref);
  const raw = ref.split(/[?#]/,1)[0];
  const parts = raw.split('/').map((part) => decodeURIComponent(part));
  if (parts.some((part) => /[/\\\x00-\x1f]/.test(part))) throw new Error('不合法的 URL 路径：' + ref);
  const stack = raw.startsWith('/') ? [] : posix.dirname(base).split('/').filter((part) => part !== '.');
  for (const part of parts) {
    if (part === '' || part === '.') continue;
    if (part === '..') { if (!stack.length) throw new Error('引用越出交付包：' + ref); stack.pop(); }
    else stack.push(part);
  }
  return stack.join('/');
}
