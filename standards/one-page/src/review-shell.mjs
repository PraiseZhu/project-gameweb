import { resolveCommentApiUrl } from '../qa-shell/qa-comments.mjs';
import { SHELL_VERSION } from '../qa-shell/shell-files.mjs';

// 只保存可复核的配置，不读取身份、评论或实时同步状态。
export function describeReviewShell(config, command, { monolingualPreview = false, compressed = false } = {}) {
  const site = command === 'xdsite:build';
  const languages = config.languages ?? [config.language];
  const pageId = config.commentPageId || (config.siteRound
    ? 'onepage-' + String(config.fingerprint || 'preview').slice(0, 24) + '-r' + config.siteRound : null);
  let commentMode = 'local';
  if (site || config.commentApi != null) {
    commentMode = 'invalid';
    try {
      if (resolveCommentApiUrl(config.commentApi, pageId)) commentMode = 'shared-configured';
    } catch { /* 非法接口不能记为共享 */ }
  }
  return {
    version: SHELL_VERSION, command, entry: config.entry, baseLanguage: config.language,
    mode: monolingualPreview ? 'single-preview' : languages.length > 1 ? 'multilingual' : 'single',
    compressed, languages: [...languages],
    devices: [...new Set((config.nodes ?? []).map(n => n.end).filter(Boolean))].sort(),
    stateCount: config.states?.length ?? 0,
    debugFields: Boolean(config.dataContract?.fields?.length),
    debugLinks: Boolean(config.dataContract?.links?.length),
    imageUpload: config.capabilities?.imageUpload !== false,
    commentMode, commentPageId: pageId, siteRound: site ? config.siteRound : null,
  };
}
