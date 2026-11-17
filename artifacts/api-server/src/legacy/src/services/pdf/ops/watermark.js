import fs from 'node:fs/promises';
import { StandardFonts, rgb, degrees } from 'pdf-lib';
import { PdfError, loadPdfDoc, parsePageSpec, rangesToIndices, stamp } from './common.js';

function parseColor(hex) {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(String(hex || ''));
  const v = m ? m[1] : '808080';
  return rgb(parseInt(v.slice(0, 2), 16) / 255, parseInt(v.slice(2, 4), 16) / 255, parseInt(v.slice(4, 6), 16) / 255);
}

// Draw text so that its visual centre sits at (cx, cy), rotated by `angle` degrees.
function drawCentered(page, text, { font, size, color, opacity, angle, cx, cy }) {
  const w = font.widthOfTextAtSize(text, size);
  const h = font.heightAtSize(size, { descender: false });
  const rad = (angle * Math.PI) / 180;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const x = cx - ((w / 2) * cos - (h / 2) * sin);
  const y = cy - ((w / 2) * sin + (h / 2) * cos);
  page.drawText(text, { x, y, size, font, color, opacity, rotate: degrees(angle) });
}

export async function watermark({ inputs, outPath, options }) {
  const file = inputs[0];
  const doc = await loadPdfDoc(file);
  const total = doc.getPageCount();
  const text = String(options.text || '').trim();

  const font = await doc.embedFont(StandardFonts.HelveticaBold);
  try {
    font.encodeText(text);
  } catch {
    throw new PdfError('WATERMARK_CHARS', 'The watermark text contains characters that are not supported. Use standard Latin letters, numbers and punctuation.', 400);
  }

  let indices = doc.getPageIndices();
  if (options.pages && options.pages !== 'all') indices = rangesToIndices(parsePageSpec(options.pages, total));

  const color = parseColor(options.color);
  const opacity = Math.min(1, Math.max(0.05, Number(options.opacity) || 0.3));
  const angle = Math.min(90, Math.max(-90, Number(options.rotation) || 0));
  const baseSize = Math.min(200, Math.max(8, Number(options.fontSize) || 64));
  const position = options.position || 'center';

  for (const i of indices) {
    const page = doc.getPage(i);
    const box = page.getMediaBox();
    const pageRotation = page.getRotation().angle || 0;
    const ang = angle + pageRotation; // keep the text upright as displayed
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const diagonal = Math.hypot(box.width, box.height);

    let size = baseSize;
    const natural = font.widthOfTextAtSize(text, size);
    const maxLen = diagonal * 0.9;
    if (position !== 'tiled' && natural > maxLen) size = Math.max(6, (size * maxLen) / natural);
    const common = { font, size, color, opacity, angle: ang };

    if (position === 'tiled') {
      const w = font.widthOfTextAtSize(text, size);
      const h = font.heightAtSize(size, { descender: false });
      const stepX = w + size * 2;
      const stepY = h + size * 3;
      let row = 0;
      for (let y = box.y - diagonal; y < box.y + box.height + diagonal; y += stepY, row++) {
        const offset = row % 2 ? stepX / 2 : 0;
        for (let x = box.x - diagonal + offset; x < box.x + box.width + diagonal; x += stepX) {
          // Rotate the grid about the page centre so the pattern is diagonal as a whole.
          const dx = x - cx;
          const dy = y - cy;
          const rad = (ang * Math.PI) / 180;
          const px = cx + dx * Math.cos(rad) - dy * Math.sin(rad);
          const py = cy + dx * Math.sin(rad) + dy * Math.cos(rad);
          if (px < box.x - w || px > box.x + box.width + w || py < box.y - w || py > box.y + box.height + w) continue;
          drawCentered(page, text, { ...common, cx: px, cy: py });
        }
      }
    } else if (position === 'top') {
      drawCentered(page, text, { ...common, cx, cy: box.y + box.height * 0.9 });
    } else if (position === 'bottom') {
      drawCentered(page, text, { ...common, cx, cy: box.y + box.height * 0.1 });
    } else {
      drawCentered(page, text, { ...common, cx, cy });
    }
  }

  stamp(doc);
  const bytes = await doc.save();
  if (options.maxOutputBytes && bytes.length > options.maxOutputBytes) {
    throw new PdfError('OUTPUT_TOO_LARGE', 'The watermarked file would be larger than ' + Math.round(options.maxOutputBytes / 1048576) + ' MB.', 400);
  }
  await fs.writeFile(outPath, bytes);
  return {
    filename: (file.name || 'document.pdf').replace(/\.pdf$/i, '') + '-watermarked.pdf',
    mime: 'application/pdf',
    meta: { pages: total, watermarkedPages: indices.length, position, outputBytes: bytes.length },
  };
}

