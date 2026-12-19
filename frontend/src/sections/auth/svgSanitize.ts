const ALLOWED_TAGS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'polygon',
  'polyline',
  'line',
  'title',
]);

const ALLOWED_ATTRS = new Set([
  'xmlns',
  'viewbox',
  'width',
  'height',
  'preserveaspectratio',
  'shape-rendering',
  'd',
  'x',
  'y',
  'rx',
  'ry',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'points',
  'fill',
  'fill-rule',
  'clip-rule',
  'fill-opacity',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-opacity',
  'opacity',
  'transform',
]);

const CANONICAL_ATTRS = new Map<string, string>([
  ['viewbox', 'viewBox'],
  ['preserveaspectratio', 'preserveAspectRatio'],
]);

const UNSAFE_VALUE_RE = /(?:javascript:|vbscript:|data:|url\s*\(|expression\s*\()/i;
const SAFE_DATA_IMAGE_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/i;
const SAFE_TRANSFORM_RE =
  /^(?:\s*(?:translate|scale|rotate|matrix|skewX|skewY)\(\s*[-+0-9.eE,\s]+\)\s*)+$/;

function decodeBase64Utf8(b64: string): string | null {
  try {
    const clean = b64.replace(/\s+/g, '');
    const binary = atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  } catch {
    return null;
  }
}

function extractSvgMarkup(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('<svg')) {
    return trimmed;
  }
  const lower = trimmed.toLowerCase();
  if (!lower.startsWith('data:image/svg+xml')) {
    return null;
  }
  const commaIdx = trimmed.indexOf(',');
  if (commaIdx === -1) return null;
  const header = trimmed.slice(0, commaIdx).toLowerCase();
  const payload = trimmed.slice(commaIdx + 1);
  if (header.includes(';base64')) {
    return decodeBase64Utf8(payload);
  }
  try {
    return decodeURIComponent(payload);
  } catch {
    return payload;
  }
}

function cloneSanitizedElement(
  source: Element,
  targetDoc: XMLDocument,
  isRoot: boolean,
): Element | null {
  const tag = source.localName.toLowerCase();
  if (!ALLOWED_TAGS.has(tag)) return null;
  if (isRoot && tag !== 'svg') return null;

  const clean = targetDoc.createElementNS('http://www.w3.org/2000/svg', tag);

  for (const attr of Array.from(source.attributes)) {
    const nameLower = attr.name.toLowerCase();
    if (nameLower.startsWith('on') || !ALLOWED_ATTRS.has(nameLower)) continue;
    const val = attr.value.trim();
    if (UNSAFE_VALUE_RE.test(val)) continue;
    if (nameLower === 'transform' && val !== '' && !SAFE_TRANSFORM_RE.test(val)) continue;
    clean.setAttribute(CANONICAL_ATTRS.get(nameLower) ?? nameLower, val);
  }

  if (isRoot) {
    clean.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  }

  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.ELEMENT_NODE) {
      const sanitizedChild = cloneSanitizedElement(child as Element, targetDoc, false);
      if (sanitizedChild) clean.appendChild(sanitizedChild);
    } else if (tag === 'title' && child.nodeType === Node.TEXT_NODE) {
      clean.appendChild(targetDoc.createTextNode(child.textContent || ''));
    }
  }

  return clean;
}

/**
 * Converte in sicurezza `totp.qr_code` (Data URI SVG/PNG o markup `<svg>` inline)
 * in una URL immagine isolata priva di script o nodi pericolosi.
 */
export function buildSafeQrImageSrc(qrCode: string | null | undefined): string | null {
  if (!qrCode || typeof qrCode !== 'string') return null;
  const trimmed = qrCode.trim();
  if (!trimmed) return null;

  const bitmapMatch = SAFE_DATA_IMAGE_RE.exec(trimmed);
  if (bitmapMatch) {
    const mime = bitmapMatch[1].toLowerCase();
    const b64 = bitmapMatch[2].replace(/\s+/g, '');
    return `data:image/${mime};base64,${b64}`;
  }

  const markup = extractSvgMarkup(trimmed);
  if (!markup) return null;

  try {
    const parser = new DOMParser();
    const parsed = parser.parseFromString(markup, 'image/svg+xml');
    if (parsed.getElementsByTagName('parsererror').length > 0) return null;
    const root = parsed.documentElement;
    if (!root || root.localName.toLowerCase() !== 'svg') return null;

    const cleanDoc = document.implementation.createDocument(
      'http://www.w3.org/2000/svg',
      'svg',
      null,
    );
    const sanitizedRoot = cloneSanitizedElement(root, cleanDoc, true);
    if (!sanitizedRoot) return null;

    const serialized = new XMLSerializer().serializeToString(sanitizedRoot);
    return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(serialized)}`;
  } catch {
    return null;
  }
}
