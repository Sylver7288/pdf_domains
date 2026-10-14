import fs from 'node:fs/promises';
import { encryptPDF } from '@pdfsmaller/pdf-encrypt';
import { PdfError, loadPdfDoc } from './common.js';

// Encrypts with AES-256 (PDF 2.0, revision 6). The user password is required to open the file.
// The optional owner password and permission flags restrict printing, copying and editing.
export async function protect({ inputs, outPath, options }) {
  const file = inputs[0];
  // Parsing first gives a clear error for broken or already protected files.
  const doc = await loadPdfDoc(file);
  const pages = doc.getPageCount();
  const bytes = await fs.readFile(file.path);

  const perms = options.permissions || {};
  let encrypted;
  try {
    encrypted = await encryptPDF(new Uint8Array(bytes), options.userPassword, {
      algorithm: 'AES-256',
      ownerPassword: options.ownerPassword || undefined,
      allowPrinting: perms.print !== false,
      allowCopying: perms.copy !== false,
      allowModifying: perms.modify !== false,
      allowAnnotating: perms.modify !== false,
      allowFillingForms: perms.modify !== false,
    });
  } catch (e) {
    if (e?.code === 'ALREADY_ENCRYPTED') throw new PdfError('PDF_ENCRYPTED', 'This PDF is already password-protected.');
    if (e?.name === 'PasswordEncodingError') throw new PdfError('BAD_PASSWORD', 'That password contains characters that cannot be used. Try a different one.', 400);
    throw new PdfError('PROTECT_FAILED', 'This PDF could not be encrypted. It may use features that are not supported.');
  }

  await fs.writeFile(outPath, encrypted);
  const name = (file.name || 'document.pdf').replace(/\.pdf$/i, '') + '-protected.pdf';
  return {
    filename: name,
    mime: 'application/pdf',
    meta: {
      pages,
      algorithm: 'AES-256',
      ownerPassword: Boolean(options.ownerPassword),
      restrictions: ['print', 'copy', 'modify'].filter((k) => perms[k] === false),
      outputBytes: encrypted.length,
    },
  };
}
