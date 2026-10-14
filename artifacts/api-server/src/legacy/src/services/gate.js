import { ApiError } from '../lib/errors.js';

// Limits how many heavy jobs one user can have running at once, so a single account cannot occupy
// every worker. Call the returned function when the job ends (in a finally block).
const active = new Map();

export function acquireJobSlot(userId, limit) {
  const n = active.get(userId) || 0;
  if (n >= limit) {
    throw new ApiError(
      429,
      'TOO_MANY_JOBS',
      limit === 1
        ? 'You already have a file being processed. Please wait for it to finish before starting another.'
        : 'You already have ' + limit + ' files being processed. Please wait for one to finish.',
    );
  }
  active.set(userId, n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const left = (active.get(userId) || 1) - 1;
    if (left <= 0) active.delete(userId);
    else active.set(userId, left);
  };
}
