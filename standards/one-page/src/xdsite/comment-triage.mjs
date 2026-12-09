import { readRegular } from '../c-check/evidence.mjs';
import { equal, need } from '../e-multilang/e-check.mjs';

export function triageComments({ round,batches,decisions = {} }) {
  const { manifest,roundDir } = round;
  const config = JSON.parse(readRegular(roundDir,'assets/qa-preview/config.json'));
  need(Array.isArray(batches) && batches.length > 0,'需要一个或多个未解决评论快照');
  need(decisions && typeof decisions === 'object' && !Array.isArray(decisions),'裁决必须按 commentId 给出');
  const comments = new Map();
  for (const [index,batch] of batches.entries()) {
    need(batch?.schema === 'onepage-xdsite-comments/v1' && Number.isSafeInteger(batch.version) && batch.version > 0
      && batch.version <= manifest.round && (batch.version < manifest.round || batch.fingerprint === manifest.fingerprint)
      && Array.isArray(batch.comments),'评论快照版本或指纹错误');
    for (const row of batch.comments.filter((item) => !item?.debugDraftDigest)) {
      need(row && typeof row.commentId === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(row.commentId)
        && row.version === batch.version && typeof row.text === 'string' && row.text.trim() && row.text.length <= 4000
        && typeof row.lang === 'string' && ['pc','mobile',null].includes(row.end) && (row.screen === null || typeof row.screen === 'string'),'评论缺版本、位置状态或原话');
      const previous = comments.get(row.commentId);
      if (previous && !equal(previous.row,row) && !previous.conflicts.some((candidate) => equal(candidate,row))) previous.conflicts.push(row);
      if (!previous) comments.set(row.commentId,{ row,addedDuringTriage:index > 0,conflicts:[] });
    }
  }
  for (const id of Object.keys(decisions)) need(comments.has(id),'裁决引用未知评论：' + id);
  const rows = [...comments.values()].map(({ row,addedDuringTriage,conflicts }) => {
    if (row.debugDraftDigest) return { ...row,status:'isolated',route:'debug-only',decision:null,conflicts,addedDuringTriage,location:null,originalLocation:row.location ?? null };
    const location = row.location;
    const node = config.nodes.find(({ domId }) => domId === location?.target?.domId);
    const screen = config.nodes.find((candidate) => candidate.role === 'sec' && candidate.domId === row.screen && candidate.end === row.end);
    const anchored = row.version === manifest.round && manifest.binding.languages.includes(row.lang) && node && screen
      && (!location?.caseId || config.cases?.some((entry) => entry.screen === row.screen && entry.caseId === location.caseId))
      && location?.screen === row.screen && node.end === row.end && (node.module === screen.nodeId || node.domId === screen.domId)
      && ['end','module','nodeId','domId'].every((key) => node[key] === location.target[key])
      && [['x','width'],['y','height']].every(([axis,dimension]) => Number.isFinite(location.point?.[axis])
        && Number.isFinite(location.viewport?.[dimension]) && location.point[axis] >= 0 && location.point[axis] < location.viewport[dimension]);
    const decision = Object.hasOwn(decisions,row.commentId) ? decisions[row.commentId] : null;
    const classified = !conflicts.length && decision && typeof decision.basis === 'string' && decision.basis.trim() && !decision.conflict && !decision.newRequirement;
    let route = 'manual';
    if (classified && manifest.binding.languages.includes(row.lang)) {
      if (['shared-css','shared-script','base-language'].includes(decision.kind)
        || (decision.kind === 'locale' && row.lang === config.language)) route = 'C4-then-E';
      else if (decision.kind === 'locale') route = 'E';
    }
    return { ...row,location:anchored ? location : null,originalLocation:location ?? null,addedDuringTriage,
      status:'unresolved',route,decision,conflicts };
  });
  return { schema:'onepage-xdsite-triage/v1',manifestSha256:round.manifestSha256,comments:rows };
}
