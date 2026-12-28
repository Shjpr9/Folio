import './style.css';
import MarkdownIt from 'markdown-it';
import workerUrl from 'pdfjs-dist/legacy/build/pdf.worker.min.mjs?url';
import { captureContext, captureAvailableContexts, pageText, selectionSentence, selectionText } from './context.js';
import { createSettingsStore, defaultSettings, documentKey, effectiveTheme, lastPage, rememberPage } from './settings.js';
import { createKeyboardScroll, handleReaderKey, handleRecolorKey, handleFullscreenKey } from './keyboard.js';
import { createSpeechPlayer } from './tts.js';
import { openEpub } from './epub.js';

const markdown = new MarkdownIt({ html: false }).disable('image');
const $ = id => document.getElementById(id);
const actions = [...document.querySelectorAll('[data-action]')];
const menuActions = [...document.querySelectorAll('[data-context-action]')];
let menuSources = null;
let reader = { pageCount: 0, documentId: '', page: 1, text: '', selection: '', scale: 1, rendering: false };
const tabs = [];
let restoringTabs = false;
let positionTimer;
let closeSaveFailed = false;
let settings = { ...defaultSettings };
const systemTheme = window.matchMedia('(prefers-color-scheme: dark)');
const keyboardScroll = createKeyboardScroll(window.matchMedia('(prefers-reduced-motion: reduce)'));
const settingsStore = createSettingsStore((command, args) => {
  if (!window.__TAURI__?.core) throw new Error('Use the desktop app to save settings.');
  return window.__TAURI__.core.invoke(command, args);
});
let pendingQuestion = null;
let renderVersion = 0;
let loadVersion = 0;
let aiVersion = 0;
let busy = false;
let loadingTask = null;
let renderTask = null;
let textLayer = null;
let nativeOpening = false;
let readerFullscreen = false;
let fullscreenChanging = false;
const desktopWindow = window.__TAURI__?.window?.getCurrentWindow();
const speechInvoke = (command, args) => {
  if (!window.__TAURI__?.core) return Promise.reject(new Error('Read aloud is available in the desktop app.'));
  return window.__TAURI__.core.invoke(command, args);
};
let speechInstalling = false;
let speechInstallVersion = 0;
let speechPack;
let savingSettings = false;
const voiceName = id => id === 'eponine' ? 'Éponine' : id.split('_').map(word => word[0].toUpperCase() + word.slice(1)).join(' ');
const voiceReady = id => speechPack?.voices?.some(voice => voice.id === id && voice.installed);
const canApplyVoice = () => !$('speech-voice').value || (!$('speech-remove').disabled && voiceReady($('speech-voice').value));
const speech = createSpeechPlayer({
  prepare: async isCurrent => {
    await refreshSpeechPack();
    if (!isCurrent()) return false;
    if (voiceReady(settings.speech_voice)) return true;
    if ($('answer-dialog').open) $('answer-dialog').close();
    await showSettings();
    return false;
  },
  begin: () => speechInvoke('tts_begin'),
  synthesize: (text, generation) => speechInvoke('tts_synthesize', { text, generation, voice: settings.speech_voice }),
  stopEngine: () => speechInvoke('tts_stop'),
  onChange: state => {
    $('speech-player').hidden = state.phase === 'idle';
    $('speech-status').textContent = state.phase === 'error' ? state.error
      : `${state.label} · ${state.phase === 'preparing' ? 'Preparing audio…' : state.phase === 'paused' ? 'Paused' : 'Reading'}${state.total ? ` · ${state.index}/${state.total}` : ''}`;
    $('speech-pause').textContent = state.phase === 'paused' ? 'Resume' : 'Pause';
    $('speech-pause').disabled = state.phase === 'error';
    $('speech-stop').textContent = state.phase === 'error' ? 'Dismiss' : 'Stop';
  },
});
document.querySelector('.reader').append($('speech-home'));

async function refreshSpeechPack() {
  const status = await speechInvoke('tts_status');
  speechPack = status;
  const select = $('speech-voice');
  const ids = ['', ...(status.voices ?? []).map(voice => voice.id)];
  if (ids.join(',') !== Array.from(select.options, option => option.value).join(',')) {
    const draft = select.value;
    select.replaceChildren(...ids.map(id => new Option(id ? voiceName(id) : '---Select a Voice---', id)));
    select.value = ids.includes(draft) ? draft : '';
  }
  renderSpeechPack();
}
function renderSpeechPack() {
  const status = speechPack;
  const select = $('speech-voice');
  const id = select.value;
  const ready = voiceReady(id);
  const downloading = speechInstalling || status?.phase === 'installing';
  const extra = status?.voices?.find(voice => voice.id === id)?.size ?? 0;
  const bytes = status?.phase === 'installing' ? status.total : (status?.installed ? 0 : status?.total ?? 0) + extra;
  const downloaded = status?.phase === 'installing' ? status.downloaded : 0;
  const megabytes = value => (value / 1_000_000).toFixed(1);
  select.disabled = !status?.supported || downloading;
  $('apply-settings').disabled = savingSettings || !canApplyVoice();
  $('speech-install').hidden = !id || ready || downloading;
  $('speech-install').disabled = !status?.supported;
  $('speech-install').textContent = `Download voice · ${megabytes(bytes)} MB`;
  $('speech-remove').hidden = !status?.installed || downloading;
  $('speech-cancel').hidden = !downloading;
  $('speech-progress').hidden = !downloading;
  $('speech-progress').value = downloading && bytes ? Math.min(100, downloaded / bytes * 100) : 0;
  $('speech-pack-status').textContent = !status ? 'Open in the desktop app to set up read aloud.'
    : !status.supported ? 'Read aloud is not available for this operating system or CPU yet.'
    : downloading ? `${status.phase === 'installing' ? status.message || 'Downloading read aloud…' : 'Preparing download…'} ${megabytes(downloaded)} / ${megabytes(bytes)} MB`
    : ready ? `${voiceName(id)} installed. Ready to read offline.`
    : !id ? 'Select a voice to set up read aloud.'
    : !status.installed ? 'This first download includes the shared speech engine and English model.'
    : 'Download this voice to use it offline.';
}
$('speech-voice').addEventListener('change', () => {
  errorAt('speech-setup-error');
  renderSpeechPack();
});
async function readAloud(text, label) {
  await speech.play(text, label);
}
$('speak-selection').addEventListener('mousedown', event => event.preventDefault());
$('speak-selection').addEventListener('click', () => readAloud(reader.selection, captureContext(reader, 'selection').label));
$('speak-answer').addEventListener('click', () => readAloud($('answer').innerText, $('answer-kind').textContent));
$('speech-pause').addEventListener('click', () => speech.state.phase === 'paused' ? speech.resume() : speech.pause());
$('speech-stop').addEventListener('click', () => speech.stop());
$('speech-rate').addEventListener('change', event => speech.setRate(Number(event.target.value)));
$('speech-install').addEventListener('click', async () => {
  if (speechInstalling) return;
  const voice = $('speech-voice').value;
  speechInstalling = true;
  const version = ++speechInstallVersion;
  renderSpeechPack();
  errorAt('speech-setup-error');
  const poll = setInterval(() => refreshSpeechPack().catch(() => {}), 500);
  try { await refreshSpeechPack(); if (version === speechInstallVersion) await speechInvoke('tts_install', { voice }); }
  catch (error) { if (version === speechInstallVersion) errorAt('speech-setup-error', String(error)); }
  finally { clearInterval(poll); speechInstalling = false; await refreshSpeechPack().catch(error => errorAt('speech-setup-error', error)); }
});
$('speech-cancel').addEventListener('click', async () => {
  ++speechInstallVersion;
  $('speech-cancel').disabled = true;
  try { await speechInvoke('tts_cancel_install'); }
  catch (error) { errorAt('speech-setup-error', String(error)); }
  finally { $('speech-cancel').disabled = false; }
});
$('speech-remove').addEventListener('click', async () => {
  $('speech-remove').disabled = true;
  renderSpeechPack();
  try { await speech.stop(); await speechInvoke('tts_remove'); await refreshSpeechPack(); }
  catch (error) { errorAt('speech-setup-error', String(error)); }
  finally { $('speech-remove').disabled = false; renderSpeechPack(); }
});

function errorAt(id, error = '') {
  $(id).textContent = typeof error === 'string' ? error : error.message || String(error);
  $(id).hidden = !error;
}

function updateControls() {
  const ready = !!reader.pageCount && !reader.rendering;
  $('previous').disabled = !ready || reader.page <= 1;
  $('next').disabled = !ready || reader.page >= reader.pageCount;
  $('page-number').disabled = !ready;
  $('zoom-in').disabled = !ready || reader.scale >= 2.5;
  $('zoom-out').disabled = !ready || reader.scale <= 0.35;
  $('fit').disabled = !ready;
  $('page-number').value = reader.page;
  $('page-count').textContent = `of ${reader.pageCount || '—'}`;
  $('page-number').max = reader.pageCount || 1;
  $('zoom-label').textContent = `${Math.round(reader.scale * 100)}%`;
  $('current-page-badge').textContent = reader.pageCount ? `${reader.epub ? 'Section' : 'Page'} ${reader.page}` : '—';
  $('selection-badge').textContent = reader.selection ? `${reader.selection.length.toLocaleString()} characters` : 'No selection';
  $('selection-status').textContent = reader.selection ? `${reader.selection.length.toLocaleString()} characters selected` : 'Select a passage to explore it';
  for (const button of actions) {
    button.disabled = !ready || busy || (button.dataset.scope === 'selection' ? !reader.selection : !reader.text.trim());
  }
  for (const button of menuActions) button.disabled = !ready || busy || !menuSources?.[button.dataset.contextScope];
  $('send').disabled = busy;
  $('question').disabled = busy;
  $('copy').disabled = busy || !$('answer').textContent;
  $('expand-answer').disabled = $('copy').disabled;
  $('speak-answer').disabled = $('copy').disabled;
  $('speak-selection').disabled = !ready || !reader.selection;
  $('speak-context-selection').disabled = !ready || !menuSources?.selection;
  $('pdf-fullscreen').disabled = !readerFullscreen && !ready;
}

async function renderPage(number, scale = reader.scale, rememberZoom = false, position = null, anchor = null) {
  if (!reader.pageCount || !Number.isInteger(number) || number < 1 || number > reader.pageCount) {
    $('page-number').value = reader.page;
    return;
  }
  if (reader.epub && rememberZoom) position = { scroll_top: $('viewport').scrollTop };
  keyboardScroll.stop();
  const version = ++renderVersion;
  hideContextMenu();
  renderTask?.cancel();
  textLayer?.cancel();
  reader.rendering = true;
  reader.selection = '';
  reader.selectionRange = null;
  window.getSelection()?.removeAllRanges();
  updateControls();
  errorAt('reader-error');
  try {
    let text, target;
    if (reader.epub) {
      const body = reader.epub.readSection(number);
      const { article, anchors, imagesReady } = reader.epub.renderSection(number, body, (destination, fragment) => {
        if (!reader.rendering) renderPage(destination, reader.scale, false, null, fragment);
      });
      article.id = 'page';
      article.className = 'epub-section';
      article.style.fontSize = `${18 * scale}px`;
      await imagesReady;
      if (version !== renderVersion) return;
      showPage(article);
      text = article.innerText;
      if (anchor) target = anchors.get(anchor);
      if (anchor !== null && !target) target = article;
    } else {
      text = await renderPdfPage(number, scale, version);
      if (version !== renderVersion) return;
    }
    reader.page = number;
    reader.scale = scale;
    reader.text = text;
    $('viewport').scrollTop = position?.scroll_top ?? 0;
    $('viewport').scrollLeft = position?.scroll_left ?? 0;
    if (target) {
      target.tabIndex = -1;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start' });
    }
    reader.scroll_top = $('viewport').scrollTop;
    reader.scroll_left = $('viewport').scrollLeft;
    const label = `${reader.epub ? 'Section' : 'Page'} ${number} of ${reader.pageCount}`;
    $('document-status').textContent = reader.text.trim() ? `${label} · Text ready`
      : reader.epub ? label : `Page ${number} · No text layer (OCR needed)`;
    if (rememberZoom && !reader.epub) settings = { ...settings, zoom: scale };
    saveSession().catch(error => errorAt('reader-error', error));
  } catch (error) {
    if (version !== renderVersion || error.name === 'RenderingCancelledException' || error.name === 'AbortException') return;
    reader.text = '';
    errorAt('reader-error', error);
  } finally {
    if (version === renderVersion) {
      reader.rendering = false;
      updateControls();
    }
  }
}

function showPage(surface) {
  $('page').replaceWith(surface);
  $('empty').hidden = true;
  $('page-shell').hidden = false;
  $('page-shell').classList.toggle('epub-shell', Boolean(reader.epub));
}

async function renderPdfPage(number, scale, version) {
  const { TextLayer } = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (version !== renderVersion) return;
  const page = await reader.pdf.getPage(number);
  if (version !== renderVersion) return;
  const viewport = page.getViewport({ scale });
  if (viewport.width > 14000 || viewport.height > 14000) throw new Error('This page is too large at this zoom. Try zooming out.');
  const content = await page.getTextContent();
  if (version !== renderVersion) return;
  const surface = document.createElement('div');
  surface.className = 'pdf-page';
  surface.id = 'page';
  surface.style.width = `${viewport.width}px`;
  surface.style.height = `${viewport.height}px`;
  surface.style.setProperty('--scale-factor', scale);
  surface.style.setProperty('--total-scale-factor', scale);
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-label', `PDF page ${number}`);
  const ratio = Math.min(window.devicePixelRatio || 1, 2, Math.sqrt(16_000_000 / (viewport.width * viewport.height)));
  canvas.width = Math.floor(viewport.width * ratio);
  canvas.height = Math.floor(viewport.height * ratio);
  canvas.style.width = `${viewport.width}px`;
  canvas.style.height = `${viewport.height}px`;
  const layer = document.createElement('div');
  layer.className = 'textLayer';
  surface.append(canvas, layer);
  renderTask = page.render({ canvasContext: canvas.getContext('2d'), viewport, transform: [ratio, 0, 0, ratio, 0, 0] });
  await renderTask.promise;
  if (version !== renderVersion) return;
  // TextLayer measures font sizes through computed styles, so attach it before rendering.
  showPage(surface);
  textLayer = new TextLayer({ textContentSource: content, container: layer, viewport });
  await textLayer.render();
  return pageText(content);
}

function selectionLayer() {
  return reader.epub ? $('page') : $('page').querySelector('.textLayer');
}

function labelReader() {
  const format = reader.epub ? 'EPUB' : 'PDF';
  const unit = reader.epub ? 'section' : 'page';
  const title = reader.epub ? 'Section' : 'Page';
  $('previous').setAttribute('aria-label', `Previous ${unit}`);
  $('previous').title = `Previous ${unit} (h or ←)`;
  $('next').setAttribute('aria-label', `Next ${unit}`);
  $('next').title = `Next ${unit} (l or →)`;
  $('page-number-label').textContent = `${title} number`;
  $('navigation').setAttribute('aria-label', `${title} and zoom controls`);
  $('viewport').setAttribute('aria-label', `${format} ${unit}. Use j and k to scroll, h and l to change ${unit}s.`);
  $('current-page-heading').textContent = `Current ${unit}`;
  $('question').placeholder = `Ask about the selected text or ${unit}`;
  $('assistant-empty').textContent = `Select text to look up its meaning, or use the current ${unit} to get a summary or ask a question.`;
  $('pdf-context-menu').setAttribute('aria-label', `${format} AI actions`);
  for (const button of actions.filter(button => button.dataset.scope === 'page')) {
    const verb = button.dataset.action === 'ask' ? 'Ask' : 'Summarize';
    button.setAttribute('aria-label', `${verb} ${unit}`);
    button.querySelector('span').textContent = verb === 'Ask' || reader.epub ? `${verb} ${unit}` : verb;
  }
  for (const button of menuActions.filter(button => button.dataset.contextScope === 'page')) {
    const verb = button.dataset.contextAction === 'ask' ? 'Ask' : 'Summarize';
    button.querySelector('span').textContent = `${verb} current ${unit}`;
  }
  updateFitControl();
  updateRecolorControl();
  labelFullscreen();
}

function updateFitControl() {
  const fit = reader.epub ? 'Fit section width' : 'Fit page width';
  $('fit').setAttribute('aria-label', fit);
  $('fit').title = fit;
  if (reader.epub) $('fit').setAttribute('aria-pressed', String(reader.fitWidth));
  else $('fit').removeAttribute('aria-pressed');
  $('page-shell').classList.toggle('epub-fit', Boolean(reader.epub && reader.fitWidth));
}

function updateTabs() {
  $('pdf-tabs').hidden = tabs.length < 2;
  $('pdf-tabs').replaceChildren(...tabs.map(tab => {
    const item = document.createElement('div');
    item.className = 'pdf-tab';
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'pdf-tab-name';
    button.setAttribute('role', 'tab');
    button.setAttribute('aria-selected', String(tab === reader));
    button.tabIndex = tab === reader ? 0 : -1;
    button.setAttribute('aria-controls', 'viewport');
    button.textContent = tab.name;
    button.title = tab.path || tab.name;
    button.addEventListener('click', () => activateTab(tab));
    const close = document.createElement('button');
    close.type = 'button';
    close.className = 'pdf-tab-close';
    close.setAttribute('aria-label', `Close ${tab.name}`);
    close.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#i-close"/></svg>';
    close.addEventListener('click', () => closeTab(tab));
    item.append(button, close);
    return item;
  }));
}

function capturePosition() {
  if (!reader.pageCount || reader.rendering) return;
  reader.scroll_top = $('viewport').scrollTop;
  reader.scroll_left = $('viewport').scrollLeft;
}

function saveSession() {
  if (!window.__TAURI__?.core || restoringTabs) return Promise.resolve();
  let positions = settings.reading_positions;
  for (const tab of tabs) positions = rememberPage(positions, tab.documentId, tab.page, {
    path: tab.path, scroll_top: tab.scroll_top ?? 0, scroll_left: tab.scroll_left ?? 0, zoom: tab.scale,
    fit_width: tab.fitWidth,
  });
  return saveSettings({ reading_positions: positions, open_pdf_paths: tabs.filter(tab => tab.path).map(tab => tab.path), active_pdf_path: reader.path ?? null });
}

async function activateTab(tab, cancelLoad = true) {
  speech.stop();
  capturePosition();
  if (cancelLoad) {
    ++loadVersion;
    const task = loadingTask;
    loadingTask = null;
    task?.destroy();
  }
  hideContextMenu();
  if ($('answer-dialog').open) $('answer-dialog').close();
  ++aiVersion;
  busy = false;
  pendingQuestion = null;
  $('question-form').hidden = true;
  $('question').value = '';
  $('answer-card').hidden = true;
  $('assistant-empty').hidden = false;
  $('answer').textContent = '';
  $('answer').classList.remove('loading');
  errorAt('ai-error');
  reader = tab;
  labelReader();
  $('filename').textContent = tab.name;
  updateTabs();
  // Hide the previous document until this tab finishes rendering.
  $('page-shell').hidden = true;
  await renderPage(tab.page, tab.scale, false, { scroll_top: tab.scroll_top, scroll_left: tab.scroll_left });
}

async function closeTab(tab) {
  capturePosition();
  const index = tabs.indexOf(tab);
  if (index < 0) return;
  tabs.splice(index, 1);
  if (tab === reader) {
    keyboardScroll.stop();
    if (tabs.length) await activateTab(tabs[Math.min(index, tabs.length - 1)]);
    else {
      speech.stop();
      ++loadVersion;
      ++renderVersion;
      ++aiVersion;
      busy = false;
      renderTask?.cancel();
      textLayer?.cancel();
      reader = { pageCount: 0, documentId: '', page: 1, text: '', selection: '', scale: settings.zoom ?? 1, rendering: false };
      labelReader();
      $('filename').textContent = 'No document open';
      $('page-shell').hidden = true;
      $('empty').hidden = false;
      $('document-status').textContent = 'Local by default';
      $('answer-card').hidden = true;
      $('question-form').hidden = true;
      updateControls();
    }
  }
  updateTabs();
  tab.epub?.close();
  await tab.pdf?.loadingTask.destroy();
  saveSession().catch(error => errorAt('reader-error', error));
}

async function openFile(file, path = null) {
  if (!file) return;
  await settingsReady;
  const isEpub = /\.epub$/i.test(file.name);
  const format = isEpub ? 'EPUB' : 'PDF';
  if (!isEpub && !/\.pdf$/i.test(file.name)) return errorAt('reader-error', 'Choose a PDF or EPUB file.');
  if (file.size > 100 * 1024 * 1024) return errorAt('reader-error', `Please open a ${format} smaller than 100 MiB.`);
  const version = ++loadVersion;
  const previousTask = loadingTask;
  loadingTask = null;
  await previousTask?.destroy();
  let pdf, epub, task;
  try {
    const data = new Uint8Array(await file.arrayBuffer());
    const documentId = await documentKey(data);
    if (version !== loadVersion) return;
    const existing = tabs.find(tab => path ? tab.path === path : !tab.path && tab.name === file.name && tab.documentId === documentId);
    if (existing) { await activateTab(existing, false); return; }
    if (isEpub) epub = openEpub(data);
    else {
      const { getDocument, GlobalWorkerOptions } = await import('pdfjs-dist/legacy/build/pdf.mjs');
      if (version !== loadVersion) return;
      GlobalWorkerOptions.workerSrc = workerUrl;
      task = getDocument({
        data,
        cMapUrl: '/pdf-assets/cmaps/', cMapPacked: true,
        standardFontDataUrl: '/pdf-assets/standard_fonts/', wasmUrl: '/pdf-assets/wasm/',
        isEvalSupported: false,
      });
      loadingTask = task;
      // shortcut: encrypted documents are rejected; add a password dialog when encrypted PDFs are needed.
      task.onPassword = () => { task.destroy(); errorAt('reader-error', 'Password-protected PDFs are not supported yet. Open an unlocked copy.'); };
      pdf = await task.promise;
      if (version !== loadVersion) { await task.destroy(); return; }
    }
    const saved = settings.reading_positions.find(position => position.document_id === documentId && (position.path ?? null) === path)
      ?? settings.reading_positions.findLast(position => position.document_id === documentId);
    const pageCount = epub?.count ?? pdf.numPages;
    const page = lastPage(saved ? [saved] : [], saved?.document_id ?? documentId, pageCount);
    let defaultZoom = 1;
    if (epub) epub.readSection(page);
    else {
      const firstPage = await pdf.getPage(page);
      if (version !== loadVersion) { await task.destroy(); return; }
      defaultZoom = fitPdf(firstPage, 1.25);
    }
    const scale = saved?.zoom ?? (epub ? defaultZoom : settings.zoom ?? defaultZoom);
    const tab = { pdf, epub, pageCount, documentId, name: file.name, path, page, scale, text: '', selection: '', rendering: false,
      scroll_top: saved?.scroll_top ?? 0, scroll_left: saved?.scroll_left ?? 0, fitWidth: epub ? saved?.fit_width ?? false : undefined };
    tabs.push(tab);
    loadingTask = null;
    await activateTab(tab, false);
  } catch (error) {
    if (version !== loadVersion) return;
    await task?.destroy();
    epub?.close();
    errorAt('reader-error', error.name === 'PasswordException' ? 'Open an unlocked copy of this PDF.' : `Could not open this ${format}. ${error.message || ''}`);
  } finally {
    if (version === loadVersion) loadingTask = null;
  }
}

async function openNativeDocument(restore = false) {
  if (nativeOpening) return;
  nativeOpening = true;
  restoringTabs = restore;
  const failures = [];
  try {
    await settingsReady;
    const activePath = settings.active_pdf_path;
    const files = restore ? await window.__TAURI__.core.invoke('restore_pdf')
      : [await window.__TAURI__.core.invoke('choose_pdf')].filter(Boolean);
    for (const file of files) {
      try {
        const existing = tabs.find(tab => tab.path === file.path);
        if (existing) { await activateTab(existing); continue; }
        const bytes = await window.__TAURI__.core.invoke('read_selected_pdf', { path: file.path });
        const count = tabs.length;
        await openFile(new File([new Uint8Array(bytes)], file.name), file.path);
        if (tabs.length === count) failures.push(`${file.name}: ${$('reader-error').textContent}`);
      } catch (error) { failures.push(`${file.name}: ${error}`); }
    }
    if (restore) {
      const active = tabs.find(tab => tab.path === activePath);
      if (active) await activateTab(active);
    }
  } catch (error) {
    failures.push(String(error));
  } finally {
    restoringTabs = false;
    nativeOpening = false;
    if (tabs.length) await saveSession().catch(error => failures.push(String(error)));
    if (failures.length) errorAt('reader-error', `${restore ? 'Could not reopen documents' : 'Could not open document'}: ${failures.join('; ')}`);
  }
}

function requestOpenDocument() {
  if (window.__TAURI__?.core) openNativeDocument();
  else $('file').click();
}

function updateRecolorControl() {
  $('recolor-pdf').setAttribute('aria-pressed', String(settings.recolor_pdf));
  $('recolor-pdf').setAttribute('aria-label', reader.epub ? 'Invert EPUB colors' : 'Recolor PDF');
  const title = reader.epub ? 'Invert EPUB colors' : 'Recolor PDF for dark reading';
  $('recolor-pdf').title = `${settings.recolor_pdf ? 'Restore original colors' : title} (Ctrl+R)`;
}

function applySettings() {
  const theme = effectiveTheme(settings.theme, systemTheme.matches);
  document.documentElement.dataset.theme = theme;
  document.documentElement.dataset.recolorPdf = String(settings.recolor_pdf);
  updateRecolorControl();
  const label = `Switch to ${theme === 'dark' ? 'light' : 'dark'} mode`;
  $('theme-toggle').setAttribute('aria-label', label);
  $('theme-toggle').setAttribute('aria-pressed', String(theme === 'dark'));
  $('theme-toggle').title = label;
  $('theme-icon').setAttribute('href', theme === 'dark' ? '#i-sun' : '#i-moon');
  $('provider-label').textContent = settings.model || 'Connect your AI provider';
  $('provider-dot').classList.toggle('unconfigured', !settings.model);
}

async function restoreSettings() {
  try {
    if (window.__TAURI__?.core) settings = await settingsStore.load();
    reader.scale = settings.zoom ?? 1;
  } catch (error) { errorAt('reader-error', error); }
  applySettings();
  updateControls();
}

function saveSettings(patch, replaceUnreadable = false) {
  settings = { ...settings, ...patch };
  applySettings();
  return settingsStore.save(settings, replaceUnreadable);
}

async function showSettings() {
  await settingsReady;
  keyboardScroll.stop();
  for (const name of ['endpoint_url', 'api_key', 'model', 'theme', 'translation_language']) $('settings-form').elements[name].value = settings[name];
  $('reopen-last-pdf').checked = settings.reopen_last_pdf;
  errorAt('settings-error');
  const select = $('speech-voice');
  if (settings.speech_voice && !Array.from(select.options).some(option => option.value === settings.speech_voice)) {
    select.add(new Option(voiceName(settings.speech_voice), settings.speech_voice));
  }
  select.value = settings.speech_voice;
  renderSpeechPack();
  $('settings-dialog').showModal();
  refreshSpeechPack().catch(error => {
    $('speech-pack-status').textContent = String(error?.message || error);
    $('speech-install').disabled = true;
  });
}

function validateSettings(input) {
  if (!input.translation_language || /[\u0000-\u001f\u007f-\u009f]/.test(input.translation_language)) {
    throw new Error('Enter a translation language.');
  }
  if (!input.endpoint_url && !input.model && !input.api_key) return;
  let url;
  try { url = new URL(input.endpoint_url); } catch { throw new Error('Enter a valid endpoint URL.'); }
  const loopback = url.hostname === 'localhost' || url.hostname === '[::1]' || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) throw new Error('Use HTTPS, or HTTP for localhost.');
  if (url.username || url.password || url.search || url.hash) throw new Error('Use an endpoint without credentials, query, or fragment.');
  if (!input.model) throw new Error('Enter a model name.');
}

async function runAI(action, source, question = '', popup = false) {
  if (busy) return;
  speech.stop();
  if (!settings.endpoint_url || !settings.model) {
    errorAt(readerFullscreen ? 'reader-error' : 'ai-error', 'Connect your AI provider, then choose the action again.');
    showSettings();
    return;
  }
  if (!window.__TAURI__?.core) return errorAt(readerFullscreen ? 'reader-error' : 'ai-error', 'AI requests run through the Rust desktop app. Start it with npm run desktop.');
  const version = ++aiVersion;
  busy = true;
  errorAt('ai-error');
  $('assistant-empty').hidden = true;
  $('answer-card').hidden = false;
  const translating = action === 'translate';
  $('answer-kind').textContent = translating ? 'Meaning' : action === 'summarize' ? 'Summary' : 'Answer';
  $('answer').dir = translating ? 'auto' : '';
  $('answer-source').textContent = `${source.label} · ${settings.model}`;
  $('asked-question').textContent = question;
  $('asked-question').hidden = !question;
  $('answer').textContent = 'Reading between the lines…';
  $('answer').classList.add('loading');
  if (popup) showAnswerPopup();
  updateControls();
  try {
    const { endpoint_url, api_key, model, translation_language } = settings;
    const request = { endpoint_url, api_key, model, action, text: source.text, question };
    if (translating) {
      request.translation_language = translation_language;
      if (source.sentence) request.sentence = source.sentence;
    }
    const answer = await window.__TAURI__.core.invoke('complete', { request });
    if (version === aiVersion) {
      if (translating) $('answer').textContent = answer;
      else $('answer').innerHTML = markdown.render(answer);
    }
  } catch (error) {
    if (version === aiVersion) {
      $('answer').textContent = '';
      errorAt('ai-error', String(error));
    }
  } finally {
    if (version === aiVersion) {
      busy = false;
      $('answer').classList.remove('loading');
      updateControls();
    }
  }
}

for (const id of ['open', 'open-empty']) $(id).addEventListener('click', requestOpenDocument);
$('file').addEventListener('change', event => { openFile(event.target.files[0]); event.target.value = ''; });
$('previous').addEventListener('click', () => renderPage(reader.page - 1));
$('next').addEventListener('click', () => renderPage(reader.page + 1));
$('page-number').addEventListener('change', event => renderPage(Number(event.target.value)));
$('zoom-in').addEventListener('click', () => renderPage(reader.page, Math.min(2.5, reader.scale + 0.15), true));
$('zoom-out').addEventListener('click', () => renderPage(reader.page, Math.max(0.35, reader.scale - 0.15), true));
function fitPdf(page, max = 2.5) {
  return Math.max(0.35, Math.min(max, ($('viewport').clientWidth - 64) / page.getViewport({ scale: 1 }).width));
}

$('fit').addEventListener('click', async () => {
  if (reader.epub) {
    reader.fitWidth = !reader.fitWidth;
    updateFitControl();
    capturePosition();
    saveSession().catch(error => errorAt('reader-error', error));
    return;
  }
  const tab = reader;
  const page = await tab.pdf.getPage(tab.page);
  if (reader === tab) renderPage(reader.page, fitPdf(page), true);
});
document.addEventListener('selectionchange', () => {
  const selection = window.getSelection();
  if (reader.rendering) return;
  const layer = selectionLayer();
  if (selection?.isCollapsed && !layer?.contains(selection.anchorNode)) return;
  reader.selection = selectionText(selection, layer);
  reader.selectionRange = reader.selection && selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  updateControls();
});
function activateAI(action, source, popup = false) {
  errorAt('ai-error');
  if (action === 'ask') {
    pendingQuestion = source;
    $('question-form').hidden = false;
    $('question-source').textContent = source.label;
    if (popup) showAnswerPopup(true);
    $('question').focus();
  } else {
    runAI(action, source, '', popup);
  }
}
for (const button of actions) {
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => {
    try {
      const source = captureContext(reader, button.dataset.scope);
      if (button.dataset.action === 'translate') source.sentence = selectionSentence(reader.selectionRange, selectionLayer());
      activateAI(button.dataset.action, source);
    } catch (error) { errorAt('ai-error', error); }
  });
}
$('question-form').addEventListener('submit', event => {
  event.preventDefault();
  if (pendingQuestion && $('question').value.trim()) runAI('ask', pendingQuestion, $('question').value.trim(), readerFullscreen || $('answer-dialog').open);
});
$('question').addEventListener('keydown', event => {
  if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') { event.preventDefault(); $('question-form').requestSubmit(); }
});
for (const id of ['settings', 'provider']) $(id).addEventListener('click', showSettings);
for (const id of ['close-settings', 'cancel-settings']) $(id).addEventListener('click', () => $('settings-dialog').close());
$('settings-dialog').addEventListener('close', () => { $('api-key').value = ''; });
$('settings-form').addEventListener('submit', async event => {
  event.preventDefault();
  const input = Object.fromEntries(new FormData(event.target));
  for (const key in input) input[key] = input[key].trim();
  input.reopen_last_pdf = $('reopen-last-pdf').checked;
  if (savingSettings || !canApplyVoice()) return;
  input.speech_voice = $('speech-voice').value;
  savingSettings = true;
  renderSpeechPack();
  try {
    validateSettings(input);
    if (input.speech_voice !== settings.speech_voice) await speech.stop();
    await saveSettings(input, true);
    $('settings-dialog').close();
  } catch (error) { errorAt('settings-error', error); }
  finally { savingSettings = false; renderSpeechPack(); }
});
$('theme-toggle').addEventListener('click', async () => {
  await settingsReady;
  try {
    await saveSettings({ theme: effectiveTheme(settings.theme, systemTheme.matches) === 'dark' ? 'light' : 'dark' });
  } catch (error) { errorAt('reader-error', error); }
});
async function toggleReaderRecolor() {
  await settingsReady;
  try { await saveSettings({ recolor_pdf: !settings.recolor_pdf }); }
  catch (error) { errorAt('reader-error', error); }
}
$('recolor-pdf').addEventListener('click', toggleReaderRecolor);
function labelFullscreen() {
  const label = `${readerFullscreen ? 'Exit ' : ''}${reader.epub ? 'EPUB' : 'PDF'} fullscreen`;
  $('pdf-fullscreen').setAttribute('aria-label', label);
  $('pdf-fullscreen').title = `${label} (${readerFullscreen ? 'Esc / ' : ''}F11)`;
}

function applyFullscreen(fullscreen) {
  keyboardScroll.stop();
  hideContextMenu();
  readerFullscreen = fullscreen;
  document.documentElement.dataset.readerFullscreen = String(fullscreen);
  $('pdf-fullscreen').setAttribute('aria-pressed', String(fullscreen));
  $('fullscreen-icon').setAttribute('href', fullscreen ? '#i-collapse' : '#i-expand');
  labelFullscreen();
  updateControls();
}
async function setReaderFullscreen(fullscreen) {
  if (fullscreenChanging || (fullscreen && (!reader.pageCount || reader.rendering))) return;
  fullscreenChanging = true;
  try {
    if (desktopWindow) await desktopWindow.setFullscreen(fullscreen);
    else if (fullscreen) await document.querySelector('.reader').requestFullscreen();
    else if (document.fullscreenElement) await document.exitFullscreen();
    applyFullscreen(fullscreen);
  } catch (error) { errorAt('reader-error', `Could not change fullscreen mode. ${error}`); }
  finally { fullscreenChanging = false; }
}
$('pdf-fullscreen').addEventListener('click', () => setReaderFullscreen(!readerFullscreen));
document.addEventListener('fullscreenchange', () => {
  if (!desktopWindow) applyFullscreen(!!document.fullscreenElement);
});
if (desktopWindow) {
  const syncFullscreen = () => {
    if (!fullscreenChanging) desktopWindow.isFullscreen().then(applyFullscreen).catch(error => errorAt('reader-error', String(error)));
  };
  desktopWindow.onResized(syncFullscreen).then(syncFullscreen).catch(error => errorAt('reader-error', String(error)));
}
systemTheme.addEventListener('change', () => { if (settings.theme === 'system') applySettings(); });
$('copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText($('answer').innerText); $('copy').title = 'Copied'; }
  catch { errorAt($('answer-dialog').open ? 'expanded-error' : 'ai-error', 'Clipboard access is unavailable. Select and copy the answer text.'); }
});
function showAnswerPopup(includeQuestion = false) {
  keyboardScroll.stop();
  errorAt('expanded-error');
  $('answer-dialog-title').textContent = includeQuestion ? `Ask about ${reader.epub ? 'EPUB' : 'PDF'}` : 'AI response';
  if (includeQuestion) $('expanded-content').prepend($('question-form'));
  $('expanded-content').append($('ai-error'), $('answer-card'));
  $('answer-dialog').append($('speech-player'));
  if (!$('answer-dialog').open) $('answer-dialog').showModal();
  $('expanded-content').scrollTop = 0;
}
$('expand-answer').addEventListener('click', () => showAnswerPopup());
$('close-answer').addEventListener('click', () => $('answer-dialog').close());
$('answer-dialog').addEventListener('close', () => {
  keyboardScroll.stop();
  $('speech-home').append($('speech-player'));
  $('answer-area').before($('question-form'), $('ai-error'));
  $('answer-area').append($('answer-card'));
  (readerFullscreen ? $('viewport') : $('answer-card').hidden ? $('question') : $('expand-answer')).focus();
});

function hideContextMenu() {
  $('pdf-context-menu').hidden = true;
  menuSources = null;
}
$('speak-context-selection').addEventListener('mousedown', event => event.preventDefault());
$('speak-context-selection').addEventListener('click', () => {
  const source = menuSources?.selection;
  hideContextMenu();
  if (source) readAloud(source.text, source.label);
});
let pdfDragStart;
function pdfCaret(x, y, span) {
  const caret = document.caretPositionFromPoint?.(x, y);
  const range = caret ? null : document.caretRangeFromPoint?.(x, y);
  const node = caret?.offsetNode ?? range?.startContainer;
  if (node?.nodeType === Node.TEXT_NODE && span.contains(node)) {
    return { node, offset: caret?.offset ?? range.startOffset };
  }
}

$('viewport').addEventListener('mousedown', event => {
  const layer = selectionLayer();
  if (event.button === 2 && selectionText(window.getSelection(), layer)) event.preventDefault();
  if (event.button !== 0) return;
  pdfDragStart = null;
  if (reader.epub || reader.rendering || !layer) return;
  const x = event.clientX;
  const y = event.clientY;
  const span = event.target.closest('.textLayer span[role="presentation"]');
  const origin = span ? pdfCaret(x, y, span) : pdfTextEdge(x, y);
  if (!origin) return;
  const selection = window.getSelection();
  const anchor = event.shiftKey && layer.contains(selection?.anchorNode)
    ? { node: selection.anchorNode, offset: selection.anchorOffset } : origin;
  pdfDragStart = { anchor, focus: origin, x, y, managed: !span, multiClick: event.detail > 1 && !event.shiftKey };
});
function pdfTextEdge(x, y) {
  // PDF.js positions each text run separately, so blank space has no native line endpoint.
  let endpoint, bestDistance = Infinity;
  for (const span of textLayer?.textDivs ?? []) {
    const node = span.firstChild;
    if (!node?.data?.trim()) continue;
    const { left, right, top, bottom, height, width } = span.getBoundingClientRect();
    const verticalGap = Math.max(top - y, y - bottom, 0);
    if (!width || verticalGap > height / 2) continue;
    if (!verticalGap && x >= left && x <= right) return;
    const distance = Math.hypot(Math.max(left - x, x - right, 0), verticalGap);
    if (distance >= bestDistance) continue;
    bestDistance = distance;
    endpoint = { node, offset: (x > (left + right) / 2) !== (span.dir === 'rtl') ? node.length : 0 };
  }
  return endpoint;
}

function extendPdfDrag(event, start) {
  const layer = selectionLayer();
  if (!start || reader.epub || reader.rendering || !$('viewport').contains(event.target)
    || !layer?.contains(start.anchor.node) || Math.hypot(event.clientX - start.x, event.clientY - start.y) < 4) return;

  const span = event.target.closest('.textLayer span[role="presentation"]');
  const endpoint = span ? pdfCaret(event.clientX, event.clientY, span) : pdfTextEdge(event.clientX, event.clientY);
  if (span && !start.managed) {
    if (endpoint) start.focus = endpoint;
    const selection = window.getSelection();
    if (start.multiClick && selection?.anchorNode === start.anchor.node && !selection.isCollapsed) {
      start.anchor.offset = selection.anchorOffset;
    }
    return;
  }
  if (endpoint) start.focus = endpoint;
  start.managed = true;
  event.preventDefault();
  showPdfDragSelection(start);
}

function showPdfDragSelection({ anchor, focus }) {
  const selection = window.getSelection();
  if (!selection) return;
  if (selection.anchorNode !== anchor.node || selection.anchorOffset !== anchor.offset
    || selection.focusNode !== focus.node || selection.focusOffset !== focus.offset) {
    selection.setBaseAndExtent(anchor.node, anchor.offset, focus.node, focus.offset);
  }
}
$('viewport').addEventListener('mousemove', event => {
  if (pdfDragStart && (event.buttons & 1)) extendPdfDrag(event, pdfDragStart);
});
document.addEventListener('mouseup', event => {
  if (event.button !== 0) return;
  const start = pdfDragStart;
  extendPdfDrag(event, start);
  if (start?.managed && (start.anchor.node !== start.focus.node || start.anchor.offset !== start.focus.offset)) {
    // WebKit can reset the native drag range after dispatching mouseup.
    requestAnimationFrame(() => {
      if (!pdfDragStart && !reader.rendering && selectionLayer()?.contains(start.anchor.node)) showPdfDragSelection(start);
    });
  }
  pdfDragStart = null;
});
$('viewport').addEventListener('contextmenu', event => {
  if (!readerFullscreen || !reader.pageCount) return;
  event.preventDefault();
  if (reader.rendering) return;
  keyboardScroll.stop();
  const selection = window.getSelection();
  const layer = selectionLayer();
  menuSources = captureAvailableContexts({ ...reader, selection: selectionText(selection, layer) });
  if (menuSources.selection && selection.rangeCount) {
    menuSources.selection.sentence = selectionSentence(selection.getRangeAt(0), layer);
  }
  const menu = $('pdf-context-menu');
  menu.hidden = false;
  updateControls();
  const bounds = menu.getBoundingClientRect();
  const viewport = $('viewport').getBoundingClientRect();
  const x = event.clientX || viewport.left + 24;
  const y = event.clientY || viewport.top + 24;
  menu.style.left = `${Math.max(8, Math.min(x, window.innerWidth - bounds.width - 8))}px`;
  menu.style.top = `${Math.max(8, Math.min(y, window.innerHeight - bounds.height - 8))}px`;
  (menu.querySelector('button:not(:disabled)') || menu).focus({ preventScroll: true });
});
for (const button of menuActions) {
  button.addEventListener('mousedown', event => event.preventDefault());
  button.addEventListener('click', () => {
    const source = menuSources?.[button.dataset.contextScope];
    hideContextMenu();
    if (source) activateAI(button.dataset.contextAction, source, true);
  });
}
document.addEventListener('pointerdown', event => {
  if (!$('pdf-context-menu').contains(event.target)) hideContextMenu();
});
$('viewport').addEventListener('scroll', hideContextMenu);
window.addEventListener('resize', hideContextMenu);
window.addEventListener('blur', hideContextMenu);
$('pdf-context-menu').addEventListener('keydown', event => {
  const items = [...menuActions, $('speak-context-selection')].sort((a, b) => a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1).filter(button => !button.disabled);
  const index = items.indexOf(document.activeElement);
  let next;
  if (event.key === 'ArrowDown') next = index < 0 ? 0 : (index + 1) % items.length;
  else if (event.key === 'ArrowUp') next = index < 0 ? items.length - 1 : (index - 1 + items.length) % items.length;
  else if (event.key === 'Home') next = 0;
  else if (event.key === 'End') next = items.length - 1;
  else if (event.key === 'Tab') { hideContextMenu(); $('viewport').focus(); }
  else return;
  event.preventDefault();
  event.stopPropagation();
  items[next]?.focus();
});
document.addEventListener('keydown', event => {
  if (!$('pdf-context-menu').hidden) {
    if (event.key === 'Escape') {
      event.preventDefault(); hideContextMenu(); $('viewport').focus(); return;
    }
    if (event.key === 'F11' || event.ctrlKey || event.metaKey) hideContextMenu();
    else return;
  }
  if (handleFullscreenKey(event, readerFullscreen, setReaderFullscreen, !!document.querySelector('dialog[open]'))) return;
  if (handleRecolorKey(event, toggleReaderRecolor)) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'o') { event.preventDefault(); requestOpenDocument(); }
  const answerOpen = $('answer-dialog').open;
  if (!answerOpen && (!reader.pageCount || reader.rendering)) return;
  handleReaderKey(event, (direction, repeat) => {
    keyboardScroll.press(answerOpen ? $('expanded-content') : $('viewport'), direction, repeat);
  }, direction => {
    if (!answerOpen) renderPage(reader.page + direction);
  }, () => {
    const layer = selectionLayer();
    if (layer && reader.text.trim()) window.getSelection()?.selectAllChildren(layer);
  });
});
document.addEventListener('keyup', event => keyboardScroll.release(event.key));
document.addEventListener('focusin', event => {
  if (event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) keyboardScroll.stop();
});
window.addEventListener('blur', keyboardScroll.stop);
applySettings();
const settingsReady = restoreSettings();
settingsReady.then(() => {
  if (window.__TAURI__?.core && settings.reopen_last_pdf && (settings.open_pdf_paths?.length || (settings.open_pdf_paths === null && settings.last_pdf_path))) openNativeDocument(true);
});

$('pdf-tabs').addEventListener('keydown', event => {
  if (event.target.getAttribute('role') !== 'tab') return;
  const index = tabs.indexOf(reader);
  const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
    : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
    : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : null;
  if (next === null) return;
  event.preventDefault();
  activateTab(tabs[next]);
  $('pdf-tabs').querySelector('[aria-selected="true"]').focus();
});
$('viewport').addEventListener('scroll', () => {
  if (!reader.pageCount || reader.rendering) return;
  capturePosition();
  clearTimeout(positionTimer);
  positionTimer = setTimeout(() => saveSession().catch(error => errorAt('reader-error', error)), 200);
});
if (desktopWindow?.onCloseRequested) desktopWindow.onCloseRequested(async event => {
  event.preventDefault();
  await speech.stop();
  if (closeSaveFailed) { await desktopWindow.destroy(); return; }
  clearTimeout(positionTimer);
  capturePosition();
  try {
    await settingsReady;
    if (tabs.length) await saveSession();
    await settingsStore.flush();
    await desktopWindow.destroy();
  } catch (error) {
    closeSaveFailed = true;
    errorAt('reader-error', `${error} Close again to exit without saving the latest position.`);
  }
});
