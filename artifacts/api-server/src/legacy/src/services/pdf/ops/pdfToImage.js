import fs from 'node:fs/promises';
import { createCanvas } from '@napi-rs/canvas';
import { zipSync } from 'fflate';
import { PdfError, parsePageSpec, rangesToIndices, baseName, pad } from './common.js';
import { openPdf } from './pdfjs.js';

const MAX_SIDE_PX = 8000;
const MAX_PIXELS = 50_000_000;
const MB = 1024 * 1024;

export async function pdfToImage({ inputs, outPath, options }) {
  const file = inputs[0];
  const format = options.format === 'jpg' ? 'jpg' : 'png';
  const dpi = Math.min(options.maxDpi || 300, Math.max(36, Number(options.dpi) || 150));
  const maxPages = options.maxPages || 10;

  const { pdf, destroy } = await openPdf(file);
  try {
    const total = pdf.numPages;
    let indices = Array.from({ length: total }, (_, i) => i);
    if (options.pages && options.pages !== 'all') indices = rangesToIndices(parsePageSpec(options.pages, total));
    if (indices.length > maxPages) {
      throw new PdfError('TOO_MANY_PAGES', 'Your plan converts up to ' + maxPages + ' pages at a time. Select a smaller page range such as 1-' + maxPages + '.', 400);
    }

    const base = baseName(file.name);
    const width = String(total).length;
    const ext = format === 'jpg' ? 'jpg' : 'png';
    const files = [];
    const cap = options.maxOutputBytes || 100 * MB;
    let bytesTotal = 0;
    for (const i of indices) {
      const page = await pdf.getPage(i + 1);
      let scale = dpi / 72;
      const natural = page.getViewport({ scale: 1 });
      const longest = Math.max(natural.width, natural.height) * scale;
      if (longest > MAX_SIDE_PX) scale *= MAX_SIDE_PX / longest;
      const pixels = natural.width * scale * natural.height * scale;
      if (pixels > MAX_PIXELS) scale *= Math.sqrt(MAX_PIXELS / pixels);

      const viewport = page.getViewport({ scale });
      const canvas = createCanvas(Math.max(1, Math.ceil(viewport.width)), Math.max(1, Math.ceil(viewport.height)));
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport, canvas }).promise;
      const data = format === 'jpg' ? canvas.toBuffer('image/jpeg', 90) : canvas.toBuffer('image/png');
      bytesTotal += data.length;
      if (bytesTotal > cap) {
        throw new PdfError('OUTPUT_TOO_LARGE', 'These pages would produce more than ' + Math.round(cap / MB) + ' MB of images. Convert fewer pages, use JPG, or lower the resolution.', 400);
      }
      files.push({ name: base + '_page-' + pad(i + 1, width) + '.' + ext, data, width: canvas.width, height: canvas.height });
      page.cleanup();
    }

    const meta = { sourcePages: total, pages: files.length, format, dpi: Math.round(dpi), width: files[0].width, height: files[0].height };
    if (files.length === 1) {
      await fs.writeFile(outPath, files[0].data);
      return { filename: files[0].name, mime: format === 'jpg' ? 'image/jpeg' : 'image/png', meta: { ...meta, outputBytes: files[0].data.length } };
    }
    const entries = {};
    for (const f of files) entries[f.name] = new Uint8Array(f.data);
    const zipped = zipSync(entries, { level: 0 });
    await fs.writeFile(outPath, zipped);
    return { filename: base + '_images.zip', mime: 'application/zip', meta: { ...meta, outputBytes: zipped.length } };
  } finally {
    await destroy();
  }
}
