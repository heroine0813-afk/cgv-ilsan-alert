export const DISCORD_MAX_LENGTH = 2000;
const SAFE_CHUNK_LIMIT = 1950;

/**
 * Splits a message into chunks strictly <= maxLen characters,
 * preferring newline boundaries for readability.
 */
export function splitDiscordMessage(message, maxLen = SAFE_CHUNK_LIMIT) {
  const limit = Math.min(maxLen, DISCORD_MAX_LENGTH);
  if (!message) return [];
  if (message.length <= limit) return [message];

  const lines = message.split('\n');
  const chunks = [];
  let current = '';

  const pushCurrent = () => {
    if (current.length > 0) {
      chunks.push(current);
      current = '';
    }
  };

  for (const line of lines) {
    if (line.length > limit) {
      pushCurrent();
      for (let i = 0; i < line.length; i += limit) {
        chunks.push(line.slice(i, i + limit));
      }
      continue;
    }

    const candidate = current.length === 0 ? line : `${current}\n${line}`;
    if (candidate.length <= limit) {
      current = candidate;
    } else {
      pushCurrent();
      current = line;
    }
  }

  pushCurrent();
  return chunks;
}

/**
 * Formats YYYYMMDD into YYYY-MM-DD.
 */
export function formatYmd(ymd) {
  if (/^\d{8}$/.test(ymd)) {
    return `${ymd.slice(0, 4)}-${ymd.slice(4, 6)}-${ymd.slice(6, 8)}`;
  }
  return ymd;
}

/**
 * Formats CGV HHmm (including post-midnight like 2530) into HH:mm.
 */
export function formatTime(hhmm) {
  if (!hhmm || hhmm.length < 4) return hhmm || '';
  return `${hhmm.slice(0, 2)}:${hhmm.slice(2, 4)}`;
}

/**
 * Builds the Discord notification message body.
 */
export function buildAlertMessage({
  status,
  targetDate,
  siteName,
  pageUrl,
  screenings,
  checkedAtKst,
  isManualTest = false,
}) {
  const dateLabel = formatYmd(targetDate);
  const testBadge = isManualTest ? ' [수동 테스트]' : '';
  const lines = [];

  if (status === 'OPEN') {
    lines.push(`@everyone`);
    lines.push(`🚨 **CGV ${siteName} 예매 오픈 감지!**${testBadge}`);
  } else {
    lines.push(`⏳ **CGV ${siteName} 예매준비중 사전 감지**${testBadge}`);
  }

  lines.push(`- 날짜: **${dateLabel}** (\`${targetDate}\`)`);
  lines.push(`- 감지 회차: **${screenings.length}건**`);
  lines.push(`- 확인 시각: ${checkedAtKst}`);
  lines.push('');

  if (screenings.length > 0) {
    lines.push('**상영 회차 목록**');
    for (const s of screenings) {
      const timeRange =
        s.startTime && s.endTime
          ? `${formatTime(s.startTime)}~${formatTime(s.endTime)}`
          : s.timeText || '시간 정보 확인 필요';
      const seatText =
        s.status === 'PREPARING'
          ? '예매준비중'
          : s.status === 'OPEN_SOLD_OUT'
            ? `매진 (0/${s.totalSeats}석)`
            : s.freeSeats !== null && s.totalSeats !== null
              ? `잔여 ${s.freeSeats}/${s.totalSeats}석`
              : '예매 가능';
      const formatTag = s.format ? ` | ${s.format}` : '';
      lines.push(`• **${s.movieTitle}** | ${s.hallName}${formatTag} | ${timeRange} | ${seatText}`);
    }
    lines.push('');
  }

  lines.push(`🔗 예매 페이지: ${pageUrl}`);
  if (status === 'PREPARING') {
    lines.push('_(예매준비중 사전 알림은 최초 1회만 발송되며, 실제 오픈 시 전체 멘션과 함께 즉시 알림됩니다.)_');
  }

  return lines.join('\n');
}

/**
 * Sends a message to a Discord webhook safely.
 * Security rule: NEVER logs or embeds the webhook URL in logs or error messages.
 */
export async function sendDiscordWebhook({
  webhookUrl,
  content,
  mentionEveryone = false,
  dryRun = false,
}) {
  const chunks = splitDiscordMessage(content, SAFE_CHUNK_LIMIT);
  if (chunks.length === 0) {
    return { sentChunks: 0, dryRun };
  }

  if (dryRun) {
    console.log(`[DRY_RUN] Discord message (${chunks.length} chunk(s), mentionEveryone=${mentionEveryone}):`);
    for (let i = 0; i < chunks.length; i++) {
      console.log(`--- chunk ${i + 1}/${chunks.length} (${chunks[i].length} chars) ---`);
      console.log(chunks[i]);
    }
    return { sentChunks: chunks.length, dryRun: true };
  }

  if (!webhookUrl || typeof webhookUrl !== 'string' || !webhookUrl.startsWith('https://')) {
    throw new Error('DISCORD_WEBHOOK_URL is missing or invalid.');
  }

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    const payload = {
      content: chunk,
      allowed_mentions: mentionEveryone && i === 0 ? { parse: ['everyone'] } : { parse: [] },
    };

    let response;
    try {
      response = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
    } catch {
      throw new Error(`Discord webhook network error while sending chunk ${i + 1}/${chunks.length}.`);
    }

    if (response.status === 429) {
      const retryAfterSec = Number(response.headers.get('retry-after') || '2');
      const waitMs = Math.min(Math.max(retryAfterSec * 1000, 1000), 10000);
      await new Promise((r) => setTimeout(r, waitMs));
      const retryRes = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!retryRes.ok) {
        throw new Error(`Discord webhook rejected chunk ${i + 1}/${chunks.length} after retry (HTTP ${retryRes.status}).`);
      }
    } else if (!response.ok) {
      throw new Error(`Discord webhook rejected chunk ${i + 1}/${chunks.length} (HTTP ${response.status}).`);
    }

    if (i < chunks.length - 1) {
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  return { sentChunks: chunks.length, dryRun: false };
}
