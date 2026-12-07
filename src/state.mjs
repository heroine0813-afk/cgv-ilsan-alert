import fs from 'node:fs';
import path from 'node:path';

export const DEFAULT_CUTOFF_KST = '2026-12-24T00:00:00+09:00';

/**
 * Returns true if `now` is at or after the configured KST cutoff timestamp.
 */
export function isPastKstCutoff(now = new Date(), cutoffIso = DEFAULT_CUTOFF_KST) {
  const cutoffMs = Date.parse(cutoffIso);
  if (Number.isNaN(cutoffMs)) {
    throw new Error(`Invalid CUTOFF_KST value: ${cutoffIso}`);
  }
  return now.getTime() >= cutoffMs;
}

/**
 * Formats a Date in KST (YYYY-MM-DD HH:mm:ss KST).
 */
export function formatKst(date = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}-${map.month}-${map.day} ${map.hour}:${map.minute}:${map.second} KST`;
}

/**
 * Loads deduplication state from disk.
 */
export function loadState(stateFile) {
  try {
    if (!fs.existsSync(stateFile)) {
      return { dates: {} };
    }
    const raw = fs.readFileSync(stateFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && parsed.dates && typeof parsed.dates === 'object') {
      return parsed;
    }
    return { dates: {} };
  } catch {
    return { dates: {} };
  }
}

/**
 * Saves deduplication state to disk.
 */
export function saveState(stateFile, state) {
  const dir = path.dirname(stateFile);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2) + '\n', 'utf8');
}

export function hasPreparingAlertBeenSent(state, targetDate) {
  return Boolean(state?.dates?.[targetDate]?.preparingAlertSent);
}

export function markPreparingAlertSent(state, targetDate, now = new Date()) {
  const next = {
    ...state,
    dates: {
      ...(state?.dates || {}),
      [targetDate]: {
        ...(state?.dates?.[targetDate] || {}),
        preparingAlertSent: true,
        preparingAlertSentAt: now.toISOString(),
      },
    },
  };
  return next;
}
