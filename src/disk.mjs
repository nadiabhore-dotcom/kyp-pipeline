// Free-space guard. The pipeline shares its server with other apps, so it
// stops before its files could leave less than the floor free.
import { statfsSync } from 'node:fs';

export const freeBytes = (path) => {
  const s = statfsSync(path);
  return Number(s.bavail) * Number(s.bsize);
};

/** Throws when free space is below the floor; returns free bytes otherwise. */
export function assertFreeSpace(free, minFreeGb) {
  if (!Number.isFinite(free) || !Number.isFinite(minFreeGb)) throw new Error('stopped: free space could not be measured');
  if (free < minFreeGb * 1e9) throw new Error(`stopped: ${(free / 1e9).toFixed(1)} GB free, below the ${minFreeGb} GB floor kept for other apps`);
  return free;
}
