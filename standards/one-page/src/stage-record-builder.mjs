import { sha256Hex } from './canonical.mjs';

// 环节记录纯构造器，独立成叶模块：stage-record.mjs 汇总各阶段验包入口，
// 各阶段产物（P/E/G/H/xdsite 等）写记录时又需要本构造器——若留在
// stage-record.mjs 里，阶段产物 ↔ 汇总入口形成 ESM 循环导入，
// 先加载产物模块时汇总入口的 const（如 P_KIND）尚未初始化即被求值，触发 TDZ。
const STAGES = new Set(['A', 'B', 'C', 'D', 'P', 'E', 'F', 'xdsite', 'G', 'H']);
const RESULTS = new Set(['pass', 'fail', 'stopped', 'needs-input']);

export function stageRecordBody(fields) {
  return {
    stage: fields.stage,
    round: fields.round,
    inputs: fields.inputs ?? [],
    output: fields.output,
    result: fields.result,
    problems: fields.problems ?? [],
    tools: fields.tools ?? [],
    devTodo: fields.devTodo ?? [],
  };
}

export function buildStageRecord(fields) {
  if (!STAGES.has(fields.stage)) {
    throw new Error(`stage 必须是 A～H 或 xdsite，收到 ${fields.stage}`);
  }
  if (!RESULTS.has(fields.result)) {
    throw new Error(`result 必须是 pass|fail|stopped|needs-input，收到 ${fields.result}`);
  }
  if (!Number.isInteger(fields.round) || fields.round < 1) {
    throw new Error('round 必须是从 1 起的整数');
  }
  const body = stageRecordBody(fields);
  return { ...body, version: sha256Hex(body) };
}
