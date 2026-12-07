import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  checkCgvIlsan,
  buildDisplayUrl,
  DEFAULT_SITE_NM,
  DEFAULT_SITE_NO,
  DEFAULT_MOVIE_KEYWORD,
  DEFAULT_HALL_KEYWORDS,
} from './cgv.mjs';
import { buildAlertMessage, sendDiscordWebhook } from './discord.mjs';
import {
  DEFAULT_CUTOFF_KST,
  isPastKstCutoff,
  formatKst,
  loadState,
  saveState,
  hasPreparingAlertBeenSent,
  markPreparingAlertSent,
} from './state.mjs';

function setGithubOutput(key, value) {
  const outputPath = process.env.GITHUB_OUTPUT;
  if (!outputPath) return;
  fs.appendFileSync(outputPath, `${key}=${String(value)}\n`, 'utf8');
}

function parseBool(value, defaultValue = false) {
  if (value === undefined || value === null || value === '') return defaultValue;
  return ['1', 'true', 'yes', 'y'].includes(String(value).trim().toLowerCase());
}

async function runWithRetry(fn, retries = 1) {
  let lastError;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt < retries) {
        console.warn(`[WARN] Attempt ${attempt + 1} failed (${err.message}). Retrying in 5s...`);
        await new Promise((r) => setTimeout(r, 5000));
      }
    }
  }
  throw lastError;
}

export async function runMonitor(env = process.env, now = new Date()) {
  const targetDate = (env.TARGET_DATE || '20261225').trim();
  const siteNm = (env.SITE_NM || DEFAULT_SITE_NM).trim();
  const siteNo = (env.SITE_NO || DEFAULT_SITE_NO).trim();
  const movieKeyword = (env.MOVIE_KEYWORD || DEFAULT_MOVIE_KEYWORD).trim();
  const hallKeywords = (env.HALL_KEYWORDS || DEFAULT_HALL_KEYWORDS.join(','))
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  const eventName = (env.EVENT_NAME || env.GITHUB_EVENT_NAME || 'local').trim();
  const cutoffKst = (env.CUTOFF_KST || DEFAULT_CUTOFF_KST).trim();
  const stateFile = (env.STATE_FILE || '.state/alert-state.json').trim();
  const dryRun = parseBool(env.DRY_RUN, false);
  const webhookUrl = env.DISCORD_WEBHOOK_URL || '';

  const isManualDispatch = eventName === 'workflow_dispatch';
  const isSchedule = eventName === 'schedule';
  const checkedAtKst = formatKst(now);

  console.log(`[INFO] CGV Monitor started at ${checkedAtKst}`);
  console.log(
    `[INFO] Config: site=${siteNm}(${siteNo}), targetDate=${targetDate}, movie="${movieKeyword}", halls=[${hallKeywords.join(', ')}], event=${eventName}, dryRun=${dryRun}`
  );

  // 1. KST Cutoff guard: on scheduled runs at/after 2026-12-24 00:00 KST, auto-disable workflow immediately.
  if (isSchedule && isPastKstCutoff(now, cutoffKst)) {
    console.log(`[INFO] KST cutoff (${cutoffKst}) reached on scheduled run. Skipping scrape and requesting workflow disable.`);
    setGithubOutput('status', 'CUTOFF');
    setGithubOutput('state_changed', 'false');
    setGithubOutput('should_disable', 'true');
    setGithubOutput('disable_reason', 'cutoff_reached');
    return { status: 'CUTOFF', stateChanged: false, shouldDisable: true, disableReason: 'cutoff_reached' };
  }

  // 2. Check CGV Ilsan via Playwright (with 1 transient retry)
  const result = await runWithRetry(
    () =>
      checkCgvIlsan({
        targetDate,
        siteNm,
        siteNo,
        movieKeyword,
        hallKeywords,
        now,
      }),
    1
  );

  console.log(
    `[INFO] Check result: status=${result.status}, source=${result.source || 'n/a'}, dateIsListed=${result.dateIsListed}, clickedUiDate=${result.clickedUiDate}, domVerified=${result.domVerified}, totalOnDate=${result.totalScreeningsOnDate ?? 0}, matched=${result.screenings.length}`
  );

  if (result.status === 'BLOCKED') {
    console.warn(`[WARN] ${result.reason}`);
    setGithubOutput('status', 'BLOCKED');
    setGithubOutput('state_changed', 'false');
    setGithubOutput('should_disable', 'false');
    if (isManualDispatch || parseBool(env.FAIL_ON_BLOCKED, false)) {
      throw new Error(result.reason);
    }
    return { status: 'BLOCKED', stateChanged: false, shouldDisable: false };
  }

  const displayUrl = buildDisplayUrl(siteNm, siteNo);

  // 3. Handle OPEN
  if (result.status === 'OPEN') {
    const content = buildAlertMessage({
      status: 'OPEN',
      targetDate,
      siteName: siteNm,
      pageUrl: displayUrl,
      screenings: result.screenings,
      checkedAtKst,
      isManualTest: isManualDispatch,
    });

    await sendDiscordWebhook({
      webhookUrl,
      content,
      mentionEveryone: true,
      dryRun,
    });

    const shouldDisable = !isManualDispatch;
    console.log(
      `[INFO] OPEN alert sent (${result.screenings.length} screening(s)). shouldDisable=${shouldDisable} (event=${eventName})`
    );
    setGithubOutput('status', 'OPEN');
    setGithubOutput('state_changed', 'false');
    setGithubOutput('should_disable', shouldDisable ? 'true' : 'false');
    setGithubOutput('disable_reason', shouldDisable ? 'booking_opened' : 'manual_test');
    return {
      status: 'OPEN',
      stateChanged: false,
      shouldDisable,
      disableReason: shouldDisable ? 'booking_opened' : 'manual_test',
      screenings: result.screenings,
    };
  }

  // 4. Handle PREPARING ('예매준비중') with one-time deduplication
  if (result.status === 'PREPARING') {
    const state = loadState(stateFile);
    const alreadySent = hasPreparingAlertBeenSent(state, targetDate);

    if (alreadySent && !isManualDispatch) {
      console.log(`[INFO] PREPARING detected for ${targetDate}, but pre-alert was already sent. Skipping duplicate.`);
      setGithubOutput('status', 'PREPARING_DUPLICATE');
      setGithubOutput('state_changed', 'false');
      setGithubOutput('should_disable', 'false');
      return { status: 'PREPARING_DUPLICATE', stateChanged: false, shouldDisable: false };
    }

    const content = buildAlertMessage({
      status: 'PREPARING',
      targetDate,
      siteName: siteNm,
      pageUrl: displayUrl,
      screenings: result.screenings,
      checkedAtKst,
      isManualTest: isManualDispatch,
    });

    await sendDiscordWebhook({
      webhookUrl,
      content,
      mentionEveryone: false,
      dryRun,
    });

    let stateChanged = false;
    if (!isManualDispatch && !dryRun) {
      const nextState = markPreparingAlertSent(state, targetDate, now);
      saveState(stateFile, nextState);
      stateChanged = true;
    }

    console.log(`[INFO] PREPARING pre-alert sent (${result.screenings.length} screening(s)). stateChanged=${stateChanged}`);
    setGithubOutput('status', 'PREPARING');
    setGithubOutput('state_changed', stateChanged ? 'true' : 'false');
    setGithubOutput('should_disable', 'false');
    return { status: 'PREPARING', stateChanged, shouldDisable: false, screenings: result.screenings };
  }

  // 5. Handle NONE
  console.log(`[INFO] No matching screenings found for ${targetDate}.`);
  setGithubOutput('status', 'NONE');
  setGithubOutput('state_changed', 'false');
  setGithubOutput('should_disable', 'false');
  return { status: 'NONE', stateChanged: false, shouldDisable: false };
}

// Run when executed directly
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runMonitor().catch((err) => {
    console.error(`[ERROR] Monitor failed: ${err?.message || 'Unknown error'}`);
    process.exitCode = 1;
  });
}
