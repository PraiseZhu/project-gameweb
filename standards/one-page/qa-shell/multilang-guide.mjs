const categories = { missingTranslations:'未译',missingImages:'缺外语图',pendingReviews:'待审译文',adjustments:'排版调整',translationWarnings:'译文提醒' };

export function showGuide(container, guide, go) {
  for (const [lang, lists] of Object.entries(guide)) {
    for (const [key,label] of Object.entries(categories)) {
      const rows = lists?.[key];
      // 旧版导览数据没 pendingReviews 时保持四类；新版空待审也不占行。
      if (!Array.isArray(rows)) continue;
      if (key === 'pendingReviews' && !rows.length) continue;
      const group = document.createElement('details');
      group.dataset.guideCategory = key;
      const header = document.createElement('summary');
      header.textContent = lang + ' · ' + label + ' (' + rows.length + ')';
      group.append(header);
      for (const row of rows) {
        const item = document.createElement('button');
        item.type = 'button';
        item.textContent = row.id + (row.kind ? ' · ' + row.kind : '')
          + (row.sourceVersion ? ' · 来源 ' + row.sourceVersion : '')
          + (row.warnings?.length ? ' · ' + row.warnings.join('；') : '');
        item.addEventListener('click',() => go(lang,row.id));
        group.append(item);
      }
      container.append(group);
    }
  }
}
