// When a stored record is fetched again. See run.mjs for how these combine.

/** Works that can still receive payments or change status any day */
export const ACTIVE = /^(WORK ONGOING|UNDER APPROVAL|ACQUISITION|WORK SUSPENDED)$/i;

const DAY = 86400e3;

/** 0 to 6 extra days, fixed per code, so items checked together don't all fall due together */
export const jitter = (code) => [...String(code)].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7) % 7;

/** True when a record was never fetched, or its last check is older than refreshDays plus its jitter */
export const isDue = (retrievedAt, code, refreshDays, now = Date.now()) => {
  const t = Date.parse(retrievedAt ?? '');
  return !Number.isFinite(t) || now - t > (refreshDays + jitter(code)) * DAY;
};

/** True only when both snapshots have every year and they all agree */
export const sameMoney = (a, b, years) => !!a && !!b && years.every((y) => a[y] !== undefined && a[y] === b[y]);
