import fs from 'node:fs/promises';
import path from 'node:path';
import { createRequire } from 'node:module';
import * as pdfjs from 'pdfjs-dist/legacy/build/pdf.mjs';
import { PdfError } from './common.js';

const require = createRequire(import.meta.url);
const root = path.dirname(require.resolve('pdfjs-dist/package.json'));

// pdf.js wants forward slashes and a trailing slash, even for plain file system paths on Windows.
const dir = (name) => path.join(root, name).split(path.sep).join('/') + '/';

const FONT_DIR = dir('standard_fonts');
const CMAP_DIR = dir('cmaps');
const ICC_DIR = dir('iccs');
const WASM_DIR = dir('wasm');

// Open a PDF with pdf.js, translating its errors into messages a user can act on.
// Returns { pdf, destroy } and the caller must call destroy() when finished.
export async function openPdf(file) {
  const label = file.name ? ' "' + file.name + '"' : '';
  let bytes;
  try {
    bytes = await fs.readFile(file.path);
  } catch {
    throw new PdfError('FILE_MISSING', 'The uploaded file' + label + ' could not be read. Please try again.', 400);
  }
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    standardFontDataUrl: FONT_DIR,
    cMapUrl: CMAP_DIR,
    cMapPacked: true,
    iccUrl: ICC_DIR,
    wasmUrl: WASM_DIR,
    useSystemFonts: false,
    isEvalSupported: false,
    verbosity: 0,
  });
  try {
    const pdf = await task.promise;
    return { pdf, destroy: () => task.destroy() };
  } catch (e) {
    if (e?.name === 'PasswordException') {
      throw new PdfError('PDF_ENCRYPTED', 'The PDF' + label + ' is password-protected. Remove its password first, then try again.');
    }
    throw new PdfError('PDF_INVALID', 'The PDF' + label + ' could not be read. It may be corrupted or not a real PDF.');
  }
}
