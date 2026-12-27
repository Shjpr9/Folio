import { unzipSync } from 'fflate';

const XHTML = 'http://www.w3.org/1999/xhtml';
const MiB = 1024 * 1024;
const rasterImages = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp']);
const elements = new Set('a abbr article aside b blockquote br caption cite code dd div dl dt em figcaption figure footer h1 h2 h3 h4 h5 h6 header hr i img kbd li main mark nav ol p pre q s section small span strong sub sup table tbody td th thead tr u ul'.split(' '));
const excluded = new Set(['audio', 'button', 'form', 'iframe', 'object', 'script', 'style', 'template', 'video']);
const utf8 = new TextDecoder('utf-8', { fatal: true });

function localPath(base, href) {
  if (!href || /^[\/\\]|[?:\\\x00-\x1f]/.test(href)) return null;
  const parts = base.split('/').slice(0, -1);
  for (const encoded of href.split('/')) {
    let part;
    try { part = decodeURIComponent(encoded); } catch { return null; }
    if (/[\/\\:\x00-\x1f]/.test(part)) return null;
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part && part !== '.') parts.push(part);
  }
  return parts.join('/');
}

function xml(files, path) {
  const bytes = files[path];
  if (!bytes || bytes.length > 4 * MiB) throw new Error('Missing or oversized EPUB markup.');
  // Legacy XHTML may declare an external DTD. Discard it and reject inline entity declarations.
  const source = utf8.decode(bytes).replace(/<!DOCTYPE\s+[^>[<]*>/gi, '');
  if (/<!DOCTYPE/i.test(source)) throw new Error('Unsupported EPUB document type.');
  const doc = new DOMParser().parseFromString(source, 'application/xml');
  if (doc.getElementsByTagNameNS('*', 'parsererror').length) throw new Error('Invalid EPUB markup.');
  return doc.documentElement;
}

function child(element, name) {
  return [...(element?.children ?? [])].find(el => el.localName === name);
}

export function openEpub(bytes) {
  let total = 0;
  const names = new Set();
  const files = unzipSync(bytes, { filter({ name, size, originalSize, compression }) {
    const expanded = compression === 0 ? size : originalSize;
    total += expanded;
    if (expanded > 24 * MiB || total > 128 * MiB || names.size >= 4096) {
      throw new Error('The EPUB archive expands beyond Folio’s size limits.');
    }
    if (names.has(name) || /^[\/\\]|[\\:\x00-\x1f]/.test(name) || name.split('/').includes('..')) {
      throw new Error('Invalid path in EPUB archive.');
    }
    names.add(name);
    if (name === 'META-INF/encryption.xml' || name === 'META-INF/rights.xml') {
      throw new Error('Open an unlocked copy of this EPUB.');
    }
    return !name.endsWith('/');
  } });
  if (!files.mimetype || utf8.decode(files.mimetype) !== 'application/epub+zip') throw new Error('Invalid EPUB archive.');
  const container = xml(files, 'META-INF/container.xml');
  const rootfile = child(child(container, 'rootfiles'), 'rootfile')?.getAttribute('full-path');
  const packagePath = localPath('', rootfile);
  const book = xml(files, packagePath);
  const metadata = child(book, 'metadata');
  const spine = child(book, 'spine');
  if ([...(metadata?.children ?? [])].some(meta => meta.getAttribute('property') === 'rendition:layout' && meta.textContent.trim() === 'pre-paginated')
      || [...(spine?.children ?? [])].some(item => item.getAttribute('properties')?.split(/\s+/).includes('rendition:layout-pre-paginated'))) {
    throw new Error('Fixed-layout EPUBs are not supported.');
  }
  const manifest = new Map();
  for (const item of child(book, 'manifest')?.children ?? []) {
    const path = localPath(packagePath, item.getAttribute('href'));
    if (path) manifest.set(item.getAttribute('id'), { path, type: item.getAttribute('media-type') });
  }
  const sections = [...(spine?.children ?? [])].map(item => manifest.get(item.getAttribute('idref')));
  if (!sections.length || sections.some(item => item?.type !== 'application/xhtml+xml' || !files[item.path])) {
    throw new Error('The EPUB has no supported reading order.');
  }
  const sectionNumbers = new Map(sections.map(({ path }, index) => [path, index + 1]));
  const images = new Map([...manifest.values()].filter(item => rasterImages.has(item.type)).map(item => [item.path, item.type]));
  const urls = new Map();

  function readSection(number) {
    const root = xml(files, sections[number - 1].path);
    const body = child(root, 'body');
    if (root.namespaceURI !== XHTML || root.localName !== 'html' || !body) throw new Error('Invalid EPUB section.');
    return body;
  }

  function renderSection(number, body, followLink) {
    const path = sections[number - 1].path;
    const article = document.createElement('article');
    article.lang = body.getAttribute('lang') || body.parentElement.getAttribute('lang')
      || body.parentElement.getAttributeNS('http://www.w3.org/XML/1998/namespace', 'lang') || '';
    const anchors = new Map();
    const pendingImages = new Map();
    let count = 0;
    function copy(source, parent, depth) {
      if (++count > 50_000 || depth > 80) throw new Error('This EPUB section is too complex.');
      if (source.nodeType === Node.TEXT_NODE || source.nodeType === Node.CDATA_SECTION_NODE) {
        parent.append(source.data);
        return;
      }
      if (source.namespaceURI !== XHTML || source.hasAttribute('hidden') || excluded.has(source.localName)) return;
      const tag = source.localName;
      const element = elements.has(tag) ? document.createElement(tag) : parent;
      if (element !== parent) {
        if (tag === 'img') {
          const image = localPath(path, source.getAttribute('src'));
          const alt = source.getAttribute('alt') ?? '';
          if (!images.has(image) || !files[image]) {
            if (alt) parent.append(alt);
            return;
          }
          if (!urls.has(image)) urls.set(image, URL.createObjectURL(new Blob([files[image]], { type: images.get(image) })));
          element.alt = alt;
          element.src = urls.get(image);
          if (!pendingImages.has(image)) pendingImages.set(image, element.decode().catch(() => {}));
        }
        if (tag === 'a') {
          const [href, fragment] = (source.getAttribute('href') ?? '').split(/#(.*)/s);
          const destination = sectionNumbers.get(href ? localPath(path, href) : path);
          if (destination && (href || fragment !== undefined)) {
            let anchor;
            try { anchor = decodeURIComponent(fragment ?? ''); } catch { anchor = fragment; }
            element.href = '#';
            element.addEventListener('click', event => {
              event.preventDefault();
              followLink(destination, anchor);
            });
          }
        }
        const id = source.getAttribute('id') || (tag === 'a' && source.getAttribute('name'));
        if (id && !anchors.has(id)) anchors.set(id, element);
        parent.append(element);
      }
      for (const node of source.childNodes) copy(node, element, depth + 1);
    }
    for (const node of body.childNodes) copy(node, article, 0);
    return { article, anchors, imagesReady: Promise.all(pendingImages.values()) };
  }

  return {
    count: sections.length, readSection, renderSection,
    close() { for (const url of urls.values()) URL.revokeObjectURL(url); },
  };
}
