import fs from 'node:fs/promises';
import zlib from 'node:zlib';
import sharp from 'sharp';
import { PDFName, PDFDict, PDFArray, PDFRef, PDFRawStream, PDFStream, PDFNumber, PDFBool } from 'pdf-lib';
import { loadPdfDoc, stamp } from './common.js';

// low      keeps image resolution and only re-encodes existing JPEGs
// medium   recommended: moderate downscaling and JPEG quality
// high     maximum: aggressive downscaling and quality
const LEVELS = {
  low: { quality: 85, maxDim: Infinity, flateToJpeg: false, stripMeta: false },
  medium: { quality: 72, maxDim: 1800, flateToJpeg: true, stripMeta: true },
  high: { quality: 55, maxDim: 1200, flateToJpeg: true, stripMeta: true },
};

const N = (s) => PDFName.of(s);
const SUBTYPE = N('Subtype');
const FILTER = N('Filter');
const DECODE_PARMS = N('DecodeParms');
const COLOR_SPACE = N('ColorSpace');
const WIDTH = N('Width');
const HEIGHT = N('Height');
const BPC = N('BitsPerComponent');
const SMASK = N('SMask');
const MASK = N('Mask');

const MAX_RAW_BYTES = 160 * 1024 * 1024;
const MAX_PIXELS = 50_000_000;

const nameOf = (obj) => (obj instanceof PDFName ? obj.asString() : null);
const numOf = (obj) => (obj instanceof PDFNumber ? obj.asNumber() : null);

function filterNames(ctx, filter) {
  if (!filter) return [];
  if (filter instanceof PDFName) return [filter.asString()];
  if (filter instanceof PDFArray) return filter.asArray().map((f) => nameOf(ctx.lookup(f)) || '?');
  return ['?'];
}

function channelsOf(ctx, cs) {
  if (cs instanceof PDFName) {
    const s = cs.asString();
    if (s === '/DeviceRGB') return 3;
    if (s === '/DeviceGray') return 1;
    return 0;
  }
  if (cs instanceof PDFArray && cs.size() >= 1) {
    const kind = nameOf(ctx.lookup(cs.get(0)));
    if (kind === '/CalRGB') return 3;
    if (kind === '/CalGray') return 1;
    if (kind === '/ICCBased' && cs.size() >= 2) {
      const profile = ctx.lookup(cs.get(1));
      const n = profile instanceof PDFStream ? numOf(profile.dict.lookup(N('N'))) : null;
      return n === 1 || n === 3 ? n : 0;
    }
  }
  return 0;
}

// Undo PNG-style row predictors (PDF Predictor 10 to 15) for 8-bit images.
function unpredictPng(data, width, height, bpp) {
  const rowLen = width * bpp;
  if (data.length < height * (rowLen + 1)) throw new Error('short image data');
  const out = new Uint8Array(rowLen * height);
  let pos = 0;
  for (let y = 0; y < height; y++) {
    const filterType = data[pos++];
    const row = y * rowLen;
    const prev = row - rowLen;
    for (let x = 0; x < rowLen; x++) {
      const raw = data[pos++];
      const a = x >= bpp ? out[row + x - bpp] : 0;
      const b = y > 0 ? out[prev + x] : 0;
      const c = x >= bpp && y > 0 ? out[prev + x - bpp] : 0;
      let v;
      if (filterType === 0) v = raw;
      else if (filterType === 1) v = raw + a;
      else if (filterType === 2) v = raw + b;
      else if (filterType === 3) v = raw + ((a + b) >> 1);
      else if (filterType === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        v = raw + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      } else throw new Error('unknown row filter');
      out[row + x] = v & 255;
    }
  }
  return out;
}

// Decode a raw or Flate-compressed 8-bit image to packed pixels, or return null if unsupported.
function decodeRaw(ctx, stream, filters, width, height, channels) {
  const expected = width * height * channels;
  if (expected > MAX_RAW_BYTES) return null;
  const contents = stream.getContents();
  if (filters.length === 0) return contents.length >= expected ? contents.subarray(0, expected) : null;
  if (filters.length !== 1 || filters[0] !== '/FlateDecode') return null;

  let parms = stream.dict.lookup(DECODE_PARMS);
  if (parms instanceof PDFArray) parms = parms.size() ? ctx.lookup(parms.get(0)) : undefined;
  let predictor = 1;
  if (parms instanceof PDFDict) {
    predictor = numOf(parms.lookup(N('Predictor'))) ?? 1;
    const colors = numOf(parms.lookup(N('Colors'))) ?? 1;
    const bits = numOf(parms.lookup(BPC)) ?? 8;
    const columns = numOf(parms.lookup(N('Columns'))) ?? 1;
    if (predictor >= 10 && (colors !== channels || bits !== 8 || columns !== width)) return null;
  }
  if (predictor === 2 || (predictor > 1 && predictor < 10) || predictor > 15) return null;

  const limit = predictor >= 10 ? height * (width * channels + 1) : expected;
  const inflated = zlib.inflateSync(contents, { maxOutputLength: limit + 1024, finishFlush: zlib.constants.Z_SYNC_FLUSH });
  if (predictor >= 10) return unpredictPng(inflated, width, height, channels);
  return inflated.length >= expected ? inflated.subarray(0, expected) : null;
}

async function recompressImage(ctx, ref, stream, cfg) {
  const dict = stream.dict;
  const imageMask = dict.lookup(N('ImageMask'));
  if (imageMask instanceof PDFBool && imageMask.asBoolean()) return false;
  if (dict.has(MASK) || dict.has(N('Decode')) || dict.has(N('SMaskInData'))) return false;

  const width = numOf(dict.lookup(WIDTH));
  const height = numOf(dict.lookup(HEIGHT));
  if (!width || !height || width * height < 4096) return false;
  if ((numOf(dict.lookup(BPC)) ?? 8) !== 8) return false;

  const channels = channelsOf(ctx, dict.lookup(COLOR_SPACE));
  if (!channels) return false;

  const original = stream.getContents();
  if (original.length < 8192) return false;

  const filters = filterNames(ctx, dict.lookup(FILTER));
  const isJpeg = filters.length === 1 && filters[0] === '/DCTDecode';
  let image;
  if (isJpeg) {
    const meta = await sharp(original, { failOn: 'none', limitInputPixels: MAX_PIXELS }).metadata();
    if (meta.channels !== channels || meta.space === 'cmyk') return false;
    image = sharp(original, { failOn: 'none', ignoreIcc: true, limitInputPixels: MAX_PIXELS });
  } else {
    if (!cfg.flateToJpeg) return false;
    const raw = decodeRaw(ctx, stream, filters, width, height, channels);
    if (!raw) return false;
    image = sharp(raw, { raw: { width, height, channels }, limitInputPixels: MAX_PIXELS });
  }

  const scale = Math.min(1, cfg.maxDim / Math.max(width, height));
  const newW = Math.max(1, Math.round(width * scale));
  const newH = Math.max(1, Math.round(height * scale));
  if (scale < 1) image = image.resize(newW, newH, { fit: 'fill', kernel: 'lanczos3' });

  const out = await image.jpeg({ quality: cfg.quality, mozjpeg: true, chromaSubsampling: '4:2:0' }).toBuffer({ resolveWithObject: true });
  if (out.info.channels !== channels) return false;
  const worthIt = out.data.length < original.length * (isJpeg ? 0.92 : 0.8);
  if (!worthIt) return false;

  const next = dict.clone(ctx);
  next.set(WIDTH, PDFNumber.of(out.info.width));
  next.set(HEIGHT, PDFNumber.of(out.info.height));
  next.set(BPC, PDFNumber.of(8));
  next.set(FILTER, N('DCTDecode'));
  next.delete(DECODE_PARMS);
  ctx.assign(ref, PDFRawStream.of(next, new Uint8Array(out.data)));
  return true;
}

// Soft masks must stay lossless, so remember which image objects are used as masks.
function findMaskRefs(ctx) {
  const refs = new Set();
  for (const [, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    for (const key of [SMASK, MASK]) {
      const v = obj.dict.get(key);
      if (v instanceof PDFRef) refs.add(v.tag);
    }
  }
  return refs;
}

// Delete indirect objects that nothing references any more (old revisions, orphaned streams).
function dropUnreachable(ctx) {
  const seen = new Set();
  const stack = [ctx.trailerInfo.Root, ctx.trailerInfo.Info];
  while (stack.length) {
    const obj = stack.pop();
    if (!obj) continue;
    if (obj instanceof PDFRef) {
      if (seen.has(obj.tag)) continue;
      seen.add(obj.tag);
      stack.push(ctx.lookup(obj));
    } else if (obj instanceof PDFDict) {
      for (const [, v] of obj.entries()) stack.push(v);
    } else if (obj instanceof PDFArray) {
      for (const v of obj.asArray()) stack.push(v);
    } else if (obj instanceof PDFStream) {
      stack.push(obj.dict);
    }
  }
  let removed = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (!seen.has(ref.tag)) {
      ctx.delete(ref);
      removed++;
    }
  }
  return removed;
}

export async function compress({ inputs, outPath, options }) {
  const file = inputs[0];
  const level = LEVELS[options.level] ? options.level : 'medium';
  const cfg = LEVELS[level];
  const originalBytes = (await fs.stat(file.path)).size;

  const doc = await loadPdfDoc(file);
  const ctx = doc.context;
  const maskRefs = findMaskRefs(ctx);
  let images = 0;
  let recompressed = 0;
  for (const [ref, obj] of ctx.enumerateIndirectObjects()) {
    if (!(obj instanceof PDFRawStream)) continue;
    if (nameOf(obj.dict.lookup(SUBTYPE)) !== '/Image') continue;
    images++;
    if (maskRefs.has(ref.tag)) continue;
    try {
      if (await recompressImage(ctx, ref, obj, cfg)) recompressed++;
    } catch {
      // An image we cannot decode is simply left as it was.
    }
  }

  if (cfg.stripMeta) doc.catalog.delete(N('Metadata'));
  const removedObjects = dropUnreachable(ctx);
  stamp(doc);
  const bytes = await doc.save({ useObjectStreams: true });

  const meta = { level, originalBytes, images, imagesRecompressed: recompressed, removedObjects, pages: doc.getPageCount() };
  if (bytes.length >= originalBytes) {
    // Nothing to gain: hand back the original untouched rather than a larger file.
    await fs.copyFile(file.path, outPath);
    return {
      filename: file.name || 'document.pdf',
      mime: 'application/pdf',
      counted: false,
      meta: { ...meta, outputBytes: originalBytes, savedBytes: 0, savedPercent: 0, noGain: true },
    };
  }
  await fs.writeFile(outPath, bytes);
  const savedBytes = originalBytes - bytes.length;
  return {
    filename: (file.name || 'document.pdf').replace(/\.pdf$/i, '') + '-compressed.pdf',
    mime: 'application/pdf',
    meta: { ...meta, outputBytes: bytes.length, savedBytes, savedPercent: Math.round((savedBytes / originalBytes) * 1000) / 10 },
  };
}
