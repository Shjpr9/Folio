# Folio technical guide

[Back to Folio](README.md)

Tauri hosts the local reader using PDF.js for PDFs. The Rust backend handles AI requests.

[Run from source](#run-from-source) · [Releases](#releases) · [Reader controls](#reader-controls) · [Read aloud](#read-aloud) · [Provider settings](#provider-settings) · [Privacy and limits](#privacy-and-limits) · [Checks](#checks)

## Run from source

Install Rust, Node.js 22.13+ (or 24+), and the [Tauri desktop prerequisites](https://v2.tauri.app/start/prerequisites/) for your OS. On Linux, this includes WebKitGTK 4.1 and GTK 3.

```sh
cd folio
npm ci
npm run desktop
```

`npm run dev` opens the reader in a browser for UI development. AI requests require the desktop app.

Build a standalone desktop executable:

```sh
npm run tauri -- build --no-bundle
```

The executable is written to `src-tauri/target/release/folio` (`folio.exe` on Windows). Packaging installers and signing are not configured.

Build a debug executable with `npm run tauri -- build --debug --no-bundle`. The result is at `src-tauri/target/debug/folio` and can run directly without Node.js or a development server. Compiled binaries are not included in this repository.

## Releases

Download executables from [GitHub Releases](https://github.com/Shjpr9/Folio/releases/latest). Extract `.tar.gz` archives before running `folio`; Windows downloads are `.exe` files. These are unsigned executables without installers. Linux requires the Tauri runtime libraries (including WebKitGTK 4.1 and GTK 3); Windows requires WebView2, and macOS may require approval in Privacy & Security for an unsigned app.

The [build workflow](.github/workflows/build.yml) checks versions, runs JavaScript and Rust tests and Chrome acceptance tests, and builds standalone executables on pushes and pull requests to `release`, and on `v*` tag pushes. Build artifacts cover Linux x86_64, Windows x86_64, and macOS Apple Silicon. Tag builds publish a GitHub Release only after all checks and builds succeed.

The first version is **0.1.0**, tagged **v0.1.0**. Push the release branch and its annotated tag to start the first release:

```sh
git push -u origin release
git push origin v0.1.0
```

For later versions, update `package.json`, `package-lock.json`, `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json` together on `release`, commit, then create and push an annotated tag:

```sh
git tag -a v0.1.1 -m "Folio 0.1.1"
git push origin release
git push origin v0.1.1
```

The workflow rejects tags that do not match the project version.

## Reader controls

1. Open a local document with **Open PDF or EPUB** or Cmd/Ctrl+O.
2. Navigate with the page field, toolbar arrows, left/right arrow keys, or Vim-style **h** (previous page) and **l** (next page). Tap **j** or **k** to scroll down or up by 24 pixels. Hold either key to gradually speed up to about 80 pixels per 150 milliseconds. Scrolling stops when you release the held key. These shortcuts stay inactive while typing or using Settings. Use the zoom or fit-width controls as needed.
3. Open **AI settings** and enter your endpoint URL, API key, and model.
4. Highlight PDF text, then choose **Summarize** or **Ask selection** under **Selected text**. Use **Summarize** or **Ask page** under **Current page** for the visible page.
5. For a question, type in the question box and click the send arrow (or Cmd/Ctrl+Enter).

Click the expand icon beside a completed AI answer to read it in a large, scrollable popup. The source and question stay with the answer, and the copy button remains available. Close it with **Esc** or the close button to return the same answer to the sidebar.

In the answer popup, **j** and **k** scroll the answer down/up. When the question box is focused, those keys type normally. PDF page navigation stays inactive behind the popup.

To understand a word or phrase, select it and click **Translate** in the assistant. The AI explains its meaning in plain English and includes a translation if the text is in another language. In fullscreen, right-click the selection and choose **Translate selection** to open the result in the answer popup. Change **Translate to** in AI settings to get the explanation in another language.

Click **PDF fullscreen** beside the zoom controls or press **F11** for fullscreen reading with the AI sidebar and app header hidden. The PDF toolbar, Vim navigation, zoom, and recoloring remain available. Press **Esc**, **F11**, or the fullscreen button again to return. Fullscreen is a temporary viewing mode and is not saved for the next launch.

In PDF fullscreen, right-click the page for **Summarize selection**, **Ask selection**, **Summarize current page**, and **Ask current page**. Selection actions require highlighted PDF text. Questions and answers open in the large popup without leaving fullscreen. The menu supports arrow-key navigation, Enter, and Esc; Esc dismisses the menu or popup before leaving fullscreen.

Provider settings are saved when you click **Use these settings** and restored on the next launch. The sun/moon button switches light/dark mode; **Appearance** in Settings can also follow your system theme. Theme and zoom changes are saved immediately, so closing the app needs no extra save step. PDF pages retain their original colors unless PDF recoloring is enabled.

Press **Ctrl+R** (**Cmd+R** on macOS), or click the half-filled circle next to the zoom controls, to toggle dark PDF recoloring. This gives pages a dark background and light text independently of the app theme, and the preference is remembered. It only changes the display: the file, selected text, and text sent to AI remain original. Images and diagram colors are also recolored; toggle it off when color accuracy matters.

Opening another document adds a tab. Click a tab to switch documents or its faint × button to close it. The tab strip appears only when two or more documents are open. Opening a file that is already open switches to its existing tab.

Folio restores the open tabs and active document on startup, including each document's page or section, scroll position, and zoom. Disable **Reopen open documents on startup** in Settings for an empty reader at launch. Existing single-PDF sessions are restored too. If a file is moved, deleted, or inaccessible, Folio shows a notice and restores the other documents.

Reading positions are remembered for the 100 most recently opened documents, identified by a local hash of their contents, with file paths distinguishing separate copies in different tabs. Selecting a renamed file falls back to its content history. The native desktop file picker remembers the original path.

The question box and each answer show their source page. Navigating after choosing **Ask** keeps that original source, even if the displayed page changes. Select **Ask page** again to ask about the new page.

### Read EPUBs

Folio opens unencrypted, reflowable EPUBs. Use the same navigation keys and number field to move by section. Follow links inside the book to jump to other parts of it. Headings, lists, and embedded JPEG, PNG, GIF, and WebP images use Folio's typography and theme. Zoom changes text size. **Fit section width** expands the reading column at the current zoom. Click it again to return to the default width. Use **Invert EPUB colors** or Cmd/Ctrl+R to invert the section and its images.

Use **Summarize section** or **Ask section** to send the current section to your configured provider. Highlight a passage for selection actions or read aloud. EPUB scripts, publisher styles, and external resources are blocked. Encrypted and fixed-layout books show an import error.

## Read aloud

On Linux, WebKit audio playback also needs GStreamer's good plugins. On Arch Linux, install them with `sudo pacman -S --needed gst-plugins-good`, then fully close and reopen Folio. Missing plugins can produce `GStreamer element autoaudiosink not found` and subsequent GLib errors even when the speech model is installed correctly.

In **Settings → Read aloud**, choose a voice such as Alba or Éponine. Select **Download voice** if needed, then select **Use these settings** to apply it. Leave **---Select a Voice---** selected to use Folio without narration. The first download includes Pocket TTS and the shared English model. Subsequent downloads contain only the selected voice (Éponine is about 6.9 MB). Folio shows the size before downloading. No account, Python installation, GPU, or AI-provider configuration is required.

Select PDF text and choose **Read selection aloud**, or click the speaker button beside a completed summary or answer. The same controls work in expanded answers and the fullscreen selection menu. Playback provides pause/resume, stop, and speed from 0.75× to 2×. Preparing the first audio loads the model; subsequent chunks reuse the same process. Stop, completion, switching documents, and app exit release the engine. Pausing keeps it loaded.

Downloads come from pinned Pocket TTS GitHub releases and Hugging Face model revisions. Folio checks every download's size and SHA-256 before installation; progress, cancellation, retry, and **Remove read aloud** are available in Settings. Failed or cancelled downloads do not become installed voices. Setup requires internet access; synthesis uses local files and works offline afterwards. Selected text and answers are sent only to an app-managed process bound to loopback, never to a cloud speech provider.

Speech files are stored under `tts/` in Tauri's app data directory, separate from `settings.json`. On Linux this is normally `~/.local/share/local.folio.reader/tts/` (or under `$XDG_DATA_HOME`). Removal deletes the optional runtime and all installed voices without changing PDFs or provider settings. Downloading a voice again is required to restore narration.

Read aloud supports English. It reads extracted PDF text and completed answers, up to 120,000 characters per playback request. Image-only pages still need OCR. Supported runtime targets are Linux x86_64/ARM64, macOS Intel/Apple Silicon, and Windows x86_64. Runtime compatibility on each target depends on upstream Pocket TTS binaries. The engine is licensed under MIT; [Pocket TTS](https://github.com/kyutai-labs/pocket-tts) and [voice/model information](https://huggingface.co/kyutai/pocket-tts-without-voice-cloning) describe the downloaded assets. See [Kyutai’s voice credits and licenses](https://huggingface.co/kyutai/tts-voices) for the source recordings.

### Offline voice test

For an optional real-runtime integration check after downloading the fixture assets:

```sh
FOLIO_TTS_SMOKE_DIR=/path/to/verified/fixture cargo test --manifest-path src-tauri/Cargo.toml --no-default-features --test tts real_optional_runtime -- --ignored
```

The fixture contains the pinned Linux `engine.tar.gz`, `model.safetensors`, `voice.safetensors`, and `tokenizer.json`; add the pinned `eponine.safetensors` from `src-tauri/src/tts_catalog.json` to also exercise offline voice switching. Normal tests do not download model files.

## Provider settings

Use an OpenAI-compatible Chat Completions API with a text response at `choices[0].message.content`. The client uses non-streaming `POST` requests with `model` and `messages`, and Bearer authentication when a key is supplied. See the [Chat Completions API reference](https://developers.openai.com/api/reference/resources/chat).

Examples of endpoint format:

| Endpoint | Request URL |
| --- | --- |
| `https://api.example.com/v1` | `https://api.example.com/v1/chat/completions` |
| `https://example.com/custom/chat/completions` | Used as given |
| `http://localhost:11434/v1` | `http://localhost:11434/v1/chat/completions` |

Include your provider's version prefix. HTTPS is required except for HTTP on loopback addresses. A key can be left blank for a local server. Redirects are rejected; configure the final API URL. Provider errors report the HTTP status without displaying potentially sensitive error bodies. Connection timeout is 15 seconds and total request timeout is 90 seconds.

## Privacy and limits

- PDF rendering, fonts, and worker assets stay local. There is no analytics or automatic AI request.
- AI actions send the chosen text and any question to your configured provider. Translate also includes the surrounding sentence, bounded by periods or semicolons on the current page or section. That provider's privacy policy applies.
- Endpoint URL, API key, model, appearance, and chosen zoom are saved in `settings.json` in Tauri's app config directory. On Linux, this is normally `~/.config/local.folio.reader/settings.json` (or under `$XDG_CONFIG_HOME`). The API key is stored **unencrypted**. On Linux/macOS, the app creates the directory with owner-only `0700` permissions and the file with `0600` permissions; Windows uses the user profile directory's inherited permissions. Treat the file and any backups as credentials.
- Settings writes replace the file atomically. Failed writes are reported, and the previous settings file is retained. Saved changes survive app close; changes typed into the settings dialog must be applied first.
- If saved settings cannot be read, automatic theme/zoom saves are blocked to protect the existing credentials. Re-enter and apply Settings explicitly to replace the unreadable file.
- Open PDFs' absolute paths, the active tab, and the startup reopening option are saved with your settings. PDF contents, questions, and answers are not copied or saved. Automatic reopening reads the local file only; it never sends text to AI. The application does not store credentials in browser localStorage.
- Text PDFs are supported. Scanned/image-only pages can be viewed but need OCR before AI actions are available. Password-protected PDFs must be unlocked first.
- PDFs are limited to 100 MiB; AI source text to 120,000 characters; questions to 8,000 characters; API responses to 2 MiB. Model-specific context limits still apply.
- No OCR, annotation editing, saved chats, streaming, or installer signing.

## Checks

```sh
npm test
npm run build
cargo fmt --manifest-path src-tauri/Cargo.toml --check
cargo test --manifest-path src-tauri/Cargo.toml --no-default-features
cargo check --manifest-path src-tauri/Cargo.toml
npm run test:e2e
```

The Rust tests use a real loopback HTTP server and require permission to open local sockets. Browser tests use an installed Google Chrome (`channel: 'chrome'`); install it first or change the channel in `playwright.config.js` to your installed Playwright browser. They render the included three-page fixture (two text pages and a blank page). Only the desktop IPC boundary is replaced in browser tests; the Rust tests cover the real HTTP transport.

PDF rendering and selection use [Mozilla PDF.js](https://mozilla.github.io/pdf.js/examples/), bundled locally under its Apache 2.0 license.
