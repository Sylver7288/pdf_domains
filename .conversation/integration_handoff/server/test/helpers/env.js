// Import this first in any test file that loads application modules without the full harness.
// It guarantees test mode and keeps any accidental data files out of the project folder.
import os from 'node:os';
import path from 'node:path';

process.env.NODE_ENV = 'test';
process.env.DATA_DIR ||= path.join(os.tmpdir(), 'pdfgenius-unused-data');
