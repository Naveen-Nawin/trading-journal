/**
 * LOG TRADE END-TO-END FUNCTIONALITY VERIFICATION SUITE
 * Verifies calculations, R:R, pips, sorting, calendar mapping, DB roundtrips & partial close updates.
 */

import Database from 'better-sqlite3';
import { pathToFileURL } from 'url';
import path from 'path';

const pipsUrl = pathToFileURL(path.resolve('./src/utils/pipsAndRR.js')).href;
const fmtUrl = pathToFileURL(path.resolve('./src/utils/formatters.js')).href;
const calcUrl = pathToFileURL(path.resolve('./src/utils/calculations.js')).href;
const sessionUrl = pathToFileURL(path.resolve('./src/utils/sessionConfig.js')).href;

const {
  getPairPipDetails,
  calculatePipsBetween,
  calculatePlannedRR,
  calculateRealizedTradeStats,
  getEffectiveTradePips,
  getEffectiveTradeRR,
} = await import(pipsUrl);

const {
  formatCurrency,
  formatCurrencyRaw,
  formatPips,
  formatR,
  formatTimeDisplay,
  parseLocalDate,
  getTradeTimestamp,
  compareTradesDescending,
} = await import(fmtUrl);

const { calculateStats, calculateCalendarMonth } = await import(calcUrl);
const { getCurrentLiveSessionId, getSessionConfig } = await import(sessionUrl);

let passed = 0;
let failed = 0;

function assert(cond, label, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ✓ PASS: ${label}`);
  } else {
    failed++;
    console.error(`  ✗ FAIL: ${label}${detail ? ` (${detail})` : ''}`);
  }
}

console.log('\n======================================================');
console.log('       LOG TRADE PROCESS: FULL FUNCTIONAL SUITE       ');
console.log('======================================================\n');

// 1. Pair Pip Details & Realized Stats across instruments
console.log('1. Pair-Aware Pips, Realized R:R & Estimated P&L');
{
  // Gold SELL matching user screenshot (3673.8 -> 3665.8)
  const goldSell = calculateRealizedTradeStats('XAUUSD', 'sell', 3673.8, 3665.8, 3678.0, 0.05);
  assert(goldSell.pips === 80, 'XAUUSD SELL 3673.8 -> 3665.8 = +80.0 pips', `got ${goldSell.pips}`);
  assert(goldSell.estimatedPnl === 40, 'XAUUSD 0.05 lots est PnL = $40.00', `got ${goldSell.estimatedPnl}`);
  assert(goldSell.rMultiple === 1.9, 'XAUUSD SELL with SL 3678.0 = +1.90R', `got ${goldSell.rMultiple}`);

  // Standard Forex BUY
  const eurBuy = calculateRealizedTradeStats('EURUSD', 'buy', 1.0800, 1.0850, 1.0775, 1.0);
  assert(eurBuy.pips === 50, 'EURUSD BUY +50 pips');
  assert(eurBuy.rMultiple === 2, 'EURUSD BUY +2.00R');
  assert(eurBuy.estimatedPnl === 500, 'EURUSD 1.0 lot +50 pips = $500');

  // JPY Pair SELL losing trade
  const jpySellLoss = calculateRealizedTradeStats('USDJPY', 'sell', 150.00, 150.30, 150.30, 0.1);
  assert(jpySellLoss.pips === -30, 'USDJPY SELL losing trade = -30 pips');
  assert(jpySellLoss.rMultiple === -1, 'USDJPY SELL full SL hit = -1.00R');

  // Index US100
  const nasBuy = calculateRealizedTradeStats('US100', 'buy', 20000, 20080, 19960, 0.5);
  assert(nasBuy.pips === 80, 'US100 +80 pts');
  assert(nasBuy.rMultiple === 2, 'US100 +2.00R');
  assert(getPairPipDetails('US100').unitName === 'pts', 'US100 unitName is pts');
}

// 2. Planned R:R & Direction Guards
console.log('\n2. Planned R:R Validation & Guards');
{
  const validBuy = calculatePlannedRR('XAUUSD', 'buy', 2700, 2690, 2730);
  assert(validBuy.isValid === true && validBuy.ratio === 3, 'Planned BUY R:R = 1:3.00');
  assert(validBuy.riskPips === 100 && validBuy.rewardPips === 300, 'Risk 100 pips, Reward 300 pips');

  const invalidBuySL = calculatePlannedRR('XAUUSD', 'buy', 2700, 2710, 2730);
  assert(invalidBuySL.isValid === false && Boolean(invalidBuySL.warning), 'Warns when BUY SL >= Entry');

  const invalidSellTP = calculatePlannedRR('XAUUSD', 'sell', 2700, 2710, 2720);
  assert(invalidSellTP.isValid === false && Boolean(invalidSellTP.warning), 'Warns when SELL TP >= Entry');
}

// 3. Effective Trade Pips & R-Multiple (including manual R with SL, and missing SL)
console.log('\n3. Effective Pips & R-Multiple Display Edge Cases');
{
  const noSlClosed = {
    pair: 'XAUUSD',
    direction: 'SELL',
    entryPrice: 3673.8,
    exitPrice: 3665.8,
    stopLoss: null,
    pnl: 39,
    status: 'CLOSED',
  };
  assert(getEffectiveTradePips(noSlClosed) === 80, 'Closed trade without SL still computes +80 pips');
  assert(getEffectiveTradeRR(noSlClosed).formatted === '-', 'Closed trade without SL shows - for R');

  const withSlClosed = { ...noSlClosed, stopLoss: 3677.8 }; // Risk 4.0, Reward 8.0 => +2.00R
  assert(getEffectiveTradeRR(withSlClosed).formatted === '+2.00R', 'Closed trade with SL shows +2.00R');

  const manualMinusOneWithSl = {
    pair: 'EURUSD',
    direction: 'BUY',
    entryPrice: 1.08,
    exitPrice: null,
    stopLoss: 1.078,
    rMultiple: -1,
    status: 'CLOSED',
  };
  assert(getEffectiveTradeRR(manualMinusOneWithSl).formatted === '-1.00R', 'Preserves valid -1.00R when SL is present');
}

// 4. Chronological Sorting (mixed tr- and tr_ IDs) & Local Calendar Date Parsing
console.log('\n4. Chronological Sorting & Calendar Month Mapping');
{
  const olderHyphenId = { id: 'tr-1700000000123', date: '2026-12-01', time: '10:00', status: 'CLOSED', pnl: 50 };
  const newerUnderscoreId = { id: 'tr_uuid_abc123', date: '2026-12-02', time: '19:27', status: 'CLOSED', pnl: 39 };
  const sorted = [olderHyphenId, newerUnderscoreId].sort(compareTradesDescending);
  assert(sorted[0].id === 'tr_uuid_abc123', 'Newer tr_ trade sorts ABOVE older tr- trade cleanly');
  assert(getTradeTimestamp(newerUnderscoreId) > getTradeTimestamp(olderHyphenId), 'Consistent ms scale across ID formats');

  const parsedLocal = parseLocalDate('2026-12-02');
  assert(parsedLocal.getFullYear() === 2026 && parsedLocal.getMonth() === 11 && parsedLocal.getDate() === 2, 'Local date parses 2026-12-02 to Dec 2');

  const cal = calculateCalendarMonth([olderHyphenId, newerUnderscoreId], 2026, 11);
  assert(cal.dailyMap[1]?.pnl === 50 && cal.dailyMap[2]?.pnl === 39, 'Calendar maps Dec 1 and Dec 2 accurately');
  assert(cal.monthTotalPnl === 89, 'Calendar month total PnL sums to 89');
}

// 5. SQLite Log + Partial Close Update Preserves Core Fields & Exit Screenshot
console.log('\n5. SQLite Trade Log + Partial Close Update Integrity');
{
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE trades (
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      pair TEXT NOT NULL,
      direction TEXT NOT NULL,
      lots REAL NOT NULL,
      entry_price REAL NOT NULL,
      exit_price REAL,
      stop_loss REAL,
      take_profit REAL,
      pnl REAL,
      pips REAL,
      r_multiple REAL,
      date TEXT NOT NULL,
      time TEXT,
      session TEXT,
      status TEXT DEFAULT 'CLOSED',
      setup_tag TEXT,
      tags_json TEXT,
      emotion TEXT,
      notes TEXT,
      screenshot TEXT,
      followed_plan INTEGER DEFAULT 1
    );
  `);

  const tagsPayload = JSON.stringify({ tags: ['breakout', 's/r'], exitScreenshot: null });
  db.prepare(`
    INSERT INTO trades (id, user_id, pair, direction, lots, entry_price, stop_loss, take_profit, date, time, session, status, setup_tag, tags_json, emotion, notes, screenshot, followed_plan)
    VALUES ('tr_open_1', 'u1', 'XAUUSD', 'SELL', 0.05, 3673.8, 3678.0, 3665.8, '2026-12-02', '19:00', 'London/NY Overlap', 'OPEN', 'breakout', ?, 'disciplined', 'Entry note', 'data:image/jpeg;base64,entry', 1)
  `).run(tagsPayload);

  // Simulate partial close update preserving existing row fields
  const existing = db.prepare('SELECT * FROM trades WHERE id = ? AND user_id = ?').get('tr_open_1', 'u1');
  const existingMeta = JSON.parse(existing.tags_json);
  const closePayload = {
    exitPrice: 3665.8,
    pnl: 39,
    pips: 80,
    rMultiple: 1.9,
    date: '2026-12-02',
    time: '19:27',
    exitScreenshot: 'data:image/jpeg;base64,exit',
  };

  db.prepare(`
    UPDATE trades SET
      exit_price = ?, pnl = ?, pips = ?, r_multiple = ?, date = ?, time = ?, status = 'CLOSED', tags_json = ?
    WHERE id = ? AND user_id = ?
  `).run(
    closePayload.exitPrice,
    closePayload.pnl,
    closePayload.pips,
    closePayload.rMultiple,
    closePayload.date,
    closePayload.time,
    JSON.stringify({ tags: existingMeta.tags, exitScreenshot: closePayload.exitScreenshot }),
    'tr_open_1',
    'u1'
  );

  const after = db.prepare('SELECT * FROM trades WHERE id = ?').get('tr_open_1');
  const afterMeta = JSON.parse(after.tags_json);
  assert(after.pair === 'XAUUSD' && after.entry_price === 3673.8, 'Partial close preserves pair and entry price');
  assert(after.screenshot === 'data:image/jpeg;base64,entry', 'Partial close preserves entry screenshot');
  assert(afterMeta.tags.includes('breakout') && afterMeta.exitScreenshot === 'data:image/jpeg;base64,exit', 'Preserves tags and stores exit screenshot');
  assert(after.status === 'CLOSED' && after.pnl === 39 && after.time === '19:27', 'Updates status, PnL and close time');
}

// 6. Session Helpers & Formatters Smoke Test
console.log('\n6. Session Config & Formatting Helpers');
{
  const liveSession = getCurrentLiveSessionId();
  const cfg = getSessionConfig(liveSession);
  assert(Boolean(liveSession) && Boolean(cfg?.label), `Live session resolved cleanly (${liveSession})`);
  assert(formatTimeDisplay('19:27') === '7:27 PM', '24h 19:27 formats to 7:27 PM');
  assert(formatPips(80) === '+80.0', 'formatPips formats +80.0');
  assert(formatR(1.9) === '+1.90R', 'formatR formats +1.90R');
  assert(formatCurrency(39, 'USD') === '+$39.00', 'formatCurrency USD formats +$39.00');
  assert(formatCurrencyRaw(39, 'INR', true, 90) === '+₹3,510.00', 'formatCurrencyRaw INR converts accurately');

  const stats = calculateStats([
    { status: 'CLOSED', pnl: 39, rMultiple: 1.9, followedPlan: true, date: '2026-12-02', pair: 'XAUUSD', session: 'London/NY Overlap', setupTag: 'breakout' },
  ]);
  assert(stats.netPnl === 39 && stats.winRate === 100 && stats.closedCount === 1, 'Dashboard stats compute accurately');
}

console.log('\n======================================================');
console.log(`  LOG TRADE SUITE RESULTS: ${passed} PASSED, ${failed} FAILED`);
console.log('======================================================\n');

process.exit(failed > 0 ? 1 : 0);
