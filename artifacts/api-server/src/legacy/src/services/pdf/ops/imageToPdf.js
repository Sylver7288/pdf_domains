import fs from 'node:fs/promises';
import sharp from 'sharp';
import { PDFDocument } from 'pdf-lib';
import { PdfError, baseName, stamp } from './common.js';

const PAGE_SIZES = { A4: [595.28, 841.89], Letter: [612, 792] };
const MARGINS = { none: 0, small: 18, large: 36 };
const MAX_PAGE_PT = 14400;

// Turn any supported image into bytes pdf-lib can embed: a JPEG or an 8-bit PNG,
// with EXIF orientation applied and CMYK converted to RGB.
async function normalise(buffer, name, maxPixels) {
  let meta;
  try {
    meta = await sharp(buffer, { failOn: 'none', limitInputPixels: maxPixels }).metadata();
  } catch (e) {
    if (/pixel limit/i.test(String(e?.message))) {
      throw new PdfError('IMAGE_TOO_LARGE', '"' + name + '" is too large. The limit is ' + Math.round(maxPixels / 1e6) + ' megapixels.', 400);
    }
    throw new PdfError('IMAGE_INVALID', '"' + name + '" is not a valid image.');
  }
  // A tiny file can describe an enormous picture. Check the declared size before decoding anything.
  if (!meta.width || !meta.height || meta.width * meta.height > maxPixels) {
    throw new PdfError('IMAGE_TOO_LARGE', '"' + name + '" is too large (' + Math.round((meta.width * meta.height) / 1e6) + ' megapixels). The limit is ' + Math.round(maxPixels / 1e6) + ' megapixels.', 400);
  }
  const plainJpeg = meta.format === 'jpeg' && (meta.space === 'srgb' || meta.space === 'b-w') && (meta.orientation || 1) === 1;
  if (plainJpeg) return { kind: 'jpg', bytes: buffer, width: meta.width, height: meta.height };

  const base = sharp(buffer, { failOn: 'none', limitInputPixels: maxPixels }).rotate();
  try {
    if (meta.format === 'jpeg' || !meta.hasAlpha) {
      const out = await base.toColourspace('srgb').flatten({ background: '#ffffff' }).jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
      return { kind: 'jpg', bytes: out.data, width: out.info.width, height: out.info.height };
    }
    const out = await base.toColourspace('srgb').png().toBuffer({ resolveWithObject: true });
    return { kind: 'png', bytes: out.data, width: out.info.width, height: out.info.height };
  } catch {
    throw new PdfError('IMAGE_INVALID', '"' + name + '" could not be decoded.');
  }
}

export async function imageToPdf({ inputs, outPath, options }) {
  if (!inputs?.length) throw new PdfError('NEED_FILES', 'Select at least one image.', 400);
  const sizeKey = options.pageSize || 'A4';
  const orientation = options.orientation || 'auto';
  const margin = MARGINS[options.margin] ?? MARGINS.small;
  const maxPixels = options.maxImagePixels || 40_000_000;

  const doc = await PDFDocument.create();
  for (const file of inputs) {
    const buffer = await fs.readFile(file.path);
    const img = await normalise(buffer, file.name || 'image', maxPixels);
    const embedded = img.kind === 'png' ? await doc.embedPng(img.bytes) : await doc.embedJpg(img.bytes);

    let pageW;
    let pageH;
    if (sizeKey === 'fit') {
      // 1 pixel = 0.75 pt (96 DPI) so photos do not become enormous pages.
      pageW = Math.min(MAX_PAGE_PT, Math.max(36, img.width * 0.75 + margin * 2));
      pageH = Math.min(MAX_PAGE_PT, Math.max(36, img.height * 0.75 + margin * 2));
    } else {
      [pageW, pageH] = PAGE_SIZES[sizeKey] || PAGE_SIZES.A4;
      const landscape = orientation === 'landscape' || (orientation === 'auto' && img.width > img.height);
      if (landscape) [pageW, pageH] = [pageH, pageW];
    }

    const page = doc.addPage([pageW, pageH]);
    const availW = pageW - margin * 2;
    const availH = pageH - margin * 2;
    const scale = Math.min(availW / img.width, availH / img.height);
    const w = img.width * scale;
    const h = img.height * scale;
    page.drawImage(embedded, { x: (pageW - w) / 2, y: (pageH - h) / 2, width: w, height: h });
  }

  stamp(doc);
  const bytes = await doc.save();
  if (options.maxOutputBytes && bytes.length > options.maxOutputBytes) {
    throw new PdfError('OUTPUT_TOO_LARGE', 'The converted file would be larger than ' + Math.round(options.maxOutputBytes / 1048576) + ' MB.', 400);
  }
  await fs.writeFile(outPath, bytes);
  const filename = inputs.length === 1 ? baseName(inputs[0].name, 'image') + '.pdf' : 'images.pdf';
  return {
    filename,
    mime: 'application/pdf',
    meta: { images: inputs.length, pages: inputs.length, pageSize: sizeKey, outputBytes: bytes.length },
  };
}
