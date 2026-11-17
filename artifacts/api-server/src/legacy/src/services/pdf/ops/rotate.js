import fs from 'node:fs/promises';
import { degrees } from 'pdf-lib';
import { PdfError, loadPdfDoc, parsePageSpec, rangesToIndices, stamp } from './common.js';

export async function rotate({ inputs, outPath, options }) {
  const file = inputs[0];
  const doc = await loadPdfDoc(file);
  const total = doc.getPageCount();

  const angle = Number(options.rotation) || 90; // 90, 180, 270
  const scope = options.scope || 'all'; // 'all', 'odd', 'even', 'custom'

  let indices = doc.getPageIndices();
  if (scope === 'odd') {
    indices = indices.filter((i) => (i + 1) % 2 === 1);
  } else if (scope === 'even') {
    indices = indices.filter((i) => (i + 1) % 2 === 0);
  } else if (scope === 'custom' && options.pages) {
    indices = rangesToIndices(parsePageSpec(options.pages, total));
  }

  for (const i of indices) {
    const page = doc.getPage(i);
    const currentAngle = page.getRotation().angle || 0;
    const newAngle = (currentAngle + angle) % 360;
    page.setRotation(degrees(newAngle));
  }

  stamp(doc);
  const bytes = await doc.save();
  if (options.maxOutputBytes && bytes.length > options.maxOutputBytes) {
    throw new PdfError('OUTPUT_TOO_LARGE', 'The rotated file would be larger than ' + Math.round(options.maxOutputBytes / 1048576) + ' MB.', 400);
  }
  await fs.writeFile(outPath, bytes);

  return {
    filename: (file.name || 'document.pdf').replace(/\.pdf$/i, '') + '-rotated.pdf',
    mime: 'application/pdf',
    meta: {
      pages: total,
      rotatedPages: indices.length,
      rotation: angle,
      scope,
      outputBytes: bytes.length,
    },
  };
}
