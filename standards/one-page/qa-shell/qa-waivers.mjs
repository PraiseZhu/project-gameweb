// manual-waiver-with-reason 的 QA 壳展示（issue #231 决办 + A-v1.24 A16）：
// 未复核豁免挂醒目红色横幅，验收时必须由人重点复核；已复核（reviewedBy/reviewedAt
// 成对写入豁免记录）的不再占页面，全复核完横幅整体消失，只留一条低调可查记录。
// 复核只是 QA 展示降噪——豁免本身、diff 图与 C3 证据链保留，实测与判定不变。
export function renderWaiverBanner(waivers, doc) {
  if (!Array.isArray(waivers) || !waivers.length) return { pending: 0, reviewed: 0 };
  const escape = (value) => String(value).replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  const pending = waivers.filter((row) => !(row.reviewedBy && row.reviewedAt));
  const reviewed = waivers.filter((row) => row.reviewedBy && row.reviewedAt);
  const banner = doc.getElementById('waiver-banner');
  if (pending.length) {
    banner.hidden = false;
    const items = pending.map((row) => '<li><code>' + escape(row.target) + '</code>：' + escape(row.reason) + '</li>').join('');
    banner.innerHTML = '<strong>⚠ 人工豁免像素差异 ' + pending.length + ' 项——以下区域未经像素门核验，验收时必须由人重点复核</strong>'
      + '<details open><summary>豁免清单与理由（manual-waiver-with-reason）</summary><ul>' + items + '</ul></details>';
  }
  if (reviewed.length) {
    const note = doc.createElement('details');
    note.id = 'waiver-reviewed-note';
    note.innerHTML = '<summary>已人工复核的豁免 ' + reviewed.length + ' 项（像素豁免与差异图仍在证据包里）</summary>'
      + '<ul>' + reviewed.map((row) => '<li><code>' + escape(row.target) + '</code>：复核人 ' + escape(row.reviewedBy)
        + '，复核时间 ' + escape(row.reviewedAt) + '；豁免决定人 ' + escape(row.decidedBy) + '</li>').join('') + '</ul>';
    banner.after(note);
  }
  return { pending: pending.length, reviewed: reviewed.length };
}
