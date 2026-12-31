import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewReply, requireReviewReply } from '../src/review-reply.mjs';

test('新签发须匹配本版、当前验收阶段和完整回复', () => {
  for (const stage of ['D','F']) {
    const current='b'.repeat(64);
    const reply=reviewReply(stage,current);
    requireReviewReply(stage,current,reply);
    for (const stale of ['确认通过',reviewReply(stage,'a'.repeat(64)),reviewReply(stage==='D'?'F':'D',current),'不同意 '+reply]) {
      assert.throws(()=>requireReviewReply(stage,current,stale),/未收到本版/);
    }
  }
});
