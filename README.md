# Folio

Folio is a desktop reader for PDFs and EPUBs. Read offline, pick up where you left off, and optionally listen to passages or ask questions about them.

[Download Folio](https://github.com/Shjpr9/Folio/releases/latest) · [Build from source](TECHNICAL.md#run-from-source) · [Technical guide](TECHNICAL.md)

![Folio reader with a document open alongside the AI assistant](https://github.com/user-attachments/assets/b0ffd70e-2a49-4c2e-be5f-b9b9cbccd725)

## Features

- **Resume reading.** Open multiple documents in tabs. Folio remembers your place and zoom in each one.
- **Adjust the view.** Switch themes, invert page colors, fit the text to the window, or go fullscreen with F11.
- **Navigate by keyboard.** Use H and L to change pages or EPUB sections, and J and K to scroll.
- **Listen offline.** Download an English voice in Settings to hear selected text or AI answers at your preferred speed.
- **Ask about a passage.** Connect an OpenAI-compatible provider to summarize pages or sections, translate selections, and ask questions.

## Get started

Download the unsigned executable for Linux (x86_64), Windows (x86_64), or macOS (Apple Silicon). See [platform requirements](TECHNICAL.md#releases) for setup details.

Press **Ctrl+O** (**Cmd+O** on macOS) to open a PDF or an unencrypted, reflowable EPUB.

## Privacy

Reading stays local. AI actions send the chosen text and your question to your provider. Translation also includes the surrounding sentence. Folio stores your API key **unencrypted** on your device. See [privacy and limits](TECHNICAL.md#privacy-and-limits).

[MIT license](LICENSE)
