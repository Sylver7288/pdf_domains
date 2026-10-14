import fs from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { zipSync } from 'fflate';
import { PdfError, loadPdfDoc, parsePageSpec, rangesToIndices, baseName, pad, uniqueName, stamp } from './common.js';

const MAX_PARTS = 500;
const MB = 1024 * 1024;

async function buildPdf(src, indices) {
  const out = await PDFDocument.create();
  const pages = await out.copyPages(src, indices);
  for (const p of pages) out.addPage(p);
  stamp(out);
  return out.save();
}

const label = (a, b) => (a === b ? String(a) : a + '-' + b);

// Modes:
//   ranges  - every comma separated range becomes its own PDF
//   every   - split into chunks of N pages
//   extract - selected pages into one PDF
//   remove  - everything except the selected pages in one PDF
export async function split({ inputs, outPath, options }) {
  const file = inputs[0];
  const src = await loadPdfDoc(file);
  const total = src.getPageCount();
  const base = baseName(file.name);
  const mode = options.mode;
  const parts = []; // { name, bytes }
  const cap = options.maxOutputBytes || 100 * MB;
  let bytesTotal = 0;
  // Parts can share large resources such as images, so many small slices of a small file can add up to
  // something enormous. Stop as soon as the running total passes the plan's limit.
  const add = (name, bytes) => {
    bytesTotal += bytes.length;
    if (bytesTotal > cap) {
      throw new PdfError('OUTPUT_TOO_LARGE', 'Splitting this file would produce more than ' + Math.round(cap / MB) + ' MB of output. Choose fewer or larger parts.', 400);
    }
    parts.push({ name, bytes });
  };

  if (mode === 'ranges') {
    const ranges = parsePageSpec(options.pages, total);
    if (ranges.length > MAX_PARTS) throw new PdfError('TOO_MANY_PARTS', 'That would create too many files.', 400);
    const used = new Set();
    for (const [a, b] of ranges) {
      const idx = rangesToIndices([[a, b]]);
      add(uniqueName(base + '_pages-' + label(a, b) + '.pdf', used), await buildPdf(src, idx));
    }
  } else if (mode === 'every') {
    const n = Math.max(1, Math.floor(Number(options.every) || 1));
    const count = Math.ceil(total / n);
    if (count > MAX_PARTS) throw new PdfError('TOO_MANY_PARTS', 'That would create ' + count + ' files. Choose a larger chunk size.', 400);
    const width = String(count).length;
    for (let i = 0; i < count; i++) {
      const a = i * n + 1;
      const b = Math.min(total, a + n - 1);
      const idx = rangesToIndices([[a, b]]);
      add(base + '_part-' + pad(i + 1, width) + '_pages-' + label(a, b) + '.pdf', await buildPdf(src, idx));
    }
  } else if (mode === 'extract') {
    const idx = rangesToIndices(parsePageSpec(options.pages, total));
    add(base + '_extracted.pdf', await buildPdf(src, idx));
  } else if (mode === 'remove') {
    const drop = new Set(rangesToIndices(parsePageSpec(options.pages, total)));
    const keep = src.getPageIndices().filter((i) => !drop.has(i));
    if (!keep.length) throw new PdfError('BAD_RANGE', 'You cannot remove every page of the document.', 400);
    add(base + '_edited.pdf', await buildPdf(src, keep));
  } else {
    throw new PdfError('BAD_MODE', 'Unknown split mode.', 400);
  }

  if (parts.length === 1) {
    await fs.writeFile(outPath, parts[0].bytes);
    return {
      filename: parts[0].name,
      mime: 'application/pdf',
      meta: { mode, sourcePages: total, files: 1, outputBytes: parts[0].bytes.length },
    };
  }

  const entries = {};
  for (const p of parts) entries[p.name] = p.bytes;
  const zipped = zipSync(entries, { level: 0 });
  await fs.writeFile(outPath, zipped);
  return {
    filename: base + '_split.zip',
    mime: 'application/zip',
    meta: { mode, sourcePages: total, files: parts.length, outputBytes: zipped.length },
  };
}
