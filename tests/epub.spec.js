import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { strToU8, unzipSync, zipSync } from 'fflate';

const fixture = fileURLToPath(new URL('./fixtures/field-notes.epub', import.meta.url));
const pdf = fileURLToPath(new URL('./fixtures/reading.pdf', import.meta.url));
const realBook = process.env.FOLIO_EPUB_FIXTURE;
const status = page => page.locator('#document-status');
const reader = page => page.locator('#viewport');
const selectFile = (page, file) => page.locator('#file').setInputFiles(file);
const scrollTop = page => reader(page).evaluate(element => element.scrollTop);
const isOutsideRequest = url => /^(https?|file):/.test(url) && !url.startsWith('http://127.0.0.1:1420/');

test('an EPUB opens offline and supports section links, images, zoom, keyboard and fullscreen', async ({ page }) => {
  await page.goto('/');
  const requests = [];
  page.on('request', request => {
    if (isOutsideRequest(request.url())) requests.push(request.url());
  });
  await selectFile(page, fixture);
  await expect(status(page)).toContainText('Section 1 of 3');
  await expect(page.getByRole('img', { name: 'Field Notes cover' })).toBeVisible();
  expect(await page.getByRole('img', { name: 'Field Notes cover' }).evaluate(img => img.naturalWidth)).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Previous section' })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Invert EPUB colors' })).toBeEnabled();
  await page.getByRole('button', { name: 'Next section' }).click();
  await page.getByRole('link', { name: 'The river bank' }).press('Enter');
  await expect(status(page)).toContainText('Section 3 of 3');
  await expect(page.getByRole('heading', { name: 'The river bank' })).toBeFocused();
  expect(await scrollTop(page)).toBeGreaterThan(400);
  await expect(page.getByRole('button', { name: 'Next section' })).toBeDisabled();
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.locator('#zoom-label')).toHaveText('115%');
  await page.getByRole('button', { name: 'Zoom out' }).click();
  await expect(page.locator('#zoom-label')).toHaveText('100%');
  await page.getByRole('button', { name: 'EPUB fullscreen', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Exit EPUB fullscreen' })).toBeVisible();
  await reader(page).press('h');
  await expect(status(page)).toContainText('Section 2 of 3');
  await reader(page).press('Escape');
  await expect(page.getByRole('button', { name: 'EPUB fullscreen', exact: true })).toBeVisible();
  expect(requests).toEqual([]);
});

test('Select All selects the complete current EPUB section', async ({ page }) => {
  await page.goto('/');
  await selectFile(page, fixture);
  await expect(status(page)).toContainText('Section 1 of 3');
  await page.getByRole('button', { name: 'Next section' }).click();
  await expect(status(page)).toContainText('Section 2 of 3');
  const section = reader(page).getByRole('article');
  const normalize = text => text.replace(/\s+/g, ' ').trim();
  await reader(page).press('Control+a');
  expect(normalize(await page.evaluate(() => getSelection().toString()))).toBe(normalize(await section.innerText()));
});

test('EPUB fit width fills the reader at the current text zoom and follows window resizing', async ({ page }) => {
  await page.goto('/');
  await selectFile(page, fixture);
  await expect(status(page)).toContainText('Section 1 of 3');
  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.locator('#zoom-label')).toHaveText('115%');
  const section = reader(page).getByRole('article');
  const width = () => section.evaluate(element => element.offsetWidth);
  const availableWidth = () => reader(page).evaluate(element => element.clientWidth - 64);
  const normalWidth = await width();
  const fit = page.locator('#fit');
  await fit.click();
  await expect(page.locator('#zoom-label')).toHaveText('115%');
  await expect(fit).toHaveAccessibleName('Fit section width');
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  expect(await width()).toBe(await availableWidth());
  expect(await width()).toBeGreaterThan(normalWidth);

  await page.setViewportSize({ width: 1230, height: 860 });
  expect(await width()).toBe(await availableWidth());
  await page.getByRole('button', { name: 'Next section' }).click();
  await expect(status(page)).toContainText('Section 2 of 3');
  expect(await width()).toBe(await availableWidth());
  await fit.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'false');
  expect(await width()).toBe(normalWidth);
  await expect(page.locator('#zoom-label')).toHaveText('115%');
});

test('native EPUB and PDF tabs retain separate positions and restore the active tab', async ({ page }) => {
  await page.addInitScript(files => {
    let next = 0;
    window.calls = [];
    let fullscreen = false;
    window.Audio = class {
      async play() {}
      pause() {}
      removeAttribute() {}
      load() {}
    };
    const documents = files.map(({ name }) => ({ name, path: `/test/${name}` }));
    window.__TAURI__ = { window: { getCurrentWindow: () => ({
      isFullscreen: async () => fullscreen,
      setFullscreen: async value => { fullscreen = value; },
      onResized: async () => () => {},
    }) }, core: { invoke: async (command, args) => {
      if (command === 'load_settings') return JSON.parse(sessionStorage.getItem('settings') ?? '{"endpoint_url":"https://example.com/v1","model":"test-model","speech_voice":"alba"}');
      if (command === 'save_settings') { sessionStorage.setItem('settings', JSON.stringify(args.settings)); return; }
      if (command === 'choose_pdf') return documents[next++];
      if (command === 'restore_pdf') {
        return JSON.parse(sessionStorage.getItem('settings')).open_pdf_paths.map(path => documents.find(file => file.path === path));
      }
      if (command === 'read_selected_pdf') return new Uint8Array(files.find(file => args.path.endsWith('/' + file.name)).bytes).buffer;
      if (command === 'tts_status') return { installed: true, supported: true, phase: 'idle', downloaded: 0, total: 0, voices: [{ id: 'alba', size: 6244152, installed: true }] };
      if (command === 'tts_begin') return 1;
      if (command === 'tts_stop') return;
      window.calls.push({ command, ...args });
      if (command === 'tts_synthesize') return new Uint8Array([0]).buffer;
      if (command === 'complete') return 'A response.';
    } } };
  }, [
    { name: 'reading.pdf', bytes: [...readFileSync(pdf)] },
    { name: 'field-notes.epub', bytes: [...readFileSync(fixture)] },
    { name: 'field-notes.epub', bytes: [...readFileSync(fixture)] },
  ]);
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Open PDF or EPUB' });
  await open.click();
  await expect(status(page)).toContainText('Page 1 of 3');
  await page.getByRole('button', { name: 'Next page' }).click();
  await expect(status(page)).toContainText('Page 2 of 3');
  const pdfZoom = await page.locator('#zoom-label').textContent();
  await open.click();
  await expect(status(page)).toContainText('Section 1 of 3');
  await page.getByRole('spinbutton', { name: 'Section number' }).fill('3');
  await page.getByRole('spinbutton', { name: 'Section number' }).press('Tab');
  await expect(status(page)).toContainText('Section 3 of 3');
  expect(await page.evaluate(() => window.calls)).toEqual([]);

  const passage = 'The river changed course overnight.';
  await page.getByText(passage, { exact: true }).evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    getSelection().removeAllRanges();
    getSelection().addRange(range);
  });
  const selectedSummary = page.getByRole('button', { name: 'Summarize', exact: true });
  await selectedSummary.click();
  await expect(page.locator('#answer-source')).toContainText('Selection · Section 3');
  await page.getByRole('button', { name: 'Read selection aloud', exact: true }).click();
  await expect(page.locator('#speech-status')).toContainText('Selection · Section 3');
  await expect.poll(() => page.evaluate(() => window.calls.find(call => call.command === 'tts_synthesize')?.text)).toBe(passage);

  await page.getByRole('button', { name: 'Summarize section' }).click();
  await expect(page.locator('#answer-source')).toContainText('Section 3 · test-model');
  await page.getByRole('button', { name: 'Ask section' }).click();
  await page.getByLabel('Your question').fill('What did we find?');
  await page.getByRole('button', { name: 'Send question' }).click();
  await expect(page.locator('#answer')).toHaveText('A response.');
  const summaries = await page.evaluate(() => window.calls.filter(call => call.command === 'complete').map(call => call.request));
  expect(summaries.map(({ action }) => action)).toEqual(['summarize', 'summarize', 'ask']);
  expect(summaries[0].text).toBe(passage);
  expect(summaries[1].text).toContain('We found smooth stones.');
  expect(summaries[1].text).not.toContain('Contents');
  expect(summaries[2]).toMatchObject({ text: summaries[1].text, question: 'What did we find?' });

  await page.getByRole('button', { name: 'Zoom in' }).click();
  await expect(page.locator('#zoom-label')).toHaveText('115%');
  const fit = page.getByRole('button', { name: 'Fit section width' });
  await fit.click();
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  const invert = page.getByRole('button', { name: 'Invert EPUB colors' });
  const section = reader(page).getByRole('article');
  await invert.click();
  await expect(invert).toHaveAttribute('aria-pressed', 'true');
  await expect(section).toHaveCSS('filter', 'invert(0.9) hue-rotate(180deg)');
  await reader(page).press('Control+r');
  await expect(section).toHaveCSS('filter', 'none');
  await invert.click();
  await reader(page).evaluate(element => { element.scrollTop = 500; });
  await page.getByRole('tab', { name: 'reading.pdf' }).click();
  await expect(status(page)).toContainText('Page 2 of 3');
  await expect(page.getByRole('button', { name: 'Fit page width' })).not.toHaveAttribute('aria-pressed');
  await expect(page.locator('#zoom-label')).toHaveText(pdfZoom);
  await open.click();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.getByRole('tab', { name: 'field-notes.epub' })).toHaveAttribute('aria-selected', 'true');
  await expect.poll(() => scrollTop(page)).toBe(500);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'field-notes.epub' })).toHaveAttribute('aria-selected', 'true');
  await expect(status(page)).toContainText('Section 3 of 3');
  await expect(page.locator('#zoom-label')).toHaveText('115%');
  await expect(fit).toHaveAttribute('aria-pressed', 'true');
  await expect(invert).toHaveAttribute('aria-pressed', 'true');
  await expect(section).toHaveCSS('filter', 'invert(0.9) hue-rotate(180deg)');
  await expect.poll(() => scrollTop(page)).toBe(500);
});

test('malformed, encrypted, fixed-layout and over-limit books leave the current document usable', async ({ page }) => {
  await page.goto('/');
  await selectFile(page, fixture);
  await expect(status(page)).toContainText('Section 1 of 3');
  const original = unzipSync(readFileSync(fixture));
  const packagePath = 'Book/package.opf';
  const fixed = Buffer.from(original[packagePath]).toString().replace('</metadata>', '<meta property="rendition:layout">pre-paginated</meta></metadata>');
  const cases = [
    [Buffer.from('bad archive'), 'Could not open this EPUB'],
    [zipSync({ ...original, 'META-INF/encryption.xml': strToU8('<encryption/>') }), 'Open an unlocked copy'],
    [zipSync({ ...original, [packagePath]: strToU8(fixed) }), 'Fixed-layout EPUBs'],
    [zipSync({ ...original, 'large': new Uint8Array(24 * 1024 * 1024 + 1) }), 'archive expands beyond'],
    [zipSync({ ...original, '../outside.txt': strToU8('outside') }), 'Invalid path'],
  ];
  for (const [buffer, message] of cases) {
    await selectFile(page, { name: 'invalid.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(buffer) });
    await expect(page.locator('#reader-error')).toContainText(message);
    await expect(status(page)).toContainText('Section 1 of 3');
  }
  await page.getByRole('button', { name: 'Next section' }).click();
  await expect(status(page)).toContainText('Section 2 of 3');
  await expect(page.locator('#reader-error')).toBeHidden();
});

test('book content cannot execute scripts, load outside assets or apply publisher styles', async ({ page }) => {
  await page.goto('/');
  const outside = [];
  await page.route(/example\.com|private-image\.png/, route => { outside.push(route.request().url()); return route.abort(); });
  const files = unzipSync(readFileSync(fixture));
  files['Book/cover.xhtml'] = strToU8(`<html xmlns="http://www.w3.org/1999/xhtml">
    <head><link rel="stylesheet" href="https://example.com/print.css"/></head>
    <body><h1 style="display:none" id="open">Readable heading</h1>
    <script>window.bookScriptRan = true</script><img src="https://example.com/cover.png" alt="Remote cover"/>
    <img src="../../private-image.png" alt="Outside the archive"/>
    <a href="https://example.com/">Publisher site</a></body></html>`);
  await selectFile(page, { name: 'untrusted.epub', mimeType: 'application/epub+zip', buffer: Buffer.from(zipSync(files)) });
  await expect(status(page)).toContainText('Section 1 of 3');
  await expect(page.getByRole('heading', { name: 'Readable heading' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Open PDF or EPUB' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Publisher site' })).toHaveCount(0);
  await expect(reader(page).getByRole('img')).toHaveCount(0);
  expect(await page.evaluate(() => window.bookScriptRan)).toBeUndefined();
  expect(outside).toEqual([]);
});

test('the supplied book opens with an offline cover and all 35 sections', async ({ page }) => {
  test.skip(!realBook, 'Set FOLIO_EPUB_FIXTURE to run the supplied-book test');
  await page.goto('/');
  const outside = [];
  page.on('request', request => {
    if (isOutsideRequest(request.url())) outside.push(request.url());
  });
  await selectFile(page, realBook);
  await expect(status(page)).toContainText('Section 1 of 35');
  const cover = page.getByRole('img', { name: /Cover: Modern Etiquette For Dummies/ });
  expect(await cover.evaluate(image => image.naturalWidth)).toBeGreaterThan(0);
  const number = page.getByRole('spinbutton', { name: 'Section number' });
  await number.fill('3');
  await number.press('Tab');
  await expect(status(page)).toContainText('Section 3 of 35');
  const link = page.locator('#page a[href]').filter({ hasText: /Introduction/ }).first();
  await link.click();
  await expect(status(page)).toContainText('Section 4 of 35');
  for (let section = 5; section <= 35; section++) {
    await page.getByRole('button', { name: 'Next section' }).click();
    await expect(status(page)).toContainText(`Section ${section} of 35`);
    await expect(page.locator('#reader-error')).toBeHidden();
  }
  await number.fill('2');
  await number.press('Tab');
  await expect(status(page)).toContainText('Section 2 of 35');
  expect(outside).toEqual([]);
});
