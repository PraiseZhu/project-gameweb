import { basename, dirname } from 'node:path';
import { readRegular } from '../c-check/evidence.mjs';
import { byteDigest, isDigest } from '../handoff-check.mjs';
import { equal, need } from '../e-multilang/e-check.mjs';
import { inspectRound, plainPath } from './build-preview-site.mjs';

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
  need(live?.schema === 'onepage-xdsite-plugin-readback/v1' && equal(targetFields(live),target)
    && (live.deploymentId === null || hasText(live.deploymentId)), '可信 XD Sites 回读与固定项目、站点或 SSO 不一致');
  need(confirmation?.schema === 'onepage-xdsite-deploy-confirmation/v1' && hasText(confirmation.basis)
    && confirmation.manifestSha256 === manifestSha256 && equal(confirmation.target,target)
    && confirmation.previousDeploymentId === live.deploymentId, '部署确认不属于本轮、站点或现网基线');
  return { schema:'onepage-xdsite-plan/v1',manifestSha256,round:manifest.round,target,
    previousDeploymentId:live.deploymentId,sourceRevision:manifestSha256,files:manifest.files,
    previewUrl:new URL('/qa-preview/?v=' + manifestSha256.slice(0,12),target.url).href };
}

export function deploymentPlan(options) {
  const round = inspectRound(options.roundDir);
  need(round.manifestSha256 === options.manifestSha256,'只能部署已确认清单的轮次');
  const site = boundJson(options.target,options.targetSha256).value;
  const live = boundJson(options.live,options.liveSha256).value;
  const confirmation = boundJson(options.confirmation,options.confirmationSha256).value;
  const plan = buildPlan(round,site,live,confirmation);
  return { status:'plan-only',plan,plugin:{ tool:'sites_publish_plan',args:{ intent:'update_existing',publishNow:true,
    controlPlane:'worker',name:site.slug,proposed:{ slug:site.slug,dir:round.roundDir,assets:'assets',
      workerEntry:'worker-template.js',notFoundHandling:'none',exposure:'internal',accessMode:site.accessMode } } } };
}

export function checkDeployment(plan, receipt) {
  const result = receipt?.result;
  const deployment = result?.deployment;
  need(receipt?.schema === 'onepage-xdsite-plugin-receipt/v1' && receipt.ok === true && result?.status === 'succeeded'
    && deployment?.status === 'succeeded' && hasText(deployment.id) && deployment.id !== plan.previousDeploymentId
    && deployment.siteId === plan.target.siteId && result.site?.slug === plan.target.slug
    && result.target?.url === plan.target.url && equal(receipt.target,plan.target)
    && receipt.previousDeploymentId === plan.previousDeploymentId && deployment.buildRevision === plan.sourceRevision
    && receipt.manifestSha256 === plan.manifestSha256 && receipt.previewUrl === plan.previewUrl
    && equal(receipt.verifiedFiles,plan.files), '部署回执、目标、版本链接或服务端逐文件核验不匹配');
  return { deploymentId:deployment.id,previewUrl:plan.previewUrl };
}
