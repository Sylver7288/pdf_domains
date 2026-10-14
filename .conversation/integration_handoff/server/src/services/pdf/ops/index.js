export { merge } from './merge.js';
export { split } from './split.js';
export { compress } from './compress.js';
export { protect } from './protect.js';
export { watermark } from './watermark.js';
export { imageToPdf } from './imageToPdf.js';
export { pdfToImage } from './pdfToImage.js';
export { extractText } from './extractText.js';
export { rotate } from './rotate.js';

// Test-only operation that never finishes, used to prove that a stuck job is killed for real.
export const __hang = process.env.NODE_ENV === 'test' ? () => new Promise(() => {}) : undefined;
