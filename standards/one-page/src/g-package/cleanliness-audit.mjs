import { createHash } from 'node:crypto';
import { closeSync, lstatSync, openSync, readSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { equal, need } from '../e-multilang/e-check.mjs';
import { ASSET_MANIFEST, measureAssets } from '../assets-manifest.mjs';
import { verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { safeRelative } from '../handoff-check.mjs';
import { exactFile, localTarget, referencesIn } from './case-sensitive-refs.mjs';
import { scanFont } from './font-scan.mjs';
import { scanPrivacyAndSensitivity } from './privacy-scan.mjs';

const textFiles = /\.(?:html?|css|m?js|svg|json|md|txt)$/i;
const font = /\.(?:otf|ttf|woff2?)$/i;
const pollution = /^(?:\.|__MACOSX$|Thumbs\.db$|desktop\.ini$|qa(?:-|\.|$)|xdsite(?:-|\.|$)|worker(?:-template)?\.[cm]?js$|(?:test|mock|sample|fixture)s?(?:[-_.]|$)|(?:.*[-_])?(?:draft|handoff|inventory|manifest|stage-record)(?:[-_.]|$)|(?:b[1-4](?:[-_.]|$)))/i;
const pathTokens = /(^|[\s\0"'\x60=(\[,;])((?:(?:https?:)?\/\/|(?:data|mailto|tel):|file:[/\\]|[a-z]:[/\\])[^\s\0"'\x60<>()]+|\/(?:[\p{L}\p{N}_.~@%+\-]+\/)*[\p{L}\p{N}_.~@%+\-]+\/?|\\{1,4}(?:[\p{L}\p{N}_.~@%+\-]+\\{1,2})+[\p{L}\p{N}_.~@%+\-]+\\{0,2})(?=$|[\s\0"'\x60<>)\]}:,;?!#=]|\\[rn])/giu;
const jsEscape = /\\(?:[bfnrtv'"/\\]|0(?!\d)|x[0-9a-fA-F]{2}|u(?:[0-9a-fA-F]{4}|\{[0-9a-fA-F]+\})|\r\n|[\r\n\u2028\u2029]|(?<identity>[^0-9xu\r\n\u2028\u2029]))/uy;
const jsControls = { b:'\b',f:'\f',n:'\n',r:'\r',t:'\t',v:'\v',0:'\0' };
const chunkBytes = 64 * 1024;
const overlapBytes = 8 * 1024;

function decodeJsString(value,expected) {
  const decoded = [];
  let plain = 0;
  for (let offset = 0; offset < value.length;) {
    if (value[offset] !== '\\') { offset++; continue; }
    decoded.push(value.slice(plain,offset));
    jsEscape.lastIndex = offset;
    const match = jsEscape.exec(value);
    if (!match || (offset === 0 && match.groups.identity && includesMachinePath(value,expected))) return undefined;
    const [escaped] = match;
    const marker = escaped[1];
    if (marker === 'u' || marker === 'x') {
      const code = Number.parseInt(escaped.slice(2).replace(/[{}]/g,''),16);
      if (code > 0x10ffff) return undefined;
      decoded.push(String.fromCodePoint(code));
    } else if (!/[\r\n\u2028\u2029]/.test(marker)) decoded.push(jsControls[marker] ?? escaped.slice(1));
    plain = offset = jsEscape.lastIndex;
  }
  return decoded.join('') + value.slice(plain);
}

function javascriptStrings(text,visit) {
  const tokens = /\s+|#![^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|(?:\/\/|<!--|-->)[^\r\n]*|"(?:[^"\\\r\n]|\\(?:\r\n|[\s\S]))*"|'(?:[^'\\\r\n]|\\(?:\r\n|[\s\S]))*'|[$\p{ID_Start}][$\p{ID_Continue}]*|\d[\w.]*|\+\+|--|=>|[^]/uy;
  const regexTail = /(?:[^/\\[\r\n]|\\[^\r\n]|\[(?:[^\]\\\r\n]|\\[^\r\n])*\])*\/[a-z]*/y;
  let offset = 0;
  function code(interpolation = false) {
    let operand = true;
    let control;
    const parens = [];
    const braces = [];
    let previous;
    while (offset < text.length) {
      tokens.lastIndex = offset;
      const { 0:token,index } = tokens.exec(text);
      offset = tokens.lastIndex;
      if (/^(?:\s|#!|\/\/|\/\*|<!--|-->)/.test(token)) continue;
      if (token[0] === '"' || token[0] === "'") {
        if (token.length < 2) continue;
        visit(token.slice(1,-1),index + 1);
        operand = false;
      } else if (token === '\x60') {
        const fragments = [];
        let start = offset;
        let closed = false;
        while (offset < text.length) {
          const next = text[offset++];
          if (next === '\\') offset++;
          else if (next === '\x60') { fragments.push([start,offset - 1]); closed = true; break; }
          else if (next === '$' && text[offset] === '{') {
            fragments.push([start,offset - 1]);
            offset++;
            code(true);
            start = offset;
          }
        }
        if (closed) for (const [from,to] of fragments) visit(text.slice(from,to),from);
        operand = false;
      } else if (token === '/' && operand) {
        regexTail.lastIndex = offset;
        if (regexTail.test(text)) { offset = regexTail.lastIndex; operand = false; }
      } else if (token === '(') {
        parens.push(control);
        operand = true;
      } else if (token === ')') operand = Boolean(parens.pop());
      else if (token === '{') {
        braces.push(!/^(?:=|\(|\[|,|:|return|yield)$/.test(previous));
        operand = true;
      }
      else if (token === '}') {
        if (interpolation && braces.length === 0) return;
        operand = braces.pop() ?? true;
      } else if (token !== '++' && token !== '--') {
        operand = /^(?:return|throw|case|yield|await|typeof|void|delete|new|in|of|instanceof|else|do|=>|[=,:;!?~+*%&|^<>\-\[/])$/.test(token);
      }
      control = /^(?:if|while|for|with|switch|catch)$/.test(token);
      previous = token;
    }
  }
  code();
}

function decodeCssString(value) {
  return value.replace(/\\(?:([\da-fA-F]{1,6})(?:\r\n|[ \t\r\n\f])?|(\r\n|[\r\n\f])|([^]))|\0|[\uD800-\uDFFF]/gu,(match,hex,newline,ordinary) => {
    if (hex) {
      const code = Number.parseInt(hex,16);
      return code && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '\ufffd';
    }
    if (newline) return '';
    return ordinary?.replace(/[\0\uD800-\uDFFF]/gu,'\ufffd') ?? '\ufffd';
  });
}

function cssStrings(text,visit) {
  const tokens = /\/\*[\s\S]*?(?:\*\/|$)|(?:[-\w\u0080-\u{10ffff}]|\\(?:[\da-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\r\n\f]))+|["']/gu;
  const escape = /[\da-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|\r\n|[^]/uy;
  const quotedUrl = /[ \t\r\n\f]*["']/y;
  const unquoted = /[ \t\r\n\f]*((?:[^\x00-\x20\x7f"'()\\]|\\(?:[\da-fA-F]{1,6}(?:\r\n|[ \t\r\n\f])?|[^\r\n\f]))+)[ \t\r\n\f]*\)/uy;
  for (let match; (match = tokens.exec(text));) {
    const token = match[0];
    if (token.startsWith('/*')) continue;
    if (token !== '"' && token !== "'") {
      if (text[tokens.lastIndex] !== '(' || decodeCssString(token).toLowerCase() !== 'url') continue;
      const start = tokens.lastIndex + 1;
      quotedUrl.lastIndex = start;
      if (quotedUrl.test(text)) continue;
      unquoted.lastIndex = start;
      const url = unquoted.exec(text);
      if (url) {
        visit(url[1],start + url[0].indexOf(url[1]));
        tokens.lastIndex = unquoted.lastIndex;
      } else {
        let end = start;
        for (; end < text.length && text[end] !== ')'; end++) {
          if (text[end] !== '\\') continue;
          escape.lastIndex = end + 1;
          if (escape.test(text)) end = escape.lastIndex - 1;
        }
        tokens.lastIndex = end + 1;
      }
      continue;
    }
    const start = tokens.lastIndex;
    let end = start;
    for (; end < text.length; end++) {
      if (text[end] === token || /[\r\n\f]/.test(text[end])) break;
      if (text[end] === '\\') {
        escape.lastIndex = end + 1;
        if (escape.test(text)) end = escape.lastIndex - 1;
      }
    }
    tokens.lastIndex = end + 1;
    if (text[end] === token) visit(text.slice(start,end),start);
  }
}

export function includesMachinePath(text,expected,binary = false,first = true,explicitOnly = false) {
  for (const match of text.matchAll(pathTokens)) {
    const [,boundary,token] = match;
    if (/^(?:(?:https?:)?\/\/|(?:data|mailto|tel):)/i.test(token)) continue;
    if (binary && ((!boundary && !first) || (boundary && !/[\0\r\n"'\x60=]/.test(boundary)) || /[^\x20-\x7e]/.test(token))) continue;
    if (binary && token.startsWith('\\')) {
      const parts = token.replace(/^\\+|\\+$/g,'').split(/\\+/).filter(Boolean);
      if (parts.length < 2 || !parts.some((part) => part.length >= 2)) continue;
    }
    if (binary && /^[a-z]:[/\\]/i.test(token)) {
      const parts = token.slice(3).replace(/[/\\]+$/,'').split(/[/\\]+/).filter(Boolean);
      if (!/^[a-z]:[/\\][\p{L}\p{N}_.~@%+\-]/iu.test(token) || parts.length === 0 || (parts.length === 1 && parts[0].length < 2)) continue;
    }
    if (explicitOnly && !/^(?:file:|[a-z]:)/i.test(token)) continue;
    if (!token.startsWith('/')) return true;
    if (binary && !token.slice(1).replace(/\/$/,'').includes('/')) continue;
    try {
      if (Object.hasOwn(expected,localTarget('index.html',token))) continue;
    } catch { /* An invalid website path is not a valid exception. */ }
    return true;
  }
  return false;
}

export function textMachinePath(text,file,expected) {
  const spans = [];
  let found = false;
  const visit = (raw,start,decode) => {
    if (found || !raw.includes('\\')) return;
    const value = decode(raw);
    if (value === undefined) return;
    if (includesMachinePath(value,expected) || includesMachinePath(raw,expected,false,true,true)) found = true;
    else spans.push([start,start + raw.length]);
  };
  if (/\.json$/i.test(file)) {
    try { JSON.parse(text); } catch { return includesMachinePath(text,expected); }
    for (const match of text.matchAll(/"(?:[^"\\]|\\[^])*"/g)) visit(match[0].slice(1,-1),match.index + 1,() => JSON.parse(match[0]));
  } else if (/\.m?js$/i.test(file)) javascriptStrings(text,(raw,start) => visit(raw,start,(value) => decodeJsString(value,expected)));
  else if (/\.css$/i.test(file)) cssStrings(text,(raw,start) => visit(raw,start,decodeCssString));
  if (found) return true;
  let offset = 0;
  const pieces = [];
  for (const [start,end] of spans.sort(([left],[right]) => left - right)) {
    pieces.push(text.slice(offset,start),' '.repeat(end - start));
    offset = end;
  }
  return includesMachinePath(pieces.join('') + text.slice(offset),expected);
}

function scanFiles(root,expected) {
  const files = [];
  const buffer = Buffer.allocUnsafe(chunkBytes);
  function visit(prefix) {
    const entries = readdirSync(join(root,prefix)).sort();
    need(entries.length,'交付包存在空目录：' + prefix);
    for (const name of entries) {
      const path = prefix + name;
      const target = join(root,path);
      need(safeRelative(path),'不合法的交付路径：' + path);
      const stat = lstatSync(target);
      if (stat.isDirectory()) { visit(path + '/'); continue; }
      need(stat.isFile(),'交付包只允许普通文件和目录：' + path);
      const hash = createHash('sha256');
      let bytes = 0;
      let machinePath = false;
      let tail = '';
      const fontBytes = font.test(path) ? [] : null;
      const fd = openSync(target,'r');
      try {
        for (let length; (length = readSync(fd,buffer,0,buffer.length,null)) > 0;) {
          const chunk = buffer.subarray(0,length);
          bytes += length;
          hash.update(chunk);
          if (fontBytes) fontBytes.push(Buffer.from(chunk));
          else if (!textFiles.test(path) && !machinePath) {
            const window = tail + chunk.toString('latin1');
            machinePath = includesMachinePath(window + '\xff',expected,true,bytes === length);
            tail = window.slice(-overlapBytes);
          }
        }
      } finally { closeSync(fd); }
      if (fontBytes) {
        // 字体只看文字信息（name/CFF/Debg/meta），按文本文件同一条规则判断；
        // 解析失败（含解包失败与任何结构异常）时回退整份字节扫描——压缩原件与
        // 已解包的整份 sfnt 都扫（路径可能只在解包后可见），不因解析失败放过。
        const fontBuffer = Buffer.concat(fontBytes);
        const result = scanFont(fontBuffer);
        if (!result.failed) machinePath = includesMachinePath(result.segments.join('\0'),expected);
        else {
          machinePath = includesMachinePath(fontBuffer.toString('latin1'),expected,true,true);
          if (!machinePath && result.sfnt) {
            machinePath = includesMachinePath(result.sfnt.toString('latin1'),expected,true,true);
          }
        }
      } else if (!textFiles.test(path) && !machinePath) machinePath = includesMachinePath(tail,expected,true,bytes === tail.length);
      need(bytes > 0,'交付文件为空：' + path);
      files.push({ path,hash:{ bytes,sha256:hash.digest('hex') },machinePath });
    }
  }
  need(lstatSync(root).isDirectory(),'交付包根必须为实际目录');
  visit('');
  return files;
}

export function missingParts(root,files) {
  const warnings = [];
  for (const file of Object.keys(files).filter((path) => /\.html$/i.test(path))) {
    const text = readRegular(root,file).toString('utf8');
    for (const tag of text.matchAll(/<[a-z][\w:-]*(?:"[^"]*"|'[^']*'|[^'"<>])*>/gi)) {
      const missing = [...tag[0].matchAll(/\s(data-untranslated(?:-image)?)(?=[\s=>])/g)].map((row) => row[1]);
      if (/\sdata-copy-review\s*=\s*(?:"pending"|'pending'|pending)(?=[\s=>])/i.test(tag[0])) missing.push('data-copy-review="pending"');
      for (const marker of missing) warnings.push({ code:'R243',file,marker,
        id:/\sid="([^"]+)"/.exec(tag[0])?.[1] ?? null,line:text.slice(0,tag.index).split('\n').length });
    }
  }
  return warnings;
}

export function auditCleanliness(root,expected,options = {}) {
  verifyDeliveryFiles(root,expected,{
    label:'G 交付 dist 目录',
    messagePrefix:'dist 路径集或逐文件 SHA-256 不一致',
  });
  const scanned = scanFiles(root,expected);
  const files = Object.fromEntries(scanned.map(({ path,hash }) => [path,hash]));
  need(equal(files,expected),'dist 路径集或逐文件 SHA-256 不一致；必须重新验收');
  const referenced = new Set();
  const css = [];
  const problems = [];
  const add = (file,reason) => problems.push({ file,reason,returnTo:/^(?:tw|en|jp|kr)\.html$|(?:locales\.css|config-(?:tw|en|jp|kr)\.js)$/.test(file) ? 'E' : 'C4' });
  for (const { path:file,machinePath } of scanned) {
    if (file !== ASSET_MANIFEST && file.split('/').some((name) => pollution.test(name))) add(file,'不允许进入交付包的文件或目录');
    if (!textFiles.test(file)) {
      if (machinePath) add(file,'资源含可见的本机绝对路径');
      continue;
    }
    const text = readRegular(root,file).toString('utf8');
    if (textMachinePath(text,file,files)) add(file,'本机绝对路径');
    if (/\.(?:m?js|json|html?)$/i.test(file) && /(?:\\?["']?)testData(?:\\?["']?)\s*(?::|=(?!=))\s*true\b/.test(text)) add(file,'模拟测试数据');
    if (/\.css$/i.test(file)) css.push(text);
    try {
      for (const { ref,base } of referencesIn(file,text)) {
        try {
          const target = localTarget(base,ref);
          if (!target) continue;
          if (!Object.hasOwn(files,target) || !exactFile(root,target)) add(file,'本地引用不存在或大小写不符：' + ref);
          else referenced.add(target);
        } catch (error) { add(file,error.message); }
      }
    } catch (error) { add(file,error.message); }
  }
  const rules = css.join('\n').replace(/\/\*[\s\S]*?\*\//g,'');
  const activeRules = rules.replace(/@font-face\s*\{[^}]*\}/gi,'');
  const activeFonts = new Set();
  for (const file of Object.keys(files).filter((path) => /\.css$/i.test(path))) {
    const text = readRegular(root,file).toString('utf8').replace(/\/\*[\s\S]*?\*\//g,'');
    for (const face of text.matchAll(/@font-face\s*\{([^}]*)\}/gi)) {
      const family = /(?:^|;)\s*font-family\s*:\s*([^;]+)/i.exec(face[1])?.[1]?.trim().replace(/^['"]|['"]$/g,'');
      if (!family || !activeRules.includes(family)) continue;
      for (const { ref,base } of referencesIn(file,face[1])) {
        try { const target = localTarget(base,ref); if (target && font.test(target)) activeFonts.add(target); }
        catch { /* Reported in the reference scan. */ }
      }
    }
  }
  for (const file of Object.keys(files).filter((path) => font.test(path))) {
    if (!referenced.has(file) || !activeFonts.has(file)) add(file,'未使用字体');
  }
  if (Object.hasOwn(files,ASSET_MANIFEST)) {
    const data = JSON.parse(readRegular(root,ASSET_MANIFEST));
    for (const row of [...data.assets,...data.retained,...data.fonts]) {
      if (!Object.hasOwn(files,row.path) || files[row.path].sha256 !== row.sha256 || files[row.path].bytes !== row.bytes) add(ASSET_MANIFEST,'素材清单不匹配：' + row.path);
    }
  }
  const privacy = scanPrivacyAndSensitivity(root, files, options);
  for (const hit of privacy.hits) {
    if (hit.category === 'machine-path') continue;
    if (hit.category === 'test-trace' && hit.rule === 'test-data-samples' && /\.(?:m?js|json|html?)$/i.test(hit.file)) continue;
    const reason = hit.category === 'qa-preview' ? 'QA 预览壳残留：' + hit.detail
      : hit.category === 'preview-switch' ? '正式交付预览免检开关未关闭：' + hit.detail
      : hit.category === 'personal-account' ? '个人或内网邮箱：' + hit.detail
      : hit.category === 'internal-url' ? '内网/设计稿链接：' + hit.detail
      : hit.category === 'secret-token' ? '疑似令牌或密钥：' + hit.detail
      : hit.category === 'test-trace' ? '调试或测试痕迹：' + hit.detail
      : '隐私或敏感内容命中：' + hit.detail;
    add(hit.file, reason);
  }
  const sizes = Object.entries(files).map(([path,value]) => ({ path,bytes:value.bytes }));
  return { problems, references:[...referenced].sort(), privacy, ...measureAssets(sizes),
    top10:sizes.sort((left,right) => right.bytes - left.bytes || left.path.localeCompare(right.path)).slice(0,10) };
}
