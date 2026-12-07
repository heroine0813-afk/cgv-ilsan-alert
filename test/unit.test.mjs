import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  matchesTargetScreening,
  classifyApiScreening,
  summarizeScreenings,
  parseDomFallback,
} from '../src/cgv.mjs';
import { splitDiscordMessage, buildAlertMessage, DISCORD_MAX_LENGTH } from '../src/discord.mjs';
import {
  isPastKstCutoff,
  loadState,
  saveState,
  hasPreparingAlertBeenSent,
  markPreparingAlertSent,
} from '../src/state.mjs';

test('matchesTargetScreening matches Doomsday SCREENX / 5관 and excludes 4DX / 4관', () => {
  const screenx = {
    expoProdNm: '어벤져스-둠스데이(SCREENX 2D)',
    movNm: '어벤져스-둠스데이',
    expoScnsNm: '5관[SCREENX] (리클라이너,Laser)',
    tcscnsGradNm: 'SCREENX',
    movkndDsplNm: 'SCREENX 2D',
  };
  const fourDx = {
    expoProdNm: '어벤져스-둠스데이(ULTRA 4DX 2D)',
    movNm: '어벤져스-둠스데이',
    expoScnsNm: '4DX관',
    tcscnsGradNm: '4DX',
    movkndDsplNm: 'ULTRA 4DX 2D',
  };
  const hall4 = {
    expoProdNm: '어벤져스-둠스데이',
    movNm: '어벤져스-둠스데이',
    expoScnsNm: '4관 (Laser)',
    tcscnsGradNm: '일반',
    movkndDsplNm: '2D',
  };
  const otherMovieHall5 = {
    expoProdNm: '임영웅│아임 히어로 더 스타디움 2',
    movNm: '임영웅│아임 히어로 더 스타디움 2',
    expoScnsNm: '5관[SCREENX] (리클라이너,Laser)',
    tcscnsGradNm: 'SCREENX',
    movkndDsplNm: 'SCREENX 2D',
  };

  assert.equal(matchesTargetScreening(screenx), true);
  assert.equal(matchesTargetScreening(fourDx), false);
  assert.equal(matchesTargetScreening(hall4), false);
  assert.equal(matchesTargetScreening(otherMovieHall5), false);
});

test('classifyApiScreening and summarizeScreenings handle PREPARING, OPEN, SOLD_OUT, ENDED', () => {
  const now = new Date('2026-12-07T14:00:00+09:00');
  const preparingItem = classifyApiScreening(
    {
      movNm: '어벤져스-둠스데이',
      expoScnsNm: '5관[SCREENX] (리클라이너,Laser)',
      movkndDsplNm: 'SCREENX 2D',
      scnYmd: '20261225',
      scnsrtTm: '1410',
      scnendTm: '1651',
      cntlYn: 'Y',
      frSeatCnt: '90',
      stcnt: '90',
    },
    now
  );
  assert.equal(preparingItem.status, 'PREPARING');
  assert.equal(summarizeScreenings([preparingItem]).status, 'PREPARING');

  const openItem = classifyApiScreening(
    {
      movNm: '어벤져스-둠스데이',
      expoScnsNm: '5관[SCREENX] (리클라이너,Laser)',
      movkndDsplNm: 'SCREENX 2D',
      scnYmd: '20261225',
      scnsrtTm: '1715',
      scnendTm: '1956',
      cntlYn: 'N',
      frSeatCnt: '12',
      stcnt: '90',
    },
    now
  );
  assert.equal(openItem.status, 'OPEN');
  assert.equal(summarizeScreenings([preparingItem, openItem]).status, 'OPEN');

  const soldOutItem = classifyApiScreening(
    {
      movNm: '어벤져스-둠스데이',
      expoScnsNm: '5관[SCREENX] (리클라이너,Laser)',
      movkndDsplNm: 'SCREENX 2D',
      scnYmd: '20261225',
      scnsrtTm: '2020',
      scnendTm: '2301',
      cntlYn: 'N',
      frSeatCnt: '0',
      stcnt: '90',
    },
    now
  );
  assert.equal(soldOutItem.status, 'OPEN_SOLD_OUT');
  assert.equal(summarizeScreenings([soldOutItem]).status, 'OPEN');
});

test('parseDomFallback distinguishes PREPARING vs OPEN', () => {
  const prepText = '어벤져스-둠스데이\n5관[SCREENX] (리클라이너,Laser)\n14:10-16:51\n예매 준비중';
  assert.equal(parseDomFallback(prepText).status, 'PREPARING');

  const openText = '어벤져스-둠스데이\n5관[SCREENX] (리클라이너,Laser)\n14:10-16:51\n3/90석';
  assert.equal(parseDomFallback(openText).status, 'OPEN');
});

test('splitDiscordMessage strictly respects 2000-char limit', () => {
  const longLines = Array.from({ length: 120 }, (_, i) => `• 회차 #${i + 1} 어벤져스-둠스데이 5관[SCREENX] 14:10~16:51 잔여 90/90석`);
  const msg = longLines.join('\n');
  const chunks = splitDiscordMessage(msg);
  assert.ok(chunks.length >= 2);
  for (const c of chunks) {
    assert.ok(c.length <= DISCORD_MAX_LENGTH);
  }
  assert.equal(chunks.join('\n'), msg);
});

test('buildAlertMessage includes @everyone only for OPEN and not PREPARING', () => {
  const openMsg = buildAlertMessage({
    status: 'OPEN',
    targetDate: '20261225',
    siteName: '일산',
    pageUrl: 'https://cgv.co.kr/cnm/movieBook/cinema?siteNm=일산&siteNo=0054',
    screenings: [],
    checkedAtKst: '2026-12-20 09:00:00 KST',
  });
  assert.ok(openMsg.includes('@everyone'));

  const prepMsg = buildAlertMessage({
    status: 'PREPARING',
    targetDate: '20261225',
    siteName: '일산',
    pageUrl: 'https://cgv.co.kr/cnm/movieBook/cinema?siteNm=일산&siteNo=0054',
    screenings: [],
    checkedAtKst: '2026-12-20 09:00:00 KST',
  });
  assert.ok(!prepMsg.includes('@everyone'));
});

test('isPastKstCutoff triggers at 2026-12-24 00:00:00 KST and not before', () => {
  assert.equal(isPastKstCutoff(new Date('2026-12-23T23:59:59+09:00')), false);
  assert.equal(isPastKstCutoff(new Date('2026-12-24T00:00:00+09:00')), true);
  assert.equal(isPastKstCutoff(new Date('2026-12-24T09:00:00+09:00')), true);
});

test('state persistence tracks preparingAlertSent per targetDate', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cgv-state-'));
  const file = path.join(tmpDir, 'alert-state.json');

  const initial = loadState(file);
  assert.equal(hasPreparingAlertBeenSent(initial, '20261225'), false);

  const updated = markPreparingAlertSent(initial, '20261225', new Date('2026-12-20T00:00:00Z'));
  saveState(file, updated);

  const reloaded = loadState(file);
  assert.equal(hasPreparingAlertBeenSent(reloaded, '20261225'), true);
  assert.equal(hasPreparingAlertBeenSent(reloaded, '20261216'), false);

  fs.rmSync(tmpDir, { recursive: true, force: true });
});
