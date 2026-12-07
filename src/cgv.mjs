import { chromium } from 'playwright';

export const DEFAULT_SITE_NM = '일산';
export const DEFAULT_SITE_NO = '0054';
export const DEFAULT_CO_CD = 'A420';
export const DEFAULT_MOVIE_KEYWORD = '둠스데이';
export const DEFAULT_HALL_KEYWORDS = ['SCREENX', '5관'];

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export function buildCinemaUrl(siteNm = DEFAULT_SITE_NM, siteNo = DEFAULT_SITE_NO) {
  return `https://cgv.co.kr/cnm/movieBook/cinema?siteNm=${encodeURIComponent(siteNm)}&siteNo=${encodeURIComponent(siteNo)}`;
}

export function buildDisplayUrl(siteNm = DEFAULT_SITE_NM, siteNo = DEFAULT_SITE_NO) {
  return `https://cgv.co.kr/cnm/movieBook/cinema?siteNm=${siteNm}&siteNo=${siteNo}`;
}

export function parseKstScreeningTimestamp(scnYmd, hhmm) {
  if (!/^\d{8}$/.test(String(scnYmd || '')) || !/^\d{4}$/.test(String(hhmm || ''))) {
    return null;
  }
  const y = scnYmd.slice(0, 4);
  const m = scnYmd.slice(4, 6);
  const d = scnYmd.slice(6, 8);
  const hours = Number(hhmm.slice(0, 2));
  const mins = Number(hhmm.slice(2, 4));
  const midnightKstMs = Date.parse(`${y}-${m}-${d}T00:00:00+09:00`);
  if (Number.isNaN(midnightKstMs)) return null;
  return midnightKstMs + (hours * 60 + mins) * 60 * 1000;
}

export function getKstTodayYmd(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Seoul',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const map = Object.fromEntries(parts.map((p) => [p.type, p.value]));
  return `${map.year}${map.month}${map.day}`;
}

export function diffDaysYmd(fromYmd, toYmd) {
  const a = Date.parse(`${fromYmd.slice(0, 4)}-${fromYmd.slice(4, 6)}-${fromYmd.slice(6, 8)}T00:00:00Z`);
  const b = Date.parse(`${toYmd.slice(0, 4)}-${toYmd.slice(4, 6)}-${toYmd.slice(6, 8)}T00:00:00Z`);
  if (Number.isNaN(a) || Number.isNaN(b)) return null;
  return Math.round((b - a) / 86400000);
}

/**
 * Checks whether a raw CGV searchMovScnInfo record matches the movie and hall keywords.
 */
export function matchesTargetScreening(item, movieKeyword = DEFAULT_MOVIE_KEYWORD, hallKeywords = DEFAULT_HALL_KEYWORDS) {
  if (!item || typeof item !== 'object') return false;

  const movieFields = [item.expoProdNm, item.prodNm, item.movNm, item.engProdNm, item.movEnm]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const hallFields = [item.expoScnsNm, item.scnsNm, item.tcscnsGradNm, item.movkndDsplNm]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();

  const movieMatched = movieFields.includes(String(movieKeyword).trim().toLowerCase());
  if (!movieMatched) return false;

  const hallMatched = hallKeywords.some((kw) => {
    const normalized = String(kw).trim().toLowerCase();
    return normalized.length > 0 && hallFields.includes(normalized);
  });

  return hallMatched;
}

/**
 * Classifies a matched CGV API screening item using CGV's frontend rules:
 * - cntlYn === 'Y' -> PREPARING ('예매 준비중')
 * - cntlYn === 'N' && past start time -> ENDED ('예매종료')
 * - cntlYn === 'N' && frSeatCnt === 0 -> OPEN_SOLD_OUT ('매진', booking is open)
 * - cntlYn === 'N' && frSeatCnt > 0 -> OPEN ('예매 가능')
 */
export function classifyApiScreening(item, now = new Date()) {
  const cntlYn = String(item.cntlYn || '').toUpperCase();
  const freeSeats = item.frSeatCnt !== undefined && item.frSeatCnt !== null ? Number(item.frSeatCnt) : null;
  const totalSeats = item.stcnt !== undefined && item.stcnt !== null ? Number(item.stcnt) : null;
  const startMs = parseKstScreeningTimestamp(item.scnYmd, item.scnsrtTm);
  const isPastStart = startMs !== null && startMs < now.getTime();

  let status;
  if (cntlYn === 'Y') {
    status = 'PREPARING';
  } else if (isPastStart) {
    status = 'ENDED';
  } else if (freeSeats === 0) {
    status = 'OPEN_SOLD_OUT';
  } else {
    status = 'OPEN';
  }

  return {
    source: 'api',
    status,
    movieTitle: item.movNm || item.expoProdNm || item.prodNm || '',
    productTitle: item.expoProdNm || item.prodNm || item.movNm || '',
    hallName: item.expoScnsNm || item.scnsNm || '',
    format: item.movkndDsplNm || item.tcscnsGradNm || '',
    startTime: item.scnsrtTm || '',
    endTime: item.scnendTm || '',
    freeSeats: Number.isFinite(freeSeats) ? freeSeats : null,
    totalSeats: Number.isFinite(totalSeats) ? totalSeats : null,
    cntlYn,
    scnYmd: item.scnYmd || '',
    scnSseq: item.scnSseq || '',
  };
}

/**
 * Summarizes classified screenings into overall status: OPEN | PREPARING | NONE.
 */
export function summarizeScreenings(classifiedScreenings) {
  const active = classifiedScreenings.filter((s) => s.status !== 'ENDED');
  const openOnes = active.filter((s) => s.status === 'OPEN' || s.status === 'OPEN_SOLD_OUT');
  const preparingOnes = active.filter((s) => s.status === 'PREPARING');

  if (openOnes.length > 0) {
    return {
      status: 'OPEN',
      screenings: [...openOnes, ...preparingOnes],
      openCount: openOnes.length,
      preparingCount: preparingOnes.length,
    };
  }

  if (preparingOnes.length > 0) {
    return {
      status: 'PREPARING',
      screenings: preparingOnes,
      openCount: 0,
      preparingCount: preparingOnes.length,
    };
  }

  return {
    status: 'NONE',
    screenings: [],
    openCount: 0,
    preparingCount: 0,
  };
}

/**
 * Secondary DOM fallback parser when API data is unavailable or empty while date is selected in UI.
 */
export function parseDomFallback(bodyText, movieKeyword = DEFAULT_MOVIE_KEYWORD, hallKeywords = DEFAULT_HALL_KEYWORDS) {
  if (!bodyText || typeof bodyText !== 'string') {
    return { status: 'NONE', screenings: [], matchedSnippet: '' };
  }

  const normalizedBody = bodyText.replace(/\r/g, '');
  const lowerBody = normalizedBody.toLowerCase();
  const movieKwLower = movieKeyword.toLowerCase();

  const movieIdx = lowerBody.indexOf(movieKwLower);
  if (movieIdx === -1) {
    return { status: 'NONE', screenings: [], matchedSnippet: '' };
  }

  // Extract a bounded section around the matched movie
  const sectionStart = Math.max(0, movieIdx - 50);
  const section = normalizedBody.slice(sectionStart, sectionStart + 2000);
  const sectionLower = section.toLowerCase();

  const matchedHall = hallKeywords.find((kw) => sectionLower.includes(kw.toLowerCase()));
  if (!matchedHall) {
    return { status: 'NONE', screenings: [], matchedSnippet: '' };
  }

  const hasPreparing = /예매\s*준비중/.test(section);
  const hasBookableSeats = /\d+\s*\/\s*\d+\s*석/.test(section) || /매진/.test(section);

  if (hasBookableSeats) {
    return {
      status: 'OPEN',
      screenings: [
        {
          source: 'dom',
          status: 'OPEN',
          movieTitle: movieKeyword,
          hallName: matchedHall,
          format: '',
          startTime: '',
          endTime: '',
          timeText: 'DOM에서 예매 오픈 감지 (상세 시간 페이지 확인)',
          freeSeats: null,
          totalSeats: null,
        },
      ],
      matchedSnippet: section.slice(0, 400),
    };
  }

  if (hasPreparing) {
    return {
      status: 'PREPARING',
      screenings: [
        {
          source: 'dom',
          status: 'PREPARING',
          movieTitle: movieKeyword,
          hallName: matchedHall,
          format: '',
          startTime: '',
          endTime: '',
          timeText: 'DOM에서 예매준비중 감지',
          freeSeats: null,
          totalSeats: null,
        },
      ],
      matchedSnippet: section.slice(0, 400),
    };
  }

  return { status: 'NONE', screenings: [], matchedSnippet: '' };
}

/**
 * Opens CGV Ilsan cinema booking page with Playwright and checks targetDate screenings.
 */
export async function checkCgvIlsan({
  targetDate,
  siteNm = DEFAULT_SITE_NM,
  siteNo = DEFAULT_SITE_NO,
  coCd = DEFAULT_CO_CD,
  movieKeyword = DEFAULT_MOVIE_KEYWORD,
  hallKeywords = DEFAULT_HALL_KEYWORDS,
  timeoutMs = 45000,
  now = new Date(),
}) {
  const pageUrl = buildCinemaUrl(siteNm, siteNo);
  let browser;

  try {
    browser = await chromium.launch({
      headless: true,
      args: ['--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage'],
    });

    const context = await browser.newContext({
      viewport: { width: 1440, height: 1000 },
      locale: 'ko-KR',
      timezoneId: 'Asia/Seoul',
      userAgent: USER_AGENT,
    });

    const page = await context.newPage();

    let availableDates = [];
    let availableDatesStatus = null;
    let capturedTargetApiData = null;
    let challengeDetected = false;
    const apiStatuses = [];

    page.on('response', async (res) => {
      const url = res.url();
      const cfMitigated = (res.headers()['cf-mitigated'] || '').toLowerCase();
      if (cfMitigated === 'challenge') {
        challengeDetected = true;
      }

      if (url.includes('cgv.co.kr/api/')) {
        apiStatuses.push(`${res.status()} ${url.split('?')[0].replace('https://cgv.co.kr', '')}`);
      }

      if (url.includes('/api/v1/booking/searchSiteScnscYmdListBySite')) {
        availableDatesStatus = res.status();
        if (res.ok()) {
          try {
            const json = await res.json();
            if (Array.isArray(json?.data)) {
              availableDates = json.data.map((d) => String(d.scnYmd)).filter(Boolean);
            }
          } catch {}
        }
      }

      if (url.includes('/api/v1/booking/searchMovScnInfo') && url.includes(`scnYmd=${targetDate}`) && res.ok()) {
        try {
          const json = await res.json();
          if (Array.isArray(json?.data)) {
            capturedTargetApiData = json.data;
          }
        } catch {}
      }
    });

    let gotoStatus = null;
    let gotoError = null;
    try {
      const resp = await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: timeoutMs });
      gotoStatus = resp ? resp.status() : null;
      await page.waitForLoadState('networkidle', { timeout: 15000 }).catch(() => {});
    } catch (e) {
      gotoError = e.message;
    }
    await page.waitForTimeout(2500);

    const pageTitle = await page.title().catch(() => '');
    const finalUrl = page.url();
    const bodyPreview = await page
      .evaluate(() => (document.body?.innerText || '').trim().replace(/\s+/g, ' ').slice(0, 220))
      .catch(() => '');
    console.log(
      `[DIAG] gotoStatus=${gotoStatus}, gotoError=${gotoError || 'none'}, finalUrl=${finalUrl}, title="${pageTitle}", datesStatus=${availableDatesStatus}, datesCount=${availableDates.length}, apiCalls=${apiStatuses.length}`
    );
    if (availableDates.length === 0) {
      console.log(`[DIAG] bodyPreview="${bodyPreview}"`);
      if (apiStatuses.length > 0) {
        console.log(`[DIAG] apiStatuses=${apiStatuses.slice(0, 10).join(', ')}`);
      }
    }

    const isWafBlocked =
      challengeDetected ||
      gotoStatus === 403 ||
      /비정상적으로\s*CGV에\s*접속|이용이\s*제한되었어요/.test(bodyPreview);

    if (isWafBlocked) {
      return {
        status: 'BLOCKED',
        reason: `CGV access restricted by Cloudflare/WAF (HTTP ${gotoStatus ?? 'unknown'}). GitHub-hosted overseas datacenter IPs are blocked by CGV; use a Korean IP (e.g. self-hosted runner or local scheduler).`,
        targetDate,
        availableDates,
        screenings: [],
        domVerified: false,
      };
    }

    // Attempt to click the target date button in the real UI date strip
    const todayYmd = getKstTodayYmd(now);
    const dayOffset = diffDaysYmd(todayYmd, targetDate);
    const targetDayStr = targetDate.slice(6, 8);
    const dateIsListed = availableDates.includes(targetDate);

    let clickedUiDate = false;
    let domTextAfterClick = '';

    if (dayOffset !== null && dayOffset >= 0) {
      const apiPromise = page
        .waitForResponse(
          (res) => res.url().includes('/api/v1/booking/searchMovScnInfo') && res.url().includes(`scnYmd=${targetDate}`),
          { timeout: 10000 }
        )
        .catch(() => null);

      const clickResult = await page.evaluate(
        ({ offset, dayStr, listed }) => {
          const buttons = Array.from(document.querySelectorAll('button')).filter((b) =>
            (b.className || '').toString().includes('dayScroll_scrollItem')
          );
          if (buttons.length === 0) return { clicked: false, reason: 'no_date_buttons' };

          // Prefer exact offset index match first (prevents month-rollover ambiguity)
          let candidate = buttons[offset] || null;
          const getDayNum = (btn) => {
            const numEl = btn.querySelector('[class*="dayScroll_number"]');
            return (numEl ? numEl.textContent : btn.innerText || '').replace(/\D/g, '').padStart(2, '0');
          };

          if (candidate && getDayNum(candidate) !== dayStr) {
            candidate = null;
          }

          // Fallback: if date is listed in availableDates, find first enabled button matching dayStr
          if (!candidate && listed) {
            candidate = buttons.find((b) => !b.disabled && getDayNum(b) === dayStr) || null;
          }

          if (!candidate) return { clicked: false, reason: 'date_not_in_strip' };
          if (candidate.disabled) return { clicked: false, reason: 'date_button_disabled' };

          candidate.scrollIntoView({ block: 'nearest', inline: 'center' });
          candidate.click();
          return { clicked: true, text: (candidate.innerText || '').trim().replace(/\s+/g, ' ') };
        },
        { offset: dayOffset, dayStr: targetDayStr, listed: dateIsListed }
      );

      if (clickResult.clicked) {
        clickedUiDate = true;
        const apiRes = await apiPromise;
        if (apiRes && apiRes.ok()) {
          try {
            const json = await apiRes.json();
            if (Array.isArray(json?.data)) {
              capturedTargetApiData = json.data;
            }
          } catch {}
        }
        await page.waitForTimeout(1500);
        domTextAfterClick = await page.evaluate(() => document.body.innerText || '');
      }
    }

    // Direct in-page API query inside the Playwright browser session as primary/fallback verification
    if (!Array.isArray(capturedTargetApiData)) {
      const directFetch = await page.evaluate(
        async ({ co, site, ymd }) => {
          const endpoint = `/api/v1/booking/searchMovScnInfo?coCd=${encodeURIComponent(co)}&siteNo=${encodeURIComponent(site)}&scnYmd=${encodeURIComponent(ymd)}&rtctlScopCd=08`;
          const res = await fetch(endpoint, { credentials: 'include' });
          const cf = (res.headers.get('cf-mitigated') || '').toLowerCase();
          if (cf === 'challenge') {
            return { ok: false, challenge: true, status: res.status };
          }
          const text = await res.text().catch(() => '');
          let json = null;
          try {
            json = JSON.parse(text);
          } catch {}
          return {
            ok: res.ok,
            challenge: false,
            status: res.status,
            statusCode: json?.statusCode ?? null,
            statusMessage: json?.statusMessage ?? null,
            data: Array.isArray(json?.data) ? json.data : null,
            textPreview: text.slice(0, 160),
          };
        },
        { co: coCd, site: siteNo, ymd: targetDate }
      );

      console.log(
        `[DIAG] directFetch: http=${directFetch.status}, ok=${directFetch.ok}, statusCode=${directFetch.statusCode}, dataLen=${Array.isArray(directFetch.data) ? directFetch.data.length : 'null'}, preview="${(directFetch.textPreview || '').replace(/\s+/g, ' ')}"`
      );

      if (directFetch.challenge || directFetch.status === 403) {
        return {
          status: 'BLOCKED',
          reason: `CGV schedule API restricted (HTTP ${directFetch.status}).`,
          targetDate,
          availableDates,
          screenings: [],
          domVerified: clickedUiDate,
        };
      }

      if (Array.isArray(directFetch.data)) {
        capturedTargetApiData = directFetch.data;
      }
    }

    const totalScreeningsOnDate = Array.isArray(capturedTargetApiData) ? capturedTargetApiData.length : 0;
    const matchedRaw = Array.isArray(capturedTargetApiData)
      ? capturedTargetApiData.filter((item) => matchesTargetScreening(item, movieKeyword, hallKeywords))
      : [];

    const classified = matchedRaw.map((item) => classifyApiScreening(item, now));
    const summary = summarizeScreenings(classified);

    // Secondary DOM verification when UI date was clicked
    let domCheck = { status: 'NONE', screenings: [] };
    if (clickedUiDate && domTextAfterClick) {
      domCheck = parseDomFallback(domTextAfterClick, movieKeyword, hallKeywords);
      if (summary.status === 'NONE' && domCheck.status !== 'NONE') {
        return {
          status: domCheck.status,
          source: 'dom_fallback',
          targetDate,
          availableDates,
          dateIsListed,
          clickedUiDate,
          totalScreeningsOnDate,
          screenings: domCheck.screenings,
          domVerified: true,
        };
      }
    }

    return {
      status: summary.status,
      source: 'api',
      targetDate,
      availableDates,
      dateIsListed,
      clickedUiDate,
      totalScreeningsOnDate,
      screenings: summary.screenings,
      openCount: summary.openCount,
      preparingCount: summary.preparingCount,
      domVerified: clickedUiDate && domCheck.status === summary.status,
    };
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }
}
