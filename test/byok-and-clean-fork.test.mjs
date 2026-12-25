import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import {
  AGY_FAMILY_GITHUB_REPO,
  AGY_FAMILY_NPM_PACKAGE,
  buildSyncPayload,
  detectByokFromUsageBlob,
  hashEmailSha256,
  parseStepUsageMetadata,
  resolveModelEnum,
  scanLocalUsage,
} from '../packages/core/src/index.mjs';
import { createApp } from '../packages/server-core/src/index.mjs';
import { renderDashboardHtml, renderDashboardJs } from '../packages/server-core/src/ui.mjs';
import { createSqliteAdapter } from '../packages/server-node/src/db-sqlite.mjs';

function encodeVarint(val) {
  let n = BigInt(val);
  const out = [];
  while (n >= 0x80n) {
    out.push(Number((n & 0x7fn) | 0x80n));
    n >>= 7n;
  }
  out.push(Number(n));
  return Buffer.from(out);
}

function encodeFieldVarint(fieldNum, val) {
  return Buffer.concat([encodeVarint((fieldNum << 3) | 0), encodeVarint(val)]);
}

function encodeFieldBytes(fieldNum, bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  return Buffer.concat([encodeVarint((fieldNum << 3) | 2), encodeVarint(buf.length), buf]);
}

function encodeMapEntry(key, value) {
  return Buffer.concat([
    encodeFieldBytes(1, Buffer.from(key, 'utf8')),
    encodeFieldBytes(2, Buffer.from(value, 'utf8')),
  ]);
}

function buildStepMetadata({ tsMs, modelEnum, input, output, cacheRead = 0, thinking = 0, mapEntries = [] }) {
  const tsBuf = Buffer.concat([
    encodeFieldVarint(1, Math.floor(tsMs / 1000)),
    encodeFieldVarint(2, (tsMs % 1000) * 1_000_000),
  ]);
  const usageParts = [
    encodeFieldVarint(1, modelEnum),
    encodeFieldVarint(2, input),
    encodeFieldVarint(3, output),
  ];
  if (cacheRead > 0) usageParts.push(encodeFieldVarint(5, cacheRead));
  if (thinking > 0) usageParts.push(encodeFieldVarint(10, thinking));
  for (const [k, v] of mapEntries) {
    usageParts.push(encodeFieldBytes(8, encodeMapEntry(k, v)));
  }
  return Buffer.concat([
    encodeFieldBytes(8, tsBuf),
    encodeFieldBytes(9, Buffer.concat(usageParts)),
  ]);
}

test('protobuf step-level BYOK detection distinguishes f[9].8 responseId vs sessionID and decodes enums 1467/1468', () => {
  assert.equal(resolveModelEnum(1467), 'Gemini 4 Neon');
  assert.equal(resolveModelEnum(1468), 'Gemini 4 Neon');

  const now = Date.now();
  const oauthBlob = buildStepMetadata({
    tsMs: now,
    modelEnum: 1537,
    input: 1000,
    output: 200,
    mapEntries: [['sessionID', '123456789']],
  });
  const byokBlob = buildStepMetadata({
    tsMs: now + 1000,
    modelEnum: 1468,
    input: 2000,
    output: 500,
    mapEntries: [['otherKey', 'abc'], ['responseId', 'resp_xyz']],
  });
  const mixedBothKeysBlob = buildStepMetadata({
    tsMs: now + 2000,
    modelEnum: 1537,
    input: 500,
    output: 100,
    mapEntries: [['sessionID', '999'], ['responseId', 'resp_1']],
  });

  const parsedOauth = parseStepUsageMetadata(oauthBlob, { source: 'cli' });
  assert.equal(parsedOauth.source, 'cli');
  assert.equal(parsedOauth.isByok, undefined);
  assert.equal(parsedOauth.model, 'Gemini 4 Neon');

  const parsedByok = parseStepUsageMetadata(byokBlob, { source: 'cli' });
  assert.equal(parsedByok.source, 'byok');
  assert.equal(parsedByok.isByok, true);
  assert.equal(parsedByok.model, 'Gemini 4 Neon');

  const parsedBoth = parseStepUsageMetadata(mixedBothKeysBlob, { source: 'cli' });
  assert.equal(parsedBoth.source, 'cli', 'sessionID present means official OAuth, never misclassified as BYOK');

  assert.equal(detectByokFromUsageBlob(Buffer.from([0xff, 0xff])), false);
});

test('scanner separates OAuth and BYOK steps inside a single mixed conversation .db across cold & warm cache scans and supports excludeByok', async (t) => {
  const home = mkdtempSync(join(tmpdir(), 'agf-byok-scan-'));
  t.after(() => rmSync(home, { recursive: true, force: true }));

  const cliDir = join(home, '.gemini', 'antigravity-cli', 'conversations');
  mkdirSync(cliDir, { recursive: true });
  const dbPath = join(cliDir, 'mixed-conv.db');
  const now = Date.now();

  const db = new DatabaseSync(dbPath);
  db.exec('CREATE TABLE steps (id INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, metadata BLOB)');
  const ins = db.prepare('INSERT INTO steps (step_type, status, metadata) VALUES (?, ?, ?)');
  ins.run(
    15,
    3,
    buildStepMetadata({
      tsMs: now - 10_000,
      modelEnum: 1535,
      input: 10_000,
      output: 2_000,
      mapEntries: [['sessionID', '1001']],
    }),
  );
  ins.run(
    15,
    3,
    buildStepMetadata({
      tsMs: now - 5_000,
      modelEnum: 1468,
      input: 50_000,
      output: 10_000,
      mapEntries: [['responseId', 'byok_resp_1']],
    }),
  );
  db.close();

  const roots = [{ source: 'cli', dir: cliDir }];
  const cold = await scanLocalUsage({ home, roots });
  assert.equal(cold.entries.length, 2);
  assert.deepEqual(
    cold.entries.map((e) => [e.source, e.model, e.input]).sort(),
    [
      ['byok', 'Gemini 4 Neon', 50_000],
      ['cli', 'Gemini 4 Neon', 10_000],
    ],
  );

  // Warm cache scan preserves per-step BYOK split without overwriting entry.source back to 'cli'.
  const warm = await scanLocalUsage({ home, roots, fileCache: cold.nextCache });
  assert.equal(warm.cachedDbs, 1);
  assert.deepEqual(
    warm.entries.map((e) => [e.source, e.model, e.input]).sort(),
    [
      ['byok', 'Gemini 4 Neon', 50_000],
      ['cli', 'Gemini 4 Neon', 10_000],
    ],
  );

  // buildSyncPayload excludes BYOK buckets by default while keeping OAuth CLI buckets.
  const emailHash = hashEmailSha256('user@gmail.com');
  const defaultPayload = await buildSyncPayload({
    home,
    roots,
    deviceId: 'dev_byok_1',
    expectedEmailHash: emailHash,
    activeEmailHash: emailHash,
    fullSync: true,
    refreshPersonalQuota: false,
  });
  assert.deepEqual(defaultPayload.payload.buckets.map((b) => b.source), ['cli']);

  // Explicit excludeByok: false still exposes both buckets at scan/payload layer if requested.
  const withByok = await buildSyncPayload({
    home,
    roots,
    deviceId: 'dev_byok_1',
    expectedEmailHash: emailHash,
    activeEmailHash: emailHash,
    fullSync: true,
    excludeByok: false,
    refreshPersonalQuota: false,
  });
  assert.deepEqual(withByok.payload.buckets.map((b) => b.source).sort(), ['byok', 'cli']);
});

test('server drops BYOK buckets on /api/sync ingest without storing them and excludes any legacy BYOK rows from board & member detail', async (t) => {
  const db = createSqliteAdapter(':memory:');
  t.after(() => db.close());
  const adminKey = 'adm_byok_test_key';
  const now = Date.UTC(2026, 11, 24, 12, 0, 0);
  const app = createApp({ db, adminKey, nowFn: () => now });
  const req = async (path, { method = 'GET', headers = {}, body } = {}) => {
    const res = await app(
      new Request(`https://family.test${path}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
    );
    return { status: res.status, data: await res.json() };
  };

  await req('/api/admin/settings', {
    method: 'PATCH',
    headers: { 'X-Admin-Key': adminKey },
    body: { boardAccessMode: 'public', overQuotaAction: 'auto-lock' },
  });
  const m1 = await req('/api/admin/members', {
    method: 'POST',
    headers: { 'X-Admin-Key': adminKey },
    body: { name: 'b1anyu', role: 'manager', email: 'b1@gmail.com' },
  });
  const m2 = await req('/api/admin/members', {
    method: 'POST',
    headers: { 'X-Admin-Key': adminKey },
    body: { name: 'biandan', role: 'member', email: 'b2@gmail.com' },
  });

  // Simulate an older v0.8.0 client sending both a subscription CLI bucket and a huge BYOK bucket.
  const hourMs = Math.floor(now / 3_600_000) * 3_600_000;
  const sync1 = await req('/api/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${m1.data.token}` },
    body: {
      deviceId: 'zjp-01',
      syncMode: 'full',
      syncedAt: now,
      usageThroughAt: now,
      lookbackDays: 31,
      odometer: { dbFiles: 2, allTimeSteps: 105, allTimeTokens: 100_100_000 },
      account: { emailHash: hashEmailSha256('b1@gmail.com') },
      buckets: [
        { hourMs, source: 'cli', model: 'Gemini 4 Neon', inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, steps: 5 },
        { hourMs, source: 'byok', model: 'Gemini 4 Neon', inputTokens: 90_000_000, outputTokens: 9_000_000, cacheReadTokens: 0, steps: 100 },
      ],
    },
  });
  assert.equal(sync1.status, 200);
  assert.equal(sync1.data.acceptedBuckets, 2, 'older clients get clean ACK so BYOK buckets do not loop in retry queue');
  assert.equal(sync1.data.ignoredByokBuckets, 1);
  assert.equal(sync1.data.usageThroughAt, now);

  // Verify zero BYOK rows were persisted in usage_buckets.
  const byokRows = await db.all("SELECT * FROM usage_buckets WHERE source = 'byok'");
  assert.equal(byokRows.length, 0);

  await req('/api/sync', {
    method: 'POST',
    headers: { Authorization: `Bearer ${m2.data.token}` },
    body: {
      deviceId: 'mac-01',
      syncMode: 'full',
      usageThroughAt: now,
      account: { emailHash: hashEmailSha256('b2@gmail.com') },
      buckets: [
        { hourMs, source: 'cli', model: 'Gemini 4 Neon', inputTokens: 1_000_000, outputTokens: 100_000, cacheReadTokens: 0, steps: 5 },
      ],
    },
  });

  // Push official master dual-pool remaining: Gemini weekly 60% remaining (40% consumed)
  await req('/api/admin/master-quota', {
    method: 'POST',
    headers: { 'X-Admin-Key': adminKey },
    body: {
      planTier: 'Google AI Ultra',
      source: 'agy-usage',
      emailHash: hashEmailSha256('b1@gmail.com'),
      observedAt: now,
      buckets: {
        'gemini-5h': { remainingFraction: 0.8, resetTime: new Date(now + 4 * 3_600_000).toISOString() },
        'gemini-weekly': { remainingFraction: 0.6, resetTime: new Date(now + 5 * 86_400_000).toISOString() },
        '3p-5h': { remainingFraction: 1, resetTime: new Date(now + 4 * 3_600_000).toISOString() },
        '3p-weekly': { remainingFraction: 1, resetTime: new Date(now + 5 * 86_400_000).toISOString() },
      },
    },
  });

  // Defense-in-depth: even if a legacy DB row with source='byok' exists, board & member detail ignore it completely.
  const b1Id = m1.data.member?.id || m1.data.id;
  await db.run(
    `INSERT INTO usage_buckets (member_id, device_id, bucket_hour_ms, source, model, input_tokens, output_tokens, cache_read_tokens, thinking_tokens, steps, est_usd, updated_at)
     VALUES (?, 'zjp-01', ?, 'byok', 'Gemini 4 Neon', 80000000, 8000000, 0, 0, 99, 400, ?)`,
    [b1Id, hourMs, now],
  );

  const board = (await req('/api/board?period=today&source=all')).data;
  const b1 = board.members.find((m) => m.name === 'b1anyu');
  const b2 = board.members.find((m) => m.name === 'biandan');
  assert.equal(board.tokensBreakdown.byokUsd, 0);
  assert.equal(b1.sharePct, 50);
  assert.equal(b2.sharePct, 50);
  assert.equal(b1.steps, 5);
  assert.equal(b2.steps, 5);
  assert.equal(b1.subscriptionUsage.gemini.memberPoolPct, 20);
  assert.equal(b2.subscriptionUsage.gemini.memberPoolPct, 20);
  assert.equal(b1.quotaStatus, 'ok');
  assert.equal(b2.quotaStatus, 'ok');
  assert.equal(b1.lock.locked, false);
  assert.equal(b2.lock.locked, false);

  const detailRes = await req(`/api/board/member/${b1Id}?period=today`);
  assert.equal(detailRes.status, 200);
  assert.equal(detailRes.data.periodSteps, 5);
  assert.equal(detailRes.data.sources.byokUsd, 0);
});

test('dashboard HTML & JS reflect clean fork branding, pure subscription source filters, and remove quota-policing / audit / /family UI', () => {
  const html = renderDashboardHtml({ boardTitle: 'Test Board' });
  const js = renderDashboardJs();

  assert.ok(html.includes(`https://github.com/${AGY_FAMILY_GITHUB_REPO}`));
  assert.ok(js.includes(AGY_FAMILY_NPM_PACKAGE));
  assert.equal(html.includes('data-src="byok"'), false);
  assert.equal(html.includes('data-src="subscription"'), false);

  assert.equal(html.includes('xy-tuoren'), false);
  assert.equal(js.includes('xy-tuoren'), false);
  assert.equal(html.includes('overQuotaActionGrid'), false);
  assert.equal(html.includes('pane-audit'), false);
  assert.equal(html.includes('id="newQuotaPct"'), false);
  assert.equal(js.includes('/family audit'), false);
});
