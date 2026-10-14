import { PdfError } from './common.js';
import { openPdf } from './pdfjs.js';

function pageText(items) {
  const parts = [];
  for (const item of items) {
    if (typeof item.str !== 'string') continue;
    parts.push(item.str + (item.hasEOL ? '\n' : ''));
  }
  return parts
    .join(' ')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Returns the text of every page, so answers can cite page numbers.
export async function extractText({ inputs, options = {} }) {
  const maxPages = options.maxPages || 2000;
  const maxChars = options.maxChars || 3_000_000;
  const { pdf, destroy } = await openPdf(inputs[0]);
  try {
    const total = pdf.numPages;
    if (total > maxPages) throw new PdfError('TOO_MANY_PAGES', 'This PDF has ' + total + ' pages. The limit for AI features is ' + maxPages + '.', 400);
    const pages = [];
    let chars = 0;
    let truncated = false;
    for (let i = 1; i <= total; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      const text = pageText(content.items);
      page.cleanup();
      chars += text.length;
      pages.push(text);
      if (chars > maxChars) {
        truncated = true;
        break;
      }
    }
    return { pages, pageCount: total, chars, truncated };
  } finally {
    await destroy();
  }
}
