import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fork } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { config } from '../../config.js';
import { ApiError } from '../../lib/errors.js';

const hereDir = path.dirname(fileURLToPath(import.meta.url));
const workerFile = fs.existsSync(path.join(hereDir, 'worker.js'))
  ? path.join(hereDir, 'worker.js')
  : path.join(hereDir, 'worker.mjs');
const IDLE_MS = 5 * 60 * 1000;

// A small pool of long-lived child processes. Jobs queue when every process is busy. A job that runs
// too long gets its process killed with SIGKILL (which also stops native work), and a crashed process
// is replaced automatically. Idle processes are released after a few minutes to free memory.
class JobPool {
  constructor({ size, timeoutMs, maxQueue = 100 }) {
    this.size = size;
    this.timeoutMs = timeoutMs;
    this.maxQueue = maxQueue;
    this.slots = [];
    this.queue = [];
    this.nextId = 1;
    this.closed = false;
  }

  run(op, payload) {
    return new Promise((resolve, reject) => {
      if (this.closed) return reject(new ApiError(503, 'SHUTTING_DOWN', 'The server is restarting. Please try again in a moment.'));
      if (this.queue.length >= this.maxQueue) {
        return reject(new ApiError(503, 'BUSY', 'The server is busy right now. Please try again in a minute.'));
      }
      this.queue.push({ op, payload, resolve, reject });
      this.pump();
    });
  }

  spawn() {
    const child = fork(workerFile, [], {
      // An explicit execArgv stops flags such as --watch or --test from leaking into the child.
      execArgv: ['--max-old-space-size=1536'],
      serialization: 'advanced',
      stdio: ['ignore', 'inherit', 'inherit', 'ipc'],
    });
    child.unref();
    child.channel?.unref?.();
    const slot = { child, job: null, dead: false, idleTimer: null };
    child.on('message', (msg) => this.onMessage(slot, msg));
    child.on('error', (err) => this.onCrash(slot, err));
    child.on('exit', (code, signal) => this.onCrash(slot, new Error('worker exited (' + (signal || code) + ')')));
    this.slots.push(slot);
    return slot;
  }

  pump() {
    while (this.queue.length) {
      let slot = this.slots.find((s) => !s.job && !s.dead);
      if (!slot && this.slots.length < this.size) slot = this.spawn();
      if (!slot) return;
      this.start(slot, this.queue.shift());
    }
  }

  start(slot, job) {
    clearTimeout(slot.idleTimer);
    job.id = this.nextId++;
    slot.job = job;
    job.timer = setTimeout(() => this.onTimeout(slot, job), this.timeoutMs);
    try {
      slot.child.send({ id: job.id, op: job.op, payload: job.payload });
    } catch (e) {
      this.onCrash(slot, e);
    }
  }

  onMessage(slot, msg) {
    const job = slot.job;
    if (!job || job.id !== msg.id) return;
    clearTimeout(job.timer);
    slot.job = null;
    if (msg.ok) {
      job.resolve(msg.result);
    } else {
      if (msg.error.detail) console.error('[pdf-worker] ' + job.op + ' failed:', msg.error.detail);
      job.reject(new ApiError(msg.error.status, msg.error.code, msg.error.message));
    }
    slot.idleTimer = setTimeout(() => {
      if (!slot.job) this.retire(slot);
    }, IDLE_MS);
    slot.idleTimer.unref?.();
    this.pump();
  }

  onTimeout(slot, job) {
    if (slot.job !== job) return;
    slot.job = null;
    job.reject(new ApiError(504, 'TIMEOUT', 'Processing took too long and was stopped. Try a smaller or simpler file.'));
    this.retire(slot);
  }

  onCrash(slot, err) {
    if (slot.dead) return;
    const job = slot.job;
    slot.job = null;
    this.retire(slot);
    if (job) {
      clearTimeout(job.timer);
      console.error('[pdf-worker] crashed during ' + job.op + ':', err?.message);
      job.reject(new ApiError(500, 'PDF_FAILED', 'Something went wrong while processing this file.'));
    }
  }

  retire(slot) {
    slot.dead = true;
    clearTimeout(slot.idleTimer);
    this.slots = this.slots.filter((s) => s !== slot);
    try {
      slot.child.kill('SIGKILL');
    } catch {
      /* already gone */
    }
    if (!this.closed) this.pump();
  }

  // Process ids of live workers (used by tests to prove that a stopped job really is dead).
  pids() {
    return this.slots.map((s) => s.child.pid);
  }

  async close() {
    this.closed = true;
    for (const job of this.queue.splice(0)) job.reject(new ApiError(503, 'SHUTTING_DOWN', 'The server is restarting.'));
    for (const slot of [...this.slots]) {
      if (slot.job) {
        clearTimeout(slot.job.timer);
        slot.job.reject(new ApiError(503, 'SHUTTING_DOWN', 'The server is restarting.'));
        slot.job = null;
      }
      slot.dead = true;
      clearTimeout(slot.idleTimer);
      try {
        slot.child.kill('SIGKILL');
      } catch {
        /* already gone */
      }
    }
    this.slots = [];
  }
}

const defaultSize = Math.min(3, Math.max(1, os.availableParallelism() - 1));

export const pdfPool = new JobPool({
  size: config.pdfWorkers || defaultSize,
  timeoutMs: config.jobTimeoutMs,
});

export const runJob = (op, payload) => pdfPool.run(op, payload);
