import { test, expect } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const fixture = fileURLToPath(new URL('./fixtures/reading.pdf', import.meta.url));

test('Folio home and the browser tab show the desktop icon', async ({ page }) => {
  await page.goto('/');
  const icon = page.getByRole('link', { name: 'Folio home' }).locator('img');
  await expect(icon).toBeVisible();
  await icon.evaluate(image => image.decode());
  const url = await page.locator('link[rel="icon"]').evaluate(link => link.href);
  expect(await icon.evaluate(image => image.currentSrc)).toBe(url);
  expect(await (await page.request.get(url)).body()).toEqual(
    readFileSync(new URL('../src-tauri/icons/icon.png', import.meta.url))
  );
});

test('the toolbar icon clips the artwork’s white corners', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByRole('link', { name: 'Folio home' }).locator('img'))
    .toHaveCSS('clip-path', 'inset(1% round 25%)');
});

async function openPDF(page) {
  await page.goto('/');
  await page.locator('#file').setInputFiles(fixture);
  await expect(page.locator('#document-status')).toContainText('Page 1 of 3');
  await expect(page.locator('.textLayer')).toContainText('The quiet art');
}

test('loads PDF.js on demand and renders selectable text on the first PDF', async ({ page }) => {
  const isPdfLibrary = request => /\/(?:pdf\.mjs|pdf-[\w-]+\.js|pdfjs-dist_legacy_build_pdf__mjs\.js)$/.test(new URL(request.url()).pathname);
  const pdfRequests = [];
  page.on('request', request => { if (isPdfLibrary(request)) pdfRequests.push(request.url()); });

  await page.goto('/');
  await expect(page.getByRole('button', { name: 'Choose file' })).toBeVisible();
  expect(pdfRequests).toEqual([]);

  await page.locator('#file').setInputFiles(fixture);
  await expect(page.locator('#document-status')).toContainText('Page 1 of 3');
  await expect(page.locator('.textLayer')).toContainText('The quiet art');
  expect(pdfRequests).toHaveLength(1);
});

async function configure(page) {
  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  await page.getByLabel('Endpoint URL').fill('https://example.com/v1');
  await page.getByLabel('API key', { exact: false }).fill('test-secret');
  await page.getByLabel('Model', { exact: true }).fill('test-model');
  await page.getByRole('button', { name: 'Use these settings' }).click();
}

async function selectPassage(page) {
  await page.locator('.textLayer span').first().evaluate(element => {
    const range = document.createRange();
    range.selectNodeContents(element);
    const selection = window.getSelection();
    selection.removeAllRanges(); selection.addRange(range);
    document.dispatchEvent(new Event('selectionchange'));
  });
  await expect(page.locator('#selection-badge')).toContainText('characters');
}

test.beforeEach(async ({ page }) => {
  // Only replace the desktop IPC boundary; PDF loading, rendering and UI remain real.
  await page.addInitScript(() => {
    window.sentRequests = [];
    window.nativeRestores = 0;
    window.__TAURI__ = { window: { getCurrentWindow: () => window.testDesktopWindow }, core: { invoke: async (command, args) => {
      if (command === 'tts_stop') return;
      if (command === 'tts_status') return { supported: false, installed: false, phase: 'idle', total: 0, downloaded: 0 };
      if (command === 'choose_pdf') return window.pickFiles?.shift() ?? null;
      if (command === 'restore_pdf') {
        window.nativeRestores++;
        if (window.restoreError) throw 'The PDF is missing or inaccessible.';
        return window.restoreFiles ?? (window.reopenFixture ? [{ name: 'reading.pdf', path: '/test/reading.pdf' }] : []);
      }
      if (command === 'read_selected_pdf') {
        if (window.missingPath === args.path) throw 'The PDF is missing or inaccessible.';
        return new Uint8Array(window.pdfBytes ?? window.reopenFixture).buffer;
      }
      if (command === 'load_settings') {
        if (sessionStorage.getItem('fail-load')) throw 'Could not read saved settings.';
        return JSON.parse(sessionStorage.getItem('desktop-settings') || '{}');
      }
      if (command === 'save_settings') {
        if (window.failSave) throw 'Could not save settings.';
        // Test-only stand-in for the Rust file, retained across page reloads.
        sessionStorage.setItem('desktop-settings', JSON.stringify(args.settings));
        return;
      }
      window.sentRequests.push({ command, ...args });
      if (window.failAI) throw 'Provider returned HTTP 401.';
      if (window.holdAI) await new Promise(resolve => { window.releaseAI = resolve; });
      return window.aiAnswer ?? 'A useful response about this source.';
    } } };
  });
});

test('PDF opens and advances in WebViews missing Map methods', async ({ page }) => {
  const missingMethods = 'delete Map.prototype.getOrInsertComputed; delete WeakMap.prototype.getOrInsertComputed;';
  await page.addInitScript(missingMethods);
  await page.route(/pdf\.worker.*\.mjs(?!\?url)/, async route => {
    const response = await route.fetch();
    await route.fulfill({ response, body: missingMethods + await response.text() });
  });
  await openPDF(page);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
});

test('AI answers render safe Markdown in the sidebar and expanded popup', async ({ page }) => {
  await openPDF(page);
  await configure(page);
  await page.evaluate(() => {
    window.aiAnswer = '# Summary\n\n**Important** and *helpful*.\n\n- First\n- Second\n\n```js\nconst value = "<tag>";\n```\n\n| Topic | Result |\n| --- | --- |\n| Reading | Useful |\n\n[Source](https://example.com)\n\n<script>window.markdownExecuted = true</script>\n\n<img src=x onerror="window.markdownExecuted = true">\n\n[Unsafe](javascript:alert(1))';
  });
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  const answer = page.locator('#answer');
  await expect(answer.locator('h1')).toHaveText('Summary');
  await expect(answer.locator('strong')).toHaveText('Important');
  await expect(answer.locator('em')).toHaveText('helpful');
  await expect(answer.locator('li')).toHaveText(['First', 'Second']);
  await expect(answer.locator('pre code')).toHaveText('const value = "<tag>";\n');
  await expect(answer.locator('td')).toHaveText(['Reading', 'Useful']);
  await expect(answer.getByRole('link', { name: 'Source' })).toHaveAttribute('href', 'https://example.com');
  await expect(answer.locator('script, img, a[href^="javascript:"]')).toHaveCount(0);
  expect(await page.evaluate(() => window.markdownExecuted)).toBeUndefined();
  await page.getByRole('button', { name: 'Expand AI answer' }).click();
  await expect(page.locator('#answer-dialog #answer h1')).toHaveText('Summary');
});

test('startup reopens the last PDF at its saved page and can be disabled', async ({ page }) => {
  const bytes = [...readFileSync(fixture)];
  const id = createHash('sha256').update(Buffer.from(bytes)).digest('hex');
  await page.goto('/');
  await page.addInitScript(data => { window.reopenFixture = data; }, bytes);
  await page.evaluate(({ id }) => sessionStorage.setItem('desktop-settings', JSON.stringify({
    last_pdf_path: '/test/reading.pdf', reopen_last_pdf: true,
    reading_positions: [{ document_id: id, page: 2 }],
  })), { id });
  await page.reload();
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
  await expect(page.locator('.textLayer')).toContainText('A new perspective');
  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  await page.getByLabel('Reopen open documents on startup').uncheck();
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await page.reload();
  await expect(page.locator('#empty')).toBeVisible();
  expect(await page.evaluate(() => window.nativeRestores)).toBe(0);
});

test('a missing last PDF leaves the app usable', async ({ page }) => {
  await page.goto('/');
  await page.addInitScript(() => { window.restoreError = true; });
  await page.evaluate(() => sessionStorage.setItem('desktop-settings', JSON.stringify({ last_pdf_path: '/test/missing.pdf' })));
  await page.reload();
  await expect(page.locator('#reader-error')).toContainText('Could not reopen');
  await expect(page.getByRole('button', { name: 'Open PDF', exact: false }).first()).toBeEnabled();
  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
});

test('credentials, dark mode and chosen zoom restore after restart', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'light' });
  await openPDF(page);
  await configure(page);
  await page.getByRole('button', { name: 'Switch to dark mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('desktop-settings')).zoom)).not.toBeNull();
  const zoom = await page.locator('#zoom-label').textContent();
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('#provider-label')).toHaveText('test-model');
  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  await expect(page.getByLabel('Endpoint URL')).toHaveValue('https://example.com/v1');
  await expect(page.getByLabel('API key', { exact: false })).toHaveValue('test-secret');
  await expect(page.getByLabel('Appearance')).toHaveValue('dark');
  await expect(page.getByRole('dialog')).toHaveCSS('background-color', 'rgb(35, 40, 50)');
  await page.getByRole('button', { name: 'Close settings' }).click();
  await page.locator('#file').setInputFiles(fixture);
  await expect(page.locator('#document-status')).toContainText('Text ready');
  await expect(page.locator('#zoom-label')).toHaveText(zoom);
  await expect(page.locator('#page')).toHaveCSS('background-color', 'rgb(255, 255, 255)');
  await page.getByRole('button', { name: 'Switch to light mode' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => window.sentRequests.length)).toBe(0);
});

test('a failed settings write stays visible and can be retried', async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => { window.failSave = true; });
  await configure(page);
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.locator('#settings-error')).toContainText('Could not save');
  await page.evaluate(() => { window.failSave = false; });
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
});

test('appearance can follow the system without an AI provider', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/');
  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  await page.getByLabel('Appearance').selectOption('system');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(page.getByRole('dialog')).not.toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.emulateMedia({ colorScheme: 'light' });
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
});

test('a failed restore cannot let a theme toggle erase stored credentials', async ({ page }) => {
  await page.goto('/'); await configure(page);
  await page.evaluate(() => sessionStorage.setItem('fail-load', 'yes'));
  await page.reload();
  await expect(page.locator('#reader-error')).toContainText('Could not read');
  await page.locator('#theme-toggle').click();
  await expect(page.locator('#reader-error')).toContainText('could not be loaded');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('desktop-settings')).api_key)).toBe('test-secret');
});

test('reopening a PDF after restart restores its last successfully viewed page', async ({ page }) => {
  await openPDF(page);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('desktop-settings')).reading_positions[0].page)).toBe(2);
  await page.reload();
  await page.locator('#file').setInputFiles(fixture);
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
  await expect(page.locator('.textLayer')).toContainText('A new perspective');
  await expect(page.locator('#page-number')).toHaveValue('2');
});

test('renders PDF, navigates, zooms, and disables AI on a page without text', async ({ page }) => {
  await openPDF(page);
  const width = await page.locator('#page').evaluate(element => element.clientWidth);
  await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await expect.poll(() => page.locator('#page').evaluate(element => element.clientWidth)).toBeGreaterThan(width);
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.textLayer')).toContainText('A new perspective');
  await expect(page.locator('#current-page-badge')).toHaveText('Page 2');
  await expect(page.locator('#selection-badge')).toHaveText('No selection');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('#document-status')).toContainText('OCR needed');
  await expect(page.locator('[data-scope="page"][data-action="summarize"]')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Next page', exact: true })).toBeDisabled();
  await page.screenshot({ path: 'test-results/reader-blank.png' });
});

test('Select All stays on the current PDF page and respects focused text fields', async ({ page }) => {
  await openPDF(page);
  const selected = () => page.evaluate(() => getSelection().toString().replace(/\s+/g, ' ').trim());
  await page.locator('#viewport').press('Control+a');
  await expect.poll(selected).toBe('The quiet art of paying attention Reading slowly helps us notice important details. A thoughtful question can change how we understand a page.');
  await expect(page.locator('#selection-badge')).not.toHaveText('No selection');

  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('.textLayer')).toContainText('A new perspective');
  await page.locator('#viewport').press('Meta+a');
  await expect.poll(selected).toBe('A new perspective This second page is about curiosity and careful questions. Ask what the evidence supports before drawing conclusions.');

  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('#document-status')).toContainText('OCR needed');
  await page.locator('#viewport').press('Control+a');
  await expect.poll(selected).toBe('');

  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  const endpoint = page.getByLabel('Endpoint URL');
  await endpoint.fill('https://example.com/v1');
  await endpoint.press('Control+a');
  await endpoint.press('Backspace');
  await expect(endpoint).toHaveValue('');
});

test('dragging into whitespace after a PDF paragraph keeps its text selected before and after release', async ({ page }) => {
  await openPDF(page);
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Exit PDF fullscreen' })).toBeVisible();
  const paragraph = page.locator('.textLayer span').getByText('Reading slowly helps us notice important details.', { exact: true });
  const line = await paragraph.boundingBox();
  const paper = await page.locator('#page').boundingBox();
  const y = line.y + line.height / 2;
  for (const [x, endY, steps] of [
    [line.x + line.width + 24, y, 12],
    [paper.x + paper.width + 12, y, 1],
    [line.x + line.width + 24, line.y + line.height + 5, 12],
  ]) {
    await page.mouse.move(line.x + 1, y);
    await page.mouse.down();
    if (steps === 1) {
      // Reproduce a WebView dropping its native selection on the move into the gutter.
      await page.evaluate(() => {
        document.addEventListener('mousemove', () => getSelection().removeAllRanges(), { capture: true, once: true });
      });
    }
    await page.mouse.move(x, endY, { steps });
    await expect.poll(() => page.evaluate(() => getSelection().toString().trim()))
      .toBe('Reading slowly helps us notice important details.');
    await page.mouse.up();

    await expect.poll(() => page.evaluate(() => getSelection().toString().trim()), { message: `selection at ${x}, ${endY}` })
      .toBe('Reading slowly helps us notice important details.');
    await expect(page.locator('#selection-badge')).not.toHaveText('No selection');
  }
  await page.mouse.click(line.x + line.width / 2, y);
  await expect.poll(() => page.evaluate(() => getSelection().toString())).toBe('');
});

test('a PDF selection stays anchored to its starting word when the pointer leaves the text', async ({ page }) => {
  await openPDF(page);
  const paragraph = page.locator('.textLayer span').getByText('Reading slowly helps us notice important details.', { exact: true });
  const point = await paragraph.evaluate(element => {
    const text = element.firstChild;
    const start = text.data.indexOf('notice');
    const range = document.createRange();
    range.setStart(text, start);
    range.setEnd(text, start + 1);
    const rect = range.getBoundingClientRect();
    return { x: rect.left + 0.5, y: (rect.top + rect.bottom) / 2 };
  });
  const line = await paragraph.boundingBox();
  const selected = () => page.evaluate(() => getSelection().toString().trim());
  await page.mouse.move(point.x, point.y);
  await page.mouse.down();
  await page.mouse.move(line.x + line.width - 1, point.y, { steps: 8 });
  await expect.poll(selected).toMatch(/^notice important detail/);

  // Model a WebView moving the DOM selection to the start of the page on leaving a text run.
  await paragraph.evaluate(element => {
    const first = document.querySelector('.textLayer span[role="presentation"]').firstChild;
    document.addEventListener('mousemove', () => {
      getSelection().setBaseAndExtent(first, 0, element.firstChild, element.firstChild.length);
    }, { capture: true, once: true });
  });
  await page.mouse.move(line.x + line.width + 24, point.y);
  await expect.poll(selected).toBe('notice important details.');
  await page.mouse.move(line.x + line.width + 24, line.y + line.height * 2);
  await expect.poll(selected).toBe('notice important details.');
  await paragraph.evaluate(element => {
    const first = document.querySelector('.textLayer span[role="presentation"]').firstChild;
    document.addEventListener('mouseup', () => {
      getSelection().setBaseAndExtent(first, 0, element.firstChild, element.firstChild.length);
    }, { once: true });
  });
  await page.mouse.up();
  await expect.poll(selected).toBe('notice important details.');
});

test('dragging from whitespace before a PDF line selects from the first word', async ({ page }) => {
  await openPDF(page);
  const paragraph = page.locator('.textLayer span').getByText('Reading slowly helps us notice important details.', { exact: true });
  const line = await paragraph.boundingBox();
  const y = line.y + line.height / 2;
  const selected = () => page.evaluate(() => getSelection().toString().trim());

  await page.mouse.move(line.x - 24, y);
  await page.mouse.down();
  await page.mouse.move(line.x + line.width / 2, y, { steps: 12 });
  await expect.poll(selected).toMatch(/^Reading slowly helps us/);
  await page.mouse.move(line.x + line.width + 24, y, { steps: 12 });
  await expect.poll(selected).toBe('Reading slowly helps us notice important details.');
  await page.mouse.move(line.x + line.width / 2, y, { steps: 12 });
  await expect.poll(selected).toMatch(/^Reading slowly helps us(?!.*details)/);
  await page.mouse.move(line.x + line.width + 24, y, { steps: 12 });
  await page.mouse.up();
  await expect.poll(selected).toBe('Reading slowly helps us notice important details.');
});

test('right-click outside selected PDF text preserves it for the fullscreen menu', async ({ page }) => {
  await openPDF(page);
  await page.keyboard.press('F11');
  await page.locator('#viewport').press('Control+a');
  const selected = await page.evaluate(() => getSelection().toString());
  expect(selected).toContain('The quiet art');
  await page.locator('#viewport').click({ button: 'right', position: { x: 10, y: 10 } });
  await expect(page.getByRole('menuitem', { name: 'Summarize selection' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Summarize selection' })).toBeEnabled();
  expect(await page.evaluate(() => getSelection().toString())).toBe(selected);
});

test('all four AI actions send only their chosen context', async ({ page }) => {
  await openPDF(page);
  await configure(page);
  await expect(page.locator('#api-key')).toHaveValue('');
  await expect(page.locator('[data-scope="selection"][data-action="summarize"]')).toBeDisabled();
  await selectPassage(page);
  await page.locator('[data-scope="selection"][data-action="summarize"]').click();
  await expect(page.locator('#answer')).toHaveText('A useful response about this source.');
  let requests = await page.evaluate(() => window.sentRequests);
  expect(requests[0].request.text).toBe('The quiet art of paying attention');
  expect(requests[0].request.action).toBe('summarize');
  await page.locator('[data-scope="selection"][data-action="ask"]').click();
  await page.getByLabel('Your question').fill('What is this about?');
  await page.getByRole('button', { name: 'Send question', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.sentRequests.length)).toBe(2);
  await expect(page.locator('#answer')).toHaveText('A useful response about this source.');
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  await expect.poll(() => page.evaluate(() => window.sentRequests.length)).toBe(3);
  await expect(page.locator('#answer')).toHaveText('A useful response about this source.');
  await page.locator('[data-scope="page"][data-action="ask"]').click();
  await page.getByLabel('Your question').fill('What helps us notice details?');
  await page.getByRole('button', { name: 'Send question', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.sentRequests.length)).toBe(4);
  requests = await page.evaluate(() => window.sentRequests);
  expect(requests.map(item => item.request.action)).toEqual(['summarize', 'ask', 'summarize', 'ask']);
  expect(requests[1].request.text).toBe('The quiet art of paying attention');
  expect(requests[1].request.question).toBe('What is this about?');
  expect(requests[2].request.text).toContain('Reading slowly helps');
  expect(requests[3].request.question).toBe('What helps us notice details?');
  expect(requests[3].request.model).toBe('test-model');
  expect(await page.evaluate(() => localStorage.length)).toBe(0);
  await page.screenshot({ path: 'test-results/reader.png' });
});

test('a pending answer retains its source after navigation', async ({ page }) => {
  await openPDF(page); await configure(page);
  await page.evaluate(() => { window.holdAI = true; });
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  await expect(page.locator('#answer')).toContainText('Reading between');
  await page.getByRole('button', { name: 'Next page', exact: true }).click();
  await expect(page.locator('#current-page-badge')).toHaveText('Page 2');
  await page.evaluate(() => window.releaseAI());
  await expect(page.locator('#answer')).toHaveText('A useful response about this source.');
  await expect(page.locator('#answer-source')).toContainText('Page 1');
});

test('settings and provider failures are visible and recoverable', async ({ page }) => {
  await openPDF(page);
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.getByLabel('Endpoint URL').fill('http://example.com/v1');
  await page.getByLabel('Model', { exact: true }).fill('model');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(page.locator('#settings-error')).toContainText('HTTPS');
  await page.getByLabel('Endpoint URL').fill('http://localhost:11434/v1');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await page.evaluate(() => { window.failAI = true; });
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  await expect(page.locator('#ai-error')).toContainText('401');
  await expect(page.locator('[data-scope="page"][data-action="summarize"]')).toBeEnabled();
});

test('a corrupt PDF shows an error without enabling AI', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file').setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a PDF') });
  await expect(page.locator('#reader-error')).toContainText('Could not open');
  await expect(page.locator('[data-scope="page"][data-action="ask"]')).toBeDisabled();
});

test('Vim keys scroll and navigate while question typing remains untouched', async ({ page }) => {
  await openPDF(page);
  await page.locator('#viewport').focus();
  await page.keyboard.press('j');
  await expect.poll(() => page.locator('#viewport').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('k');
  await expect.poll(() => page.locator('#viewport').evaluate(element => element.scrollTop)).toBe(0);
  await page.keyboard.press('l');
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
  await page.keyboard.press('h');
  await expect(page.locator('#document-status')).toContainText('Page 1 of 3');
  await page.locator('[data-scope="page"][data-action="ask"]').click();
  await page.getByLabel('Your question').pressSequentially('hjkl');
  await expect(page.getByLabel('Your question')).toHaveValue('hjkl');
  await expect(page.locator('#page-number')).toHaveValue('1');
});

test('a J/K tap moves one short step and a held key stops on release or page change', async ({ page }) => {
  await openPDF(page);
  const viewport = page.locator('#viewport');
  await viewport.evaluate(element => {
    window.scrollSamples = [];
    element.addEventListener('scroll', () => window.scrollSamples.push(element.scrollTop));
  });
  const position = () => viewport.evaluate(element => element.scrollTop);
  await page.keyboard.press('j');
  await expect.poll(position).toBe(24);
  expect(await page.evaluate(() => window.scrollSamples.some(top => top > 0 && top < 24))).toBe(true);
  await page.keyboard.press('k');
  await expect.poll(position).toBe(0);

  await page.keyboard.down('j');
  await expect.poll(position).toBeGreaterThan(50);
  await page.keyboard.up('j');
  const released = await position();
  await page.waitForTimeout(200);
  expect(await position()).toBe(released);

  await page.keyboard.down('j');
  await page.keyboard.press('l');
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
  await page.waitForTimeout(200);
  expect(await position()).toBe(0);
  await page.keyboard.up('j');
});

test('holding J or K accelerates to a capped speed and release resets it', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 600 });
  await openPDF(page);
  for (const zoom of ['140%', '155%', '170%']) {
    await page.getByRole('button', { name: 'Zoom in', exact: true }).click();
    await expect(page.locator('#zoom-label')).toHaveText(zoom);
  }
  const viewport = page.locator('#viewport');
  await viewport.focus();
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(60_000);
  const position = () => viewport.evaluate(element => element.scrollTop);

  for (const key of ['j', 'k']) {
    await viewport.evaluate((element, key) => {
      element.scrollTop = key === 'j' ? 0 : element.scrollHeight;
    }, key);
    await page.keyboard.down(key);
    let previous = await position();
    const distances = [];
    for (let interval = 0; interval < 8; interval++) {
      await page.clock.runFor(160);
      const current = await position();
      distances.push((current - previous) * (key === 'j' ? 1 : -1));
      previous = current;
    }

    expect(distances[1]).toBeGreaterThan(24);
    expect(distances[3]).toBeGreaterThan(distances[1]);
    // At the cap, about 80 pixels per 150 ms is 85 pixels per 160 ms.
    for (const distance of distances.slice(-2)) {
      expect(distance).toBeGreaterThanOrEqual(84);
      expect(distance).toBeLessThanOrEqual(86);
    }
    await page.keyboard.up(key);
    await page.clock.runFor(160);
    expect(await position()).toBe(previous);
    await page.keyboard.press(key);
    await page.clock.runFor(160);
    expect(Math.abs(await position() - previous)).toBe(24);
  }
});

test('reduced motion moves directly by 24 pixels in a scrollable EPUB section', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/');
  await page.locator('#file').setInputFiles(fileURLToPath(new URL('./fixtures/field-notes.epub', import.meta.url)));
  await expect(page.locator('#document-status')).toContainText('Section 1 of 3');
  const section = page.getByRole('spinbutton', { name: 'Section number' });
  await section.fill('3');
  await section.press('Tab');
  await expect(page.locator('#document-status')).toContainText('Section 3 of 3');
  await page.keyboard.press('j');
  expect(await page.locator('#viewport').evaluate(element => element.scrollTop)).toBe(24);
});

test('the assistant footer shows the provider without translation helper text', async ({ page }) => {
  await openPDF(page);

  await expect(page.getByRole('button', { name: 'Connect your AI provider' })).toBeVisible();
  await expect(page.getByText('Translate also sends the surrounding sentence to your provider.', { exact: true })).toHaveCount(0);
});

test('Translate sends the selected PDF word with its sentence and remembers the target language', async ({ page }) => {
  await openPDF(page);
  const sentence = 'A thoughtful question can change how we understand a page.';
  const selection = 'thoughtful';
  const selectWord = () => page.locator('.textLayer span').filter({ hasText: sentence }).evaluate((element, word) => {
    const node = element.firstChild;
    const start = node.textContent.indexOf(word);
    getSelection().setBaseAndExtent(node, start, node, start + word.length);
  }, selection);
  const translate = page.getByRole('button', { name: 'Translate', exact: true });
  await expect(translate).toBeDisabled();
  await selectPassage(page);
  await translate.click();
  await expect(page.getByRole('dialog', { name: 'Settings' })).toBeVisible();
  const language = page.getByLabel('Translate to');
  await expect(language).toHaveValue('English');
  expect(await page.evaluate(() => window.sentRequests)).toEqual([]);
  await page.getByLabel('Endpoint URL').fill('https://example.com/v1');
  await page.getByLabel('Model', { exact: true }).fill('test-model');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(language).toBeHidden();
  await selectWord();
  const explanation = 'Showing careful consideration.';
  await page.evaluate(meaning => { window.holdAI = true; window.aiAnswer = meaning; }, explanation);
  await translate.click();
  await expect(translate).toBeDisabled();
  await expect.poll(() => page.evaluate(() => window.sentRequests.map(({ request }) => request))).toEqual([
    expect.objectContaining({ action: 'translate', text: selection, sentence, translation_language: 'English', question: '' }),
  ]);
  await page.evaluate(() => window.releaseAI());
  await expect(page.locator('#answer-kind')).toHaveText('Meaning');
  await expect(page.locator('#answer')).toHaveText(explanation);

  await page.getByRole('button', { name: 'AI settings', exact: true }).click();
  await language.fill('   ');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(page.locator('#settings-error')).toHaveText('Enter a translation language.');
  await language.fill('Persian');
  await page.getByRole('button', { name: 'Use these settings' }).click();
  await expect(language).toBeHidden();
  await openPDF(page);
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'PDF AI actions' });
  const translateSelection = menu.getByRole('menuitem', { name: 'Translate selection' });
  await page.locator('#viewport').dispatchEvent('contextmenu');
  await expect(translateSelection).toBeDisabled();
  await page.keyboard.press('Escape');
  await selectWord();
  await page.evaluate(() => { window.aiAnswer = 'سنجیده — با **دقت و فکر**'; });
  await page.locator('#viewport').dispatchEvent('contextmenu');
  await translateSelection.click();
  const answer = page.getByRole('dialog', { name: 'AI response' });
  await expect(answer.locator('#answer')).toHaveText('سنجیده — با **دقت و فکر**');
  await expect(answer.locator('#answer')).toHaveAttribute('dir', 'auto');
  expect(await page.evaluate(() => window.sentRequests.map(({ request }) => request))).toEqual([
    expect.objectContaining({ action: 'translate', translation_language: 'Persian', text: selection, sentence }),
  ]);
});

test('translating an EPUB selection reports provider errors and can be retried', async ({ page }) => {
  await page.goto('/');
  await page.locator('#file').setInputFiles(fileURLToPath(new URL('./fixtures/field-notes.epub', import.meta.url)));
  await expect(page.locator('#document-status')).toContainText('Section 1 of 3');
  await configure(page);
  const heading = page.locator('#page').getByRole('heading').first();
  await heading.evaluate(element => {
    element.textContent = 'The bank approved a loan. We sat on the river bank; the sun was setting.';
    const node = element.firstChild;
    const start = node.textContent.lastIndexOf('bank');
    getSelection().setBaseAndExtent(node, start + 4, node, start);
  });
  const translate = page.getByRole('button', { name: 'Translate', exact: true });
  await page.evaluate(() => { window.failAI = true; });
  await translate.click();
  await expect(page.locator('#ai-error')).toHaveText('Provider returned HTTP 401.');
  await expect(translate).toBeEnabled();
  await page.evaluate(() => { window.failAI = false; window.aiAnswer = 'Translated word'; });
  await translate.click();
  await expect(page.locator('#answer')).toHaveText('Translated word');
  const source = { text: 'bank', sentence: 'We sat on the river bank;' };
  expect(await page.evaluate(() => window.sentRequests.map(({ request: { text, sentence } }) => ({ text, sentence })))).toEqual([source, source]);
  await page.getByRole('button', { name: 'Summarize', exact: true }).click();
  await expect.poll(() => page.evaluate(() => window.sentRequests.at(-1)?.request)).toMatchObject({ action: 'summarize', text: 'bank' });
  expect(await page.evaluate(() => window.sentRequests.at(-1).request)).not.toHaveProperty('sentence');
});

test('Ctrl+R recolors the PDF without reloading, and restores the preference next launch', async ({ page }) => {
  await openPDF(page);
  await page.keyboard.press('Control+r');
  await expect(page.locator('html')).toHaveAttribute('data-recolor-pdf', 'true');
  await expect(page.locator('#page canvas')).toHaveCSS('filter', /invert\(0\.9\)/);
  await expect(page.getByRole('button', { name: 'Recolor PDF', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#document-status')).toContainText('Page 1 of 3');
  await selectPassage(page);
  expect(await page.evaluate(() => window.getSelection().toString())).toBe('The quiet art of paying attention');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('desktop-settings')).recolor_pdf)).toBe(true);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-recolor-pdf', 'true');
  await page.locator('#file').setInputFiles(fixture);
  await expect(page.locator('#document-status')).toContainText('Text ready');
  await page.getByRole('button', { name: 'Recolor PDF', exact: true }).click();
  await expect(page.locator('#page canvas')).toHaveCSS('filter', 'none');
});

test('AI answer expands into a large popup and returns intact on close', async ({ page }) => {
  await openPDF(page); await configure(page);
  await page.locator('[data-scope="page"][data-action="ask"]').click();
  await page.getByLabel('Your question').fill('What is this page about?');
  await page.getByRole('button', { name: 'Send question', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Expand AI answer' })).toBeEnabled();
  await page.getByRole('button', { name: 'Expand AI answer' }).click();
  const popup = page.getByRole('dialog', { name: 'AI response' });
  await expect(popup).toBeVisible();
  await expect(popup.locator('#answer')).toHaveText('A useful response about this source.');
  await expect(popup.locator('#answer-source')).toContainText('Page 1');
  await expect(popup.locator('#asked-question')).toHaveText('What is this page about?');
  await expect(popup.getByRole('button', { name: 'Copy answer', exact: true })).toBeEnabled();
  const size = await popup.boundingBox();
  expect(size.width).toBeGreaterThan(600);
  expect(size.width).toBeLessThan(1280);
  expect(size.height).toBeLessThan(860);
  await page.keyboard.press('l');
  await expect(page.locator('#page-number')).toHaveValue('1');
  await page.keyboard.press('Escape');
  await expect(popup).not.toBeVisible();
  await expect(page.locator('#answer-area #answer')).toHaveText('A useful response about this source.');
  await expect(page.getByRole('button', { name: 'Expand AI answer' })).toBeFocused();
  await page.getByRole('button', { name: 'Expand AI answer' }).click();
  await page.getByRole('button', { name: 'Close expanded answer' }).click();
  await expect(popup).not.toBeVisible();
});

test('PDF fullscreen hides the sidebar, keeps navigation, and exits cleanly', async ({ page }) => {
  await openPDF(page);
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-reader-fullscreen', 'true');
  await expect(page.locator('.assistant')).toBeHidden();
  await expect(page.locator('.toolbar')).toBeHidden();
  await expect(page.locator('.reader-toolbar')).toBeVisible();
  await page.locator('#viewport').focus();
  await page.keyboard.press('l');
  await expect(page.locator('#document-status')).toContainText('Page 2 of 3');
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-reader-fullscreen', 'false');
  await expect(page.locator('.assistant')).toBeVisible();
  await expect(page.locator('.toolbar')).toBeVisible();
  await expect(page.locator('#page-number')).toHaveValue('2');
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  await page.getByRole('button', { name: 'Exit PDF fullscreen', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-reader-fullscreen', 'false');
});

test('fullscreen context menu runs all four AI actions with the correct sources', async ({ page }) => {
  await openPDF(page); await configure(page);
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  const menu = page.getByRole('menu', { name: 'PDF AI actions' });
  const popup = page.locator('#answer-dialog');
  await page.locator('#viewport').click({ button: 'right', position: { x: 10, y: 10 } });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem', { name: 'Summarize selection', exact: true })).toBeDisabled();
  await menu.getByRole('menuitem', { name: 'Summarize current page' }).click();
  await expect(popup).toBeVisible();
  await expect(popup.locator('#answer')).toHaveText('A useful response about this source.');
  await page.getByRole('button', { name: 'Close expanded answer' }).click();

  await selectPassage(page);
  await page.locator('.textLayer span').first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Summarize selection', exact: true }).click();
  await expect(popup.locator('#answer-source')).toContainText('Selection · Page 1');
  await expect(popup.locator('#answer')).toHaveText('A useful response about this source.');
  await page.getByRole('button', { name: 'Close expanded answer' }).click();

  await selectPassage(page);
  await page.locator('.textLayer span').first().click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Ask selection', exact: true }).click();
  await expect(popup.getByLabel('Your question')).toBeVisible();
  await popup.getByLabel('Your question').fill('Explain this passage.');
  await popup.getByRole('button', { name: 'Send question', exact: true }).click();
  await expect(popup.locator('#answer')).toHaveText('A useful response about this source.');
  await page.getByRole('button', { name: 'Close expanded answer' }).click();

  await page.locator('#viewport').click({ button: 'right', position: { x: 10, y: 10 } });
  await menu.getByRole('menuitem', { name: 'Ask current page' }).click();
  await popup.getByLabel('Your question').fill('Explain this page.');
  await popup.getByRole('button', { name: 'Send question', exact: true }).click();
  await expect(popup.locator('#answer')).toHaveText('A useful response about this source.');
  const requests = await page.evaluate(() => window.sentRequests.map(item => item.request));
  expect(requests.map(request => request.action)).toEqual(['summarize', 'summarize', 'ask', 'ask']);
  expect(requests[0].text).toContain('Reading slowly helps');
  expect(requests[1].text).toBe('The quiet art of paying attention');
  expect(requests[2].text).toBe('The quiet art of paying attention');
  expect(requests[3].text).toContain('Reading slowly helps');
  await page.keyboard.press('Escape');
  await expect(page.locator('html')).toHaveAttribute('data-reader-fullscreen', 'true');
  await expect(page.locator('#viewport')).toBeFocused();
});

test('fullscreen AI menu stays on screen and Escape dismisses it before fullscreen', async ({ page }) => {
  await openPDF(page);
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  await page.locator('#viewport').dispatchEvent('contextmenu', { clientX: 1278, clientY: 858 });
  const menu = page.getByRole('menu', { name: 'PDF AI actions' });
  await expect(menu).toBeVisible();
  const bounds = await menu.boundingBox();
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(1280);
  expect(bounds.y + bounds.height).toBeLessThanOrEqual(860);
  await expect(menu.getByRole('menuitem', { name: 'Summarize current page' })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(menu.getByRole('menuitem', { name: 'Ask current page' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  await expect(page.locator('html')).toHaveAttribute('data-reader-fullscreen', 'true');
});

test('fullscreen AI errors are visible in the popup', async ({ page }) => {
  await openPDF(page); await configure(page);
  await page.evaluate(() => { window.failAI = true; });
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  await page.locator('#viewport').click({ button: 'right', position: { x: 10, y: 10 } });
  await page.getByRole('menuitem', { name: 'Summarize current page' }).click();
  await expect(page.locator('#answer-dialog #ai-error')).toContainText('401');
});

test('j/k scroll a long answer popup without changing the PDF or question text', async ({ page }) => {
  await openPDF(page); await configure(page);
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  await expect(page.locator('#answer')).toHaveText('A useful response about this source.');
  await page.locator('#answer').evaluate(element => { element.textContent = 'A long answer paragraph.\n\n'.repeat(100); });
  await page.getByRole('button', { name: 'Expand AI answer' }).click();
  await page.keyboard.press('j');
  await expect.poll(() => page.locator('#expanded-content').evaluate(element => element.scrollTop)).toBeGreaterThan(0);
  await page.keyboard.press('k');
  await expect.poll(() => page.locator('#expanded-content').evaluate(element => element.scrollTop)).toBe(0);
  await page.keyboard.press('l');
  await expect(page.locator('#page-number')).toHaveValue('1');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'PDF fullscreen', exact: true }).click();
  await page.locator('#viewport').click({ button: 'right', position: { x: 10, y: 10 } });
  await page.getByRole('menuitem', { name: 'Ask current page' }).click();
  await page.locator('#answer-dialog').getByLabel('Your question').pressSequentially('jk');
  await expect(page.getByLabel('Your question')).toHaveValue('jk');
});

test('PDF tabs keep independent pages and zoom, deduplicate opens, and hide below two tabs', async ({ page }) => {
  await openPDF(page);
  await expect(page.getByRole('tablist')).toBeHidden();
  await page.locator('#next').click();
  await expect(page.locator('#page-number')).toHaveValue('2');
  await page.locator('#zoom-in').click();
  await expect(page.locator('#next')).toBeEnabled();
  const zoom = await page.locator('#zoom-label').textContent();
  const second = { name: 'second.pdf', mimeType: 'application/pdf', buffer: readFileSync(fixture) };
  await page.locator('#file').setInputFiles(second);
  await expect(page.getByRole('tablist')).toBeVisible();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await page.locator('#next').click();
  await expect(page.locator('#page-number')).toHaveValue('3');
  await page.getByRole('tab', { name: 'reading.pdf', exact: true }).click();
  await expect(page.locator('#page-number')).toHaveValue('2');
  await expect(page.locator('#zoom-label')).toHaveText(zoom);
  await page.locator('#file').setInputFiles(second);
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.locator('#page-number')).toHaveValue('3');
  await page.getByRole('button', { name: 'Close second.pdf', exact: true }).click();
  await expect(page.getByRole('tablist')).toBeHidden();
  await expect(page.locator('#filename')).toHaveText('reading.pdf');
  await expect(page.locator('#page-number')).toHaveValue('2');
});

test('an invalid new PDF leaves the current PDF usable', async ({ page }) => {
  await openPDF(page);
  await page.locator('#file').setInputFiles({ name: 'broken.pdf', mimeType: 'application/pdf', buffer: Buffer.from('broken') });
  await expect(page.locator('#reader-error')).toContainText('Could not open');
  await expect(page.locator('#filename')).toHaveText('reading.pdf');
  await page.locator('#next').click();
  await expect(page.locator('#page-number')).toHaveValue('2');
});


test('native tabs restore independent positions, active tab, and closed-tab removal', async ({ page }) => {
  const bytes = [...readFileSync(fixture)];
  const files = [{ name: 'one.pdf', path: '/test/one.pdf' }, { name: 'two.pdf', path: '/test/two.pdf' }];
  await page.addInitScript(({ bytes, files }) => {
    window.pdfBytes = bytes;
    window.pickFiles = [...files];
    const saved = JSON.parse(sessionStorage.getItem('desktop-settings') || '{}');
    window.restoreFiles = (saved.open_pdf_paths ?? []).map(path => files.find(file => file.path === path));
  }, { bytes, files });
  await page.goto('/');
  await page.locator('#open').click();
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#next').click();
  await expect(page.locator('#page-number')).toHaveValue('2');
  await page.locator('#open').click();
  await expect(page.getByRole('tab', { name: 'two.pdf', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#page-number').fill('3');
  await page.locator('#page-number').press('Enter');
  await expect(page.locator('#document-status')).toContainText('Page 3');
  await page.getByRole('tab', { name: 'one.pdf', exact: true }).click();
  await expect(page.locator('#document-status')).toContainText('Page 2');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('desktop-settings')).active_pdf_path)).toBe('/test/one.pdf');
  await page.reload();
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.locator('#document-status')).toContainText('Page 2');
  await expect(page.getByRole('tab', { name: 'one.pdf', exact: true })).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('tab', { name: 'two.pdf', exact: true }).click();
  await expect(page.locator('#document-status')).toContainText('Page 3');
  await page.getByRole('button', { name: 'Close one.pdf', exact: true }).click();
  await expect(page.locator('#pdf-tabs')).toBeHidden();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('desktop-settings')).open_pdf_paths)).toEqual(['/test/two.pdf']);
  await page.reload();
  await expect(page.locator('#filename')).toHaveText('two.pdf');
  await expect(page.locator('#document-status')).toContainText('Page 3');
  await expect(page.locator('#pdf-tabs')).toBeHidden();
});

test('startup restores accessible tabs when another saved PDF is missing', async ({ page }) => {
  const bytes = [...readFileSync(fixture)];
  await page.addInitScript(bytes => {
    window.pdfBytes = bytes;
    window.missingPath = '/test/missing.pdf';
    window.restoreFiles = [{ name: 'missing.pdf', path: window.missingPath }, { name: 'reading.pdf', path: '/test/reading.pdf' }];
    sessionStorage.setItem('desktop-settings', JSON.stringify({ open_pdf_paths: window.restoreFiles.map(file => file.path) }));
  }, bytes);
  await page.goto('/');
  await expect(page.locator('#document-status')).toContainText('Page 1 of 3');
  await expect(page.locator('#reader-error')).toContainText('missing.pdf');
  await expect(page.locator('#filename')).toHaveText('reading.pdf');
});

test('tab switching and startup restore scroll position and support keyboard switching', async ({ page }) => {
  const bytes = [...readFileSync(fixture)];
  const files = [{ name: 'one.pdf', path: '/test/one.pdf' }, { name: 'two.pdf', path: '/test/two.pdf' }];
  await page.addInitScript(({ bytes, files }) => {
    window.pdfBytes = bytes;
    window.pickFiles = [...files];
    const saved = JSON.parse(sessionStorage.getItem('desktop-settings') || '{"zoom":1.5}');
    sessionStorage.setItem('desktop-settings', JSON.stringify(saved));
    window.restoreFiles = (saved.open_pdf_paths ?? []).map(path => files.find(file => file.path === path));
  }, { bytes, files });
  await page.goto('/');
  await page.locator('#open').click();
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#viewport').evaluate(element => { element.scrollTop = 120; });
  await expect.poll(() => page.locator('#viewport').evaluate(element => element.scrollTop)).toBe(120);
  await page.locator('#open').click();
  await expect(page.getByRole('tab', { name: 'two.pdf', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#next')).toBeEnabled();
  await page.getByRole('tab', { name: 'two.pdf', exact: true }).focus();
  await page.keyboard.press('ArrowLeft');
  await expect(page.getByRole('tab', { name: 'one.pdf', exact: true })).toBeFocused();
  await expect(page.locator('#next')).toBeEnabled();
  await expect.poll(() => page.locator('#viewport').evaluate(element => element.scrollTop)).toBe(120);
  await page.reload();
  await expect(page.getByRole('tab', { name: 'one.pdf', exact: true })).toHaveAttribute('aria-selected', 'true');
  await expect(page.locator('#next')).toBeEnabled();
  await expect.poll(() => page.locator('#viewport').evaluate(element => element.scrollTop)).toBe(120);
  await page.screenshot({ path: 'test-results/pdf-tabs.png' });
});

test('switching tabs discards an old pending AI response', async ({ page }) => {
  await openPDF(page);
  await page.locator('#file').setInputFiles({ name: 'second.pdf', mimeType: 'application/pdf', buffer: readFileSync(fixture) });
  await expect(page.getByRole('tab')).toHaveCount(2);
  await expect(page.locator('#next')).toBeEnabled();
  await configure(page);
  await page.evaluate(() => { window.holdAI = true; });
  await page.locator('[data-scope="page"][data-action="summarize"]').click();
  await expect(page.locator('#answer')).toContainText('Reading between');
  await page.getByRole('tab', { name: 'reading.pdf', exact: true }).click();
  await expect(page.locator('#next')).toBeEnabled();
  await page.evaluate(() => window.releaseAI());
  await expect(page.locator('#answer-card')).toBeHidden();
  await expect(page.locator('#answer')).toHaveText('');
  await expect(page.locator('[data-scope="page"][data-action="summarize"]')).toBeEnabled();
});


test('desktop close flushes the last scroll position before destroying the window', async ({ page }) => {
  const bytes = [...readFileSync(fixture)];
  await page.addInitScript(bytes => {
    window.pdfBytes = bytes;
    window.pickFiles = [{ name: 'reading.pdf', path: '/test/reading.pdf' }];
    sessionStorage.setItem('desktop-settings', JSON.stringify({ zoom: 1.5 }));
    window.testDesktopWindow = {
      onCloseRequested: async callback => { window.requestDesktopClose = callback; },
      onResized: async () => () => {},
      isFullscreen: async () => false,
      destroy: async () => { window.destroyedSettings = JSON.parse(sessionStorage.getItem('desktop-settings')); },
    };
  }, bytes);
  await page.goto('/');
  await page.locator('#open').click();
  await expect(page.locator('#next')).toBeEnabled();
  await page.locator('#viewport').evaluate(async element => {
    element.scrollTop = 120;
    await window.requestDesktopClose({ preventDefault() {} });
  });
  const saved = await page.evaluate(() => window.destroyedSettings);
  expect(saved.open_pdf_paths).toEqual(['/test/reading.pdf']);
  expect(saved.active_pdf_path).toBe('/test/reading.pdf');
  expect(saved.reading_positions[0].scroll_top).toBe(120);
  await page.evaluate(async () => {
    window.destroyedSettings = null;
    window.failSave = true;
    await window.requestDesktopClose({ preventDefault() {} });
  });
  await expect(page.locator('#reader-error')).toContainText('Close again');
  expect(await page.evaluate(() => window.destroyedSettings)).toBeNull();
  await page.evaluate(() => window.requestDesktopClose({ preventDefault() {} }));
  expect(await page.evaluate(() => window.destroyedSettings.open_pdf_paths)).toEqual(['/test/reading.pdf']);
});
