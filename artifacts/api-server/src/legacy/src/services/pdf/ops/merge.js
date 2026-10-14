import fs from 'node:fs/promises';
import { PDFDocument } from 'pdf-lib';
import { PdfError, loadPdfDoc, stamp } from './common.js';

export async function merge({ inputs, outPath, options = {} }) {
  if (!inputs || inputs.length < 2) throw new PdfError('NEED_MORE_FILES', 'Select at least two PDF files to merge.', 400);
  const out = await PDFDocument.create();
  let pages = 0;
  for (const file of inputs) {
    const src = await loadPdfDoc(file);
    const copied = await out.copyPages(src, src.getPageIndices());
    for (const page of copied) out.addPage(page);
    pages += copied.length;
  }
  stamp(out);
  const bytes = await out.save();
  if (options.maxOutputBytes && bytes.length > options.maxOutputBytes) {
    throw new PdfError('OUTPUT_TOO_LARGE', 'The merged file would be larger than ' + Math.round(options.maxOutputBytes / 1048576) + ' MB.', 400);
  }
  await fs.writeFile(outPath, bytes);
  return {
    filename: 'merged.pdf',
    mime: 'application/pdf',
    meta: { files: inputs.length, pages, outputBytes: bytes.length },
  };
}
