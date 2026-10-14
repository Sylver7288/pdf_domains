import fs from 'node:fs/promises';
import { PDFDocument, EncryptedPDFError } from 'pdf-lib';

// An error whose message is safe and useful to show to the end user.
export class PdfError extends Error {
  constructor(code, message, status = 422) {
    super(message);
    this.name = 'PdfError';
    this.code = code;
    this.status = status;
    this.expose = true;
  }
}

export const PRODUCER = 'PDF Genius AI';

export function stamp(doc) {
  doc.setProducer(PRODUCER);
  doc.setCreator(PRODUCER);
  doc.setModificationDate(new Date());
}

export async function loadPdfDoc(file, options = {}) {
  const label = file.name ? ' "' + file.name + '"' : '';
  let bytes;
  try {
    bytes = await fs.readFile(file.path);
  } catch {
    throw new PdfError('FILE_MISSING', 'The uploaded file' + label + ' could not be read. Please try again.', 400);
  }
  try {
    const doc = await PDFDocument.load(bytes, { updateMetadata: false, ...options });
    // pdf-lib parses leniently; touching the page tree proves the document is usable.
    if (doc.getPageCount() < 1) throw new Error('no pages');
    return doc;
  } catch (e) {
    if (e instanceof EncryptedPDFError || /encrypt/i.test(String(e?.message))) {
      throw new PdfError('PDF_ENCRYPTED', 'The PDF' + label + ' is password-protected. Remove its password first, then try again.');
    }
    throw new PdfError('PDF_INVALID', 'The PDF' + label + ' could not be read. It may be corrupted or not a real PDF.');
  }
}

// Parse a page specification such as "1-3, 5, 8-" into 1-based inclusive [from, to] pairs.
// Pass pageCount = Infinity to check syntax only.
export function parsePageSpec(spec, pageCount) {
  const text = String(spec ?? '').trim();
  if (!text) throw new PdfError('BAD_RANGE', 'Enter the pages you want, for example 1-3, 5, 8-10.', 400);
  const ranges = [];
  for (const raw of text.split(',')) {
    const part = raw.trim();
    if (!part) continue;
    let from;
    let to;
    let m = /^(\d{1,6})$/.exec(part);
    if (m) {
      from = Number(m[1]);
      to = from;
    } else if ((m = /^(\d{1,6})\s*-\s*(\d{0,6})$/.exec(part))) {
      from = Number(m[1]);
      to = m[2] === '' ? pageCount : Number(m[2]);
    } else {
      throw new PdfError('BAD_RANGE', 'Could not understand "' + part + '". Use a format like 1-3, 5, 8-10.', 400);
    }
    if (from < 1 || to < from) throw new PdfError('BAD_RANGE', 'The range "' + part + '" is not valid.', 400);
    if (Number.isFinite(pageCount) && to > pageCount) {
      throw new PdfError('BAD_RANGE', 'Page ' + to + ' is outside the document, which has ' + pageCount + ' page' + (pageCount === 1 ? '' : 's') + '.', 400);
    }
    ranges.push([from, to]);
    if (ranges.length > 500) throw new PdfError('BAD_RANGE', 'Too many ranges. Please use fewer than 500.', 400);
  }
  if (!ranges.length) throw new PdfError('BAD_RANGE', 'Enter the pages you want, for example 1-3, 5, 8-10.', 400);
  return ranges;
}

// Expand ranges to zero-based page indices, in the order given, without duplicates.
export function rangesToIndices(ranges, { unique = true } = {}) {
  const out = [];
  const seen = new Set();
  for (const [a, b] of ranges) {
    for (let p = a; p <= b; p++) {
      if (unique && seen.has(p)) continue;
      seen.add(p);
      out.push(p - 1);
    }
  }
  return out;
}

export function baseName(name, fallback = 'document') {
  const n = String(name || fallback).replace(/\.[^.]+$/, '');
  return n || fallback;
}

export function pad(n, width) {
  return String(n).padStart(width, '0');
}

// Make zip entry names unique.
export function uniqueName(name, used) {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 2; ; i++) {
    const candidate = stem + '_' + i + ext;
    if (!used.has(candidate)) {
      used.add(candidate);
      return candidate;
    }
  }
}
