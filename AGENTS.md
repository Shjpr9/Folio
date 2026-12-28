# Folio project guide

## Reader changes
Start at the file picker in `index.html`. In `src/main.js`, follow `openFile` through PDF.js, rendering and tab state. Keep the PDF.js library and worker on matching legacy builds for WebViews missing Map methods. Check `vite.config.js` for local font, CMap and WASM assets. Use `src/context.js` for extracted text and `src/settings.js` for reading positions. Desktop file access goes through `src-tauri/src/pdf.rs`. Settings persist to the app config directory's `settings.json` through `src-tauri/src/settings.rs`. Register native commands in `src-tauri/src/main.rs` and update IPC mocks in `tests/reader.spec.js`.

For EPUB, follow the same picker and tab flow into `src/epub.js`. It owns archive limits, spine order, safe XHTML rendering and archive-local links and images. Build reader elements with an allowlist and keep EPUB markup out of the application DOM. The existing `page` and PDF-named session keys store section numbers and mixed document paths for backward compatibility. Keep EPUB coverage in `tests/epub.spec.js` and native file checks in `src-tauri/tests/pdf.rs`.

## UI
Generate desktop icons with `npm run tauri -- icon path/to/source.png -o /tmp/folio-icons` and copy icon.png, icon.ico and icon.icns to `src-tauri/icons/`. The toolbar and favicon in `index.html` share the desktop PNG. The toolbar clips the artwork’s opaque corners in `src/style.css`. Check the clip when replacing the artwork. Releases use unbundled binaries.

Follow the reader toolbar in `index.html` and `src/style.css`. Reuse theme variables, system typography, control spacing, narrow layouts, focus and disabled states. Keep accessible button names and route keyboard navigation through `src/keyboard.js`.

Use the existing reader controls for EPUB sections. Keep the page and section labels in sync with the active tab and use the themed, reflowable article for EPUB text.
Keep EPUB width and text zoom independent. Fit width uses the available reading area and persists with the document. The shared recoloring preference applies to the rendered section and its images.

J/K scrolling lives in `src/keyboard.js`. Route the shortcut to the active reader or expanded answer, and stop scrolling when the surface changes. Keep taps at 24 pixels and drive held-key acceleration from elapsed time so keyboard repeat settings do not affect speed. Check tap distance, held-key acceleration and release, and reduced motion in `tests/reader.spec.js`.

Ctrl+A and Cmd+A use the current selection layer in `src/main.js` so selection actions receive text from only the visible page or section. Preserve native Select All in form controls and dialogs. Verify in `tests/reader.spec.js` and `tests/epub.spec.js`.
Prevent secondary-button mousedown inside the reader from clearing active reader text before the context menu captures it. Verify with a real right-click in `tests/reader.spec.js`.
Use the pressed position as the anchor for a PDF text drag. Resolve gaps from the rendered PDF.js text runs or the last valid pointer position. WebKitGTK can move its native selection to the start of the page on leaving a run or after mouseup, so apply the resolved range again on the next frame after release. Verify the starting word and selected text before and after release in `tests/reader.spec.js`.

Selection AI actions share `captureContext` and the desktop `complete` command. Add actions to both the sidebar and fullscreen context menu as appropriate. Translate sends the selected text and its surrounding sentence as separate fields and uses the saved `translation_language` preference. Extract the sentence from the DOM range in `src/context.js` so repeated words use the correct occurrence. If an English selection comes back unchanged, check the Translate prompt and echo handling in `src-tauri/src/ai.rs`. Keep request coverage in `src-tauri/tests/ai.rs` and verify both result surfaces in `tests/reader.spec.js`. Keep the provider settings button available in the assistant footer and verify its visibility in `tests/reader.spec.js`.

Read aloud voice selection lives in the Settings dialog in `index.html`. In `src/main.js`, keep the draft separate from applied `speech_voice` until the user saves. An empty voice keeps narration optional. `src-tauri/src/tts.rs` validates voice IDs against the pinned catalog and installs extra voice files alongside the shared English model. Keep Alba at `voice.safetensors` and preserve the install directory so previous downloads are still recognized. Verify the dropdown and playback in `tests/tts.spec.js`, and use the [offline fixture](TECHNICAL.md#offline-voice-test) to diagnose voice loading errors.

## Verification and releases
Keep PDF.js behind the first PDF open in `src/main.js` so the startup chunk stays under Vite’s 500 kB limit. Run `npm run build` and check its chunk report. Use `FOLIO_TEST_BUILT=1 npm run test:e2e -- tests/reader.spec.js` to verify the generated chunks and PDF rendering through Vite Preview.

From the repository root use Node 24, npm ci, stable Rust and Tauri platform prerequisites. Run `npm run desktop` for native checks or `npm run dev` for Vite. Run `npm test`, `npm run test:e2e` (Chrome), `npm run build` and `cargo test --locked --manifest-path src-tauri/Cargo.toml --no-default-features`. For PDF load errors inspect the reader error and worker request in DevTools, then run the missing Map methods scenario in `tests/reader.spec.js` and open `tests/fixtures/reading.pdf` through the picker.

For EPUB import errors, inspect the reader notice and the archive's `META-INF/container.xml`, package manifest and spine. Open `tests/fixtures/field-notes.epub` through the native picker for a small sample. Set `FOLIO_EPUB_FIXTURE` to the local path of Modern Etiquette For Dummies.epub when running `npm run test:e2e -- tests/epub.spec.js` to exercise the 35-section regression. Keep that book outside Git.
Follow `.github/workflows/build.yml` for matching npm, Cargo, lockfile and Tauri versions. Use an annotated v-prefixed tag with a plain-language changelog. Pushing the tag builds and publishes the three desktop binaries. The release job must check out the tag locally for `gh release create --notes-from-tag` to read the annotation.
The Windows build exercises the ZIP branch of `extract_engine` in `src-tauri/src/tts.rs`. Check its compile log after zip upgrades because Linux tests compile only the tar path.
