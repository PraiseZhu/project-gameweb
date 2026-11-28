const categories = { missingTranslations:'未译',missingImages:'缺外语图',adjustments:'排版调整',translationWarnings:'译文提醒' };

export function showGuide(container, guide, go) {
  for (const [lang, lists] of Object.entries(guide)) {
    for (const [key,label] of Object.entries(categories)) {
      const group = document.createElement('details');
      const header = document.createElement('summary');
      header.textContent = lang + ' · ' + label + ' (' + lists[key].length + ')';
      group.append(header);
      for (const row of lists[key]) {
        const item = document.createElement('button');
        item.type = 'button';
        item.textContent = row.id + (row.kind ? ' · ' + row.kind : '') + (row.warnings?.length ? ' · ' + row.warnings.join('；') : '');
        item.addEventListener('click',() => go(lang,row.id));
        group.append(item);
      }
      container.append(group);
    }
  }
}
