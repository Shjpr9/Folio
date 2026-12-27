export function pageText(content) {
  return content.items.filter(item => typeof item.str === 'string')
    .map(item => item.str + (item.hasEOL ? '\n' : ' ')).join('')
    .replace(/ +\n/g, '\n').trim();
}

export function selectionText(selection, layer) {
  if (!selection || !layer?.contains(selection.anchorNode) || !layer.contains(selection.focusNode)) return '';
  return selection.toString().trim();
}

export function selectionSentence(range, layer) {
  if (!range || !layer?.contains(range.commonAncestorContainer) || range.collapsed) return '';
  const before = range.cloneRange();
  before.setStart(layer, 0);
  before.setEnd(range.startContainer, range.startOffset);
  const after = range.cloneRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEnd(layer, layer.childNodes.length);

  const text = part => {
    const fragment = part.cloneContents();
    for (const br of fragment.querySelectorAll('br')) br.replaceWith(' ');
    return fragment.textContent;
  };
  const selected = text(range);
  const prefix = text(before).split(/[.;]/).at(-1);
  const suffix = /[.;]\s*$/.test(selected) ? '' : text(after).match(/^[^.;]*[.;]?/)[0];
  const sentence = (prefix + selected + suffix).replace(/\s+/g, ' ').trim();
  return sentence.length <= 120_000 && sentence !== selected.replace(/\s+/g, ' ').trim() ? sentence : '';
}

export function captureContext(reader, scope) {
  const text = (scope === 'selection' ? reader.selection : reader.text).trim();
  if (!text) throw new Error(scope === 'selection'
    ? reader.epub ? 'Select text in the EPUB first.' : 'Select text on the PDF first.'
    : reader.epub ? 'This section has no extractable text.' : 'This page has no extractable text. Image-only pages need OCR.');
  return { text, label: `${scope === 'selection' ? 'Selection · ' : ''}${reader.epub ? 'Section' : 'Page'} ${reader.page}` };
}

export function captureAvailableContexts(reader) {
  return {
    selection: reader.selection.trim() ? captureContext(reader, 'selection') : null,
    page: reader.text.trim() ? captureContext(reader, 'page') : null,
  };
}
