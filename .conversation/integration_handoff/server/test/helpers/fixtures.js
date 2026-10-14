import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';

export async function tempDir(prefix = 'pdfgenius-test-') {
  return fs.mkdtemp(path.join(os.tmpdir(), prefix));
}

// A PDF whose pages each say "<label> page N".
export async function makeTextPdf(pageCount, label = 'Sample') {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pageCount; i++) {
    const page = doc.addPage([595, 842]);
    page.drawText(label + ' page ' + i, { x: 50, y: 760, size: 24, font, color: rgb(0.1, 0.2, 0.6) });
    page.drawText('The quick brown fox jumps over the lazy dog.', { x: 50, y: 720, size: 12, font });
  }
  return doc.save();
}

// A smooth gradient with a little noise: compresses like a photograph.
export async function photoBuffer(width, height, { format = 'jpeg', quality = 95, alpha = false } = {}) {
  const channels = alpha ? 4 : 3;
  const raw = Buffer.alloc(width * height * channels);
  const noise = crypto.randomBytes(width * height);
  let n = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const o = (y * width + x) * channels;
      raw[o] = (x * 255) / width;
      raw[o + 1] = (y * 255) / height;
      raw[o + 2] = (noise[n++] % 40) + 100;
      if (alpha) raw[o + 3] = x < width / 2 ? 255 : 128;
    }
  }
  let img = sharp(raw, { raw: { width, height, channels } });
  if (format === 'png') img = img.png();
  else if (format === 'webp') img = img.webp({ quality: 90 });
  else img = img.jpeg({ quality });
  return img.toBuffer();
}

// A two page PDF with a large JPEG on the first page and a large PNG on the second.
export async function makeImagePdf() {
  const doc = await PDFDocument.create();
  const jpg = await doc.embedJpg(await photoBuffer(2400, 1600, { format: 'jpeg', quality: 95 }));
  const png = await doc.embedPng(await photoBuffer(1500, 1000, { format: 'png' }));
  const p1 = doc.addPage([595, 842]);
  p1.drawImage(jpg, { x: 20, y: 300, width: 555, height: 370 });
  const p2 = doc.addPage([595, 842]);
  p2.drawImage(png, { x: 20, y: 300, width: 555, height: 370 });
  return doc.save();
}

export async function writeFixture(dir, name, bytes) {
  const p = path.join(dir, name);
  await fs.writeFile(p, bytes);
  return { path: p, name };
}
