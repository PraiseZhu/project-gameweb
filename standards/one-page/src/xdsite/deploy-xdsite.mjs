import { basename, dirname } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { diffDeliveryFiles, formatDriftDetail, validateFileManifest, verifyDeliveryFiles } from '../c-patch-fingerprint.mjs';
import { byteDigest, isDigest } from '../handoff-check.mjs';
import { equal, need } from '../e-multilang/e-check.mjs';
import { inspectRound, plainPath, SITE_MANIFEST } from './build-preview-site.mjs';

export const hasText = (value) => typeof value === 'string' && value.trim().length > 0 && value.length <= 400;

export function boundJson(path, digest) {
  need(isDigest(digest),'缺独立取得的 SHA-256');
  const file = plainPath(path);
  const bytes = readRegular(dirname(file),basename(file));
  need(byteDigest(bytes) === digest,'外置凭证 SHA-256 不一致');
  return { bytes,value:JSON.parse(bytes) };
}

const targetFields = (site) => ({ siteId:site.siteId,slug:site.slug,url:site.url,project:site.project,
  exposure:site.exposure,accessMode:site.accessMode,acl:site.acl });

export function checkTarget(site) {
  need(site?.schema === 'onepage-xdsite-project-target/v1'
    && hasText(site.project) && hasText(site.siteId) && typeof site.slug === 'string'
    && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(site.slug)
    && site.url === 'https://' + site.slug + '.workers.xd.team/'
    && site.exposure === 'internal' && ['org','acl'].includes(site.accessMode)
    && Array.isArray(site.acl) && site.acl.every(hasText) && (site.accessMode === 'acl' ? site.acl.length > 0 : site.acl.length === 0),
  '缺项目固定站点及已核心动 SSO internal org/acl 配置');
  return targetFields(site);
}

export function buildPlan({ manifest, manifestSha256 }, site, live, confirmation) {
  const target = checkTarget(site);
  need(manifest.binding.project === target.project,'本轮成品与固定项目不一致');
  validateFileManifest(manifest.files,{ label:'XD Sites 部署文件清单' });
  need(live?.schema === 'onepage-xdsite-plugin-readback/v1' && equal(targetFields(live),target)
    && (live.deploymentId === null || hasText(live.deploymentId)), '可信 XD Sites 回读与固定项目、站点或 SSO 不一致');
  need(confirmation?.schema === 'onepage-xdsite-deploy-confirmation/v1' && hasText(confirmation.basis)
    && confirmation.manifestSha256 === manifestSha256 && equal(confirmation.target,target)
    && confirmation.previousDeploymentId === live.deploymentId, '部署确认不属于本轮、站点或现网基线');
  return { schema:'onepage-xdsite-plan/v1',manifestSha256,round:manifest.round,target,
    previousDeploymentId:live.deploymentId,sourceRevision:manifestSha256,files:manifest.files,
    previewUrl:new URL('/qa-preview/?v=' + manifestSha256.slice(0,12),target.url).href };
}

export function verifyDeployRound(roundDir, manifestSha256, options = {}) {
  const round = inspectRound(roundDir, options);
  need(round.manifestSha256 === manifestSha256,'只能部署已确认清单的轮次；必须重新验收');
  verifyDeliveryFiles(round.roundDir,round.manifest.files,{
    ignore:[SITE_MANIFEST],
    label:'XD Sites 部署前轮次目录',
    messagePrefix:'部署前字节指纹校验失败',
  });
  return round;
}

export function deploymentPlan(options) {
  const pOptions = {};
  if (options.pRecord !== undefined) pOptions.pRecord = options.pRecord;
  if (options.pVersion !== undefined) pOptions.pVersion = options.pVersion;
  if (options.pReport !== undefined) pOptions.pReport = options.pReport;
  const round = verifyDeployRound(options.roundDir,options.manifestSha256,pOptions);
  const site = boundJson(options.target,options.targetSha256).value;
  const live = boundJson(options.live,options.liveSha256).value;
  const confirmation = boundJson(options.confirmation,options.confirmationSha256).value;
  const plan = buildPlan(round,site,live,confirmation);
  return { status:'plan-only',plan,plugin:{ tool:'sites_publish_plan',args:{ intent:'update_existing',publishNow:true,
    controlPlane:'worker',name:site.slug,proposed:{ slug:site.slug,dir:round.roundDir,assets:'assets',
      workerEntry:'worker-template.js',notFoundHandling:'none',exposure:'internal',accessMode:site.accessMode } } } };
}

export function checkDeployment(plan, receipt, options = {}) {
  const result = receipt?.result;
  const deployment = result?.deployment;
  validateFileManifest(plan?.files,{ label:'XD Sites 部署计划文件清单' });
  need(receipt?.schema === 'onepage-xdsite-plugin-receipt/v1' && receipt.ok === true && result?.status === 'succeeded'
    && deployment?.status === 'succeeded' && hasText(deployment.id) && deployment.id !== plan.previousDeploymentId
    && deployment.siteId === plan.target.siteId && result.site?.slug === plan.target.slug
    && result.target?.url === plan.target.url && equal(receipt.target,plan.target)
    && receipt.previousDeploymentId === plan.previousDeploymentId && deployment.buildRevision === plan.sourceRevision
    && receipt.manifestSha256 === plan.manifestSha256 && receipt.previewUrl === plan.previewUrl,
  '部署回执、目标、版本链接或服务端逐文件核验不匹配；必须重新验收');
  need(receipt.verifiedFiles && typeof receipt.verifiedFiles === 'object' && !Array.isArray(receipt.verifiedFiles),
    '部署回执缺服务端逐文件 SHA-256 清单；必须重新验收');
  const fileDiff = diffDeliveryFiles(receipt.verifiedFiles,plan.files);
  need(fileDiff.ok,
    '部署回执服务端逐文件 SHA-256 核验不匹配（' + formatDriftDetail(fileDiff) + '）；必须重新验收');
  need(equal(receipt.verifiedFiles,plan.files),
    '部署回执服务端逐文件 SHA-256 结构含未预期字段；必须重新验收');
  if (options.roundDir) {
    verifyDeliveryFiles(options.roundDir,plan.files,{
      ignore:[SITE_MANIFEST],
      label:'XD Sites 本地部署轮次目录',
      messagePrefix:'部署回执与本地轮次目录字节指纹不一致',
    });
  }
  return { deploymentId:deployment.id,previewUrl:plan.previewUrl };
}
