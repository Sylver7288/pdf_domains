import {
  Combine, Scissors, Minimize2, LockKeyhole, Droplets, ImagePlus, Images, RotateCw,
  Sparkles, ListChecks, CircleHelp, MessagesSquare,
} from 'lucide-react';

// The tool catalogue drives the home page, the tools page, the sidebar and every tool screen.
// `fields` describes the options form; the server re-validates everything, so this is for usability.

const PAGES_HELP = 'Use commas and dashes, for example 1-3, 5, 8-10';

export const TOOLS = [
  {
    slug: 'merge', name: 'Merge PDF', icon: Combine, hue: '#4f46e5',
    tagline: 'Combine several PDFs into one document',
    description: 'Add your files, put them in the right order and download a single merged PDF.',
    accept: 'pdf', multiple: true, minFiles: 2, action: 'Merge PDFs',
    fields: [],
  },
  {
    slug: 'split', name: 'Split PDF', icon: Scissors, hue: '#e5484d',
    tagline: 'Separate pages or ranges into new files',
    description: 'Split by page ranges, every N pages, or pull out only the pages you need.',
    accept: 'pdf', multiple: false, action: 'Split PDF',
    fields: [
      {
        name: 'mode', type: 'choice', label: 'How should it be split?', default: 'ranges',
        options: [
          { value: 'ranges', title: 'By ranges', desc: 'One file for each range you list' },
          { value: 'every', title: 'Every N pages', desc: 'Equal chunks, delivered as a ZIP' },
          { value: 'extract', title: 'Extract pages', desc: 'Selected pages in a single PDF' },
          { value: 'remove', title: 'Remove pages', desc: 'Keep everything except these pages' },
        ],
      },
      { name: 'pages', type: 'text', label: 'Pages', placeholder: '1-3, 5, 8-10', help: PAGES_HELP, showIf: (v) => v.mode !== 'every' },
      { name: 'every', type: 'number', label: 'Pages per file', default: 1, min: 1, max: 5000, showIf: (v) => v.mode === 'every' },
    ],
    validate: (v) => {
      if (v.mode === 'every') return Number(v.every) >= 1 ? null : 'Enter how many pages each file should contain.';
      return String(v.pages || '').trim() ? null : 'Enter the pages you want, for example 1-3, 5, 8-10.';
    },
  },
  {
    slug: 'compress', name: 'Compress PDF', icon: Minimize2, hue: '#0e9f6e',
    tagline: 'Shrink file size while keeping it readable',
    description: 'Recompresses embedded images and strips unused data. You see the real before and after size.',
    accept: 'pdf', multiple: false, action: 'Compress PDF',
    fields: [
      {
        name: 'level', type: 'choice', label: 'Compression level', default: 'medium',
        options: [
          { value: 'low', title: 'Light', desc: 'Best quality, smaller file' },
          { value: 'medium', title: 'Recommended', desc: 'Good balance of size and quality' },
          { value: 'high', title: 'Maximum', desc: 'Smallest file, lower image quality', pro: true },
        ],
      },
    ],
  },
  {
    slug: 'protect', name: 'Protect PDF', icon: LockKeyhole, hue: '#d97706',
    tagline: 'Lock a PDF with a password (AES-256)',
    description: 'Encrypt your document so it cannot be opened without the password.',
    accept: 'pdf', multiple: false, action: 'Protect PDF',
    fields: [
      { name: 'userPassword', type: 'password', label: 'Password to open the file', placeholder: 'At least 4 characters', required: true, autoComplete: 'new-password' },
      { name: 'confirm', type: 'password', label: 'Confirm password', placeholder: 'Type it again', clientOnly: true, autoComplete: 'new-password' },
      { name: 'ownerPassword', type: 'password', label: 'Owner password (optional)', placeholder: 'Needed to change permissions', pro: true, help: 'Must be different from the open password.', autoComplete: 'new-password' },
      {
        name: 'permissions', type: 'checks', label: 'Allow people who open the file to', pro: true,
        options: [
          { name: 'allowPrint', label: 'Print the document', default: true },
          { name: 'allowCopy', label: 'Copy text and images', default: true },
          { name: 'allowModify', label: 'Edit, annotate and fill forms', default: true },
        ],
      },
    ],
    validate: (v) => {
      if (String(v.userPassword || '').length < 4) return 'The password must be at least 4 characters.';
      if (v.userPassword !== v.confirm) return 'The two passwords do not match.';
      if (v.ownerPassword && v.ownerPassword === v.userPassword) return 'The owner password must be different from the open password.';
      return null;
    },
  },
  {
    slug: 'watermark', name: 'Add Watermark', icon: Droplets, hue: '#0891b2',
    tagline: 'Stamp text across your pages',
    description: 'Add a text watermark with your own size, colour, opacity and angle.',
    accept: 'pdf', multiple: false, action: 'Add watermark',
    fields: [
      { name: 'text', type: 'text', label: 'Watermark text', placeholder: 'CONFIDENTIAL', default: 'CONFIDENTIAL', maxLength: 60, required: true, help: 'Letters, numbers and standard punctuation.' },
      {
        name: 'position', type: 'choice', label: 'Position', default: 'center',
        options: [
          { value: 'center', title: 'Centre', desc: 'One watermark in the middle' },
          { value: 'top', title: 'Top', desc: 'Near the top edge' },
          { value: 'bottom', title: 'Bottom', desc: 'Near the bottom edge' },
          { value: 'tiled', title: 'Tiled', desc: 'Repeated across the whole page', pro: true },
        ],
      },
      { name: 'fontSize', type: 'range', label: 'Size', default: 64, min: 16, max: 160, step: 2, unit: 'pt' },
      { name: 'opacity', type: 'range', label: 'Opacity', default: 30, min: 5, max: 100, step: 5, unit: '%', transform: (v) => Number(v) / 100 },
      { name: 'rotation', type: 'range', label: 'Rotation', default: 45, min: -90, max: 90, step: 5, unit: '°' },
      { name: 'color', type: 'color', label: 'Colour', default: '#d92d20' },
      { name: 'pages', type: 'text', label: 'Pages (optional)', placeholder: 'All pages', help: 'Leave empty for every page. ' + PAGES_HELP },
    ],
    validate: (v) => (String(v.text || '').trim() ? null : 'Enter the watermark text.'),
  },
  {
    slug: 'image-to-pdf', name: 'Image to PDF', icon: ImagePlus, hue: '#c026d3',
    tagline: 'Turn JPG, PNG and WebP images into a PDF',
    description: 'Combine one or many images into a clean PDF, one image per page, in the order you choose.',
    accept: 'image', multiple: true, minFiles: 1, action: 'Create PDF',
    fields: [
      {
        name: 'pageSize', type: 'choice', label: 'Page size', default: 'A4',
        options: [
          { value: 'A4', title: 'A4', desc: '210 x 297 mm' },
          { value: 'Letter', title: 'US Letter', desc: '8.5 x 11 in' },
          { value: 'fit', title: 'Fit to image', desc: 'Page matches each image' },
        ],
      },
      {
        name: 'orientation', type: 'choice', label: 'Orientation', default: 'auto',
        showIf: (v) => v.pageSize !== 'fit',
        options: [
          { value: 'auto', title: 'Automatic', desc: 'Follows each image' },
          { value: 'portrait', title: 'Portrait', desc: 'Always upright' },
          { value: 'landscape', title: 'Landscape', desc: 'Always wide' },
        ],
      },
      {
        name: 'margin', type: 'choice', label: 'Margin', default: 'small',
        options: [
          { value: 'none', title: 'None', desc: 'Edge to edge' },
          { value: 'small', title: 'Small', desc: 'A neat border' },
          { value: 'large', title: 'Large', desc: 'More white space' },
        ],
      },
    ],
  },
  {
    slug: 'pdf-to-image', name: 'PDF to Image', icon: Images, hue: '#2563eb',
    tagline: 'Export pages as PNG or JPG images',
    description: 'Render real pages from your PDF as high quality images. Several pages arrive as a ZIP.',
    accept: 'pdf', multiple: false, action: 'Convert to images',
    fields: [
      {
        name: 'format', type: 'choice', label: 'Image format', default: 'png',
        options: [
          { value: 'png', title: 'PNG', desc: 'Sharp text, larger files' },
          { value: 'jpg', title: 'JPG', desc: 'Smaller files' },
        ],
      },
      {
        name: 'dpi', type: 'select', label: 'Resolution', default: 150,
        options: [
          { value: 72, label: '72 DPI (screen)' },
          { value: 100, label: '100 DPI' },
          { value: 150, label: '150 DPI (recommended)' },
          { value: 200, label: '200 DPI', pro: true },
          { value: 300, label: '300 DPI (print)', pro: true },
        ],
        proFrom: 150,
      },
      { name: 'pages', type: 'text', label: 'Pages (optional)', placeholder: 'All pages', help: 'Leave empty to convert every page. ' + PAGES_HELP },
    ],
  },
  {
    slug: 'rotate', name: 'Rotate PDF', icon: RotateCw, hue: '#0284c7',
    tagline: 'Rotate PDF pages permanently',
    description: 'Rotate all pages, odd/even pages or specific page numbers by 90°, 180° or 270° clockwise.',
    accept: 'pdf', multiple: false, action: 'Rotate PDF',
    fields: [
      {
        name: 'rotation', type: 'choice', label: 'Rotation angle', default: 90,
        options: [
          { value: 90, title: '90° clockwise', desc: 'Quarter turn right' },
          { value: 180, title: '180°', desc: 'Upside down' },
          { value: 270, title: '270° (90° counter-clockwise)', desc: 'Quarter turn left' },
        ],
      },
      {
        name: 'scope', type: 'choice', label: 'Which pages?', default: 'all',
        options: [
          { value: 'all', title: 'All pages', desc: 'Rotate every page in the document' },
          { value: 'odd', title: 'Odd pages only', desc: 'Pages 1, 3, 5...' },
          { value: 'even', title: 'Even pages only', desc: 'Pages 2, 4, 6...' },
          { value: 'custom', title: 'Specific pages', desc: 'Select individual pages or ranges' },
        ],
      },
      {
        name: 'pages', type: 'text', label: 'Pages', placeholder: '1-3, 5, 8-10', help: PAGES_HELP,
        showIf: (v) => v.scope === 'custom',
      },
    ],
    validate: (v) => {
      if (v.scope === 'custom' && !String(v.pages || '').trim()) {
        return 'Enter the pages you want to rotate, for example 1-3, 5, 8-10.';
      }
      return null;
    },
  },
];

export const toolBySlug = (slug) => TOOLS.find((t) => t.slug === slug);

export const AI_MODES = [
  { slug: 'summarize', name: 'AI Summarizer', short: 'Summary', icon: Sparkles, tagline: 'Get the gist of any PDF in seconds' },
  { slug: 'key-points', name: 'Key Points', short: 'Key points', icon: ListChecks, tagline: 'Pull out the facts that matter' },
  { slug: 'qa', name: 'Questions & Answers', short: 'Ask a question', icon: CircleHelp, tagline: 'Ask anything, get an answer with page references' },
  { slug: 'chat', name: 'Chat with PDF', short: 'Chat', icon: MessagesSquare, tagline: 'Have a conversation with your document' },
];

export const aiModeBySlug = (slug) => AI_MODES.find((m) => m.slug === slug);

// Human readable names for history rows.
const TOOL_LABELS = Object.fromEntries([
  ...TOOLS.map((t) => [t.slug, t.name]),
  ['summarize', 'AI summary'], ['key-points', 'Key points'], ['qa', 'Question & answer'], ['chat', 'Chat message'],
]);
export const toolLabel = (slug) => TOOL_LABELS[slug] || slug;
