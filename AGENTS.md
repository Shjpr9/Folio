# Folio project guide

## Reader changes
Start at the file picker in `index.html`. In `src/main.js`, follow `openFile` through PDF.js, rendering and tab state. Keep the PDF.js library and worker on matching legacy builds for WebViews missing Map methods. Check `vite.config.js` for local font, CMap and WASM assets. Use `src/context.js` for extracted text and `src/settings.js` for reading positions. Desktop file access goes through `src-tauri/src/pdf.rs`. Settings persist to the app config directory's `settings.json` through `src-tauri/src/settings.rs`. Register native commands in `src-tauri/src/main.rs` and update IPC mocks in `tests/reader.spec.js`.

## UI
Follow the reader toolbar in `index.html` and `src/style.css`. Reuse theme variables, system typography, control spacing, narrow layouts, focus and disabled states. Keep accessible button names and route keyboard navigation through `src/keyboard.js`.

## Verification and releases
From the repository root use Node 24, npm ci, stable Rust and Tauri platform prerequisites. Run `npm run desktop` for native checks or `npm run dev` for Vite. Run `npm test`, `npm run test:e2e` (Chrome), `npm run build` and `cargo test --locked --manifest-path src-tauri/Cargo.toml --no-default-features`. For PDF load errors inspect the reader error and worker request in DevTools, then run the missing Map methods scenario in `tests/reader.spec.js` and open `tests/fixtures/reading.pdf` through the picker.
Follow `.github/workflows/build.yml` for matching npm, Cargo, lockfile and Tauri versions. Pushing a matching v-prefixed tag builds and publishes the three desktop binaries.
The Windows build exercises the ZIP branch of `extract_engine` in `src-tauri/src/tts.rs`. Check its compile log after zip upgrades because Linux tests compile only the tar path.
