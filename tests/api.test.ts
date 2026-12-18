import { after, before, beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { buildApp } from '../server/app.js';
import { dayKey, dayStart, nextDayStart, previousDay } from '../server/domain.js';
import { clearTestDb, fixturePassword, makeTestDb, seedUser } from './helpers.js';

const db = makeTestDb();
let now = new Date('2026-10-13T09:00:00+08:00');
let app: Awaited<ReturnType<typeof buildApp>>['app'];
type Auth = { cookie: string; csrf: string; id: string };
let admin: Auth, user: Auth;
const origin = 'http://127.0.0.1:3000';
async function login(username: string, pass = fixturePassword): Promise<Auth> {
  const r = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { origin },
    payload: { username, password: pass },
  });
  assert.equal(r.statusCode, 200, r.body);
  return {
    cookie: r.cookies.map((c) => `${c.name}=${c.value}`).join('; '),
    csrf: r.json().csrfToken,
    id: r.json().user.id,
  };
}
async function call(
  auth: Auth,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
  url: string,
  payload?: unknown,
  headers: Record<string, string> = {},
) {
  return app.inject({
    method,
    url: `/api${url}`,
    headers: { origin, cookie: auth.cookie, 'x-csrf-token': auth.csrf, ...headers },
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
}
async function task(title = '读书') {
  const r = await call(user, 'POST', '/tasks', { title });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
}
async function select(taskId: string) {
  const r = await call(user, 'PUT', '/today/selection', { taskId, selected: true });
  assert.equal(r.statusCode, 200, r.body);
  return r.json();
}
async function draw(key = randomUUID()) {
  return call(user, 'POST', '/today/draw', undefined, { 'idempotency-key': key });
}
before(async () => {
  ({ app } = await buildApp({ db, now: () => now, origin, rateLimits: false }));
  await app.ready();
});
beforeEach(async () => {
  await clearTestDb(db);
  now = new Date('2026-10-13T09:00:00+08:00');
  await seedUser(db, 'fixture_admin', 'ADMIN');
  await seedUser(db);
  admin = await login('fixture_admin');
  user = await login('fixture_user');
});
after(async () => {
  await app.close();
  await db.$disconnect();
});

test('Beijing task days roll over at 04:00 regardless of host timezone, month or year', () => {
  for (const [instant, date] of [
    ['2026-10-13T15:59:59Z', '2026-10-13'],
    ['2026-10-13T16:00:00Z', '2026-10-13'],
    ['2026-10-13T19:59:59.999Z', '2026-10-13'],
    ['2026-10-13T20:00:00Z', '2026-10-14'],
    ['2027-01-01T03:59:59+08:00', '2026-12-31'],
    ['2027-01-01T04:00:00+08:00', '2027-01-01'],
    ['2024-03-01T03:59:59+08:00', '2024-02-29'],
  ])
    assert.equal(dayKey(new Date(instant)), date, instant);
  assert.equal(dayStart('2026-10-14').toISOString(), '2026-10-13T20:00:00.000Z');
  assert.equal(nextDayStart('2026-10-13').toISOString(), '2026-10-13T20:00:00.000Z');
  assert.equal(previousDay('2027-01-01'), '2026-12-31');
  assert.equal(previousDay('2024-03-01'), '2024-02-29');
});
test('sessions, CSRF and Origin protect private mutations', async () => {
  assert.equal((await app.inject('/api/tasks')).statusCode, 401);
  assert.equal(
    (await call(user, 'POST', '/tasks', { title: 'x' }, { 'x-csrf-token': '' })).statusCode,
    403,
  );
  assert.equal(
    (await call(user, 'POST', '/tasks', { title: 'x' }, { origin: 'https://untrusted.example' }))
      .statusCode,
    403,
  );
  assert.equal((await call(user, 'GET', '/admin/users')).statusCode, 403);
  const r = await app.inject({
    method: 'POST',
    url: '/api/auth/login',
    headers: { origin },
    payload: { username: 'fixture_user', password: fixturePassword },
  });
  const cookie = r.headers['set-cookie'] as string;
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
});
test('single-use invitation is consumed atomically during parallel registrations', async () => {
  const created = await call(admin, 'POST', '/admin/invites', {
    count: 1,
    maxUses: 1,
    startsAt: new Date(now.getTime() - 60000).toISOString(),
    expiresAt: new Date(now.getTime() + 86400000).toISOString(),
  });
  const invite = created.json().codes[0];
  const result = await Promise.all(
    ['new_user_a', 'new_user_b'].map((username) =>
      app.inject({
        method: 'POST',
        url: '/api/auth/register',
        headers: { origin },
        payload: { username, password: fixturePassword, invite },
      }),
    ),
  );
  assert.deepEqual(result.map((r) => r.statusCode).sort(), [201, 400]);
  assert.equal((await db.invite.findFirstOrThrow()).usedCount, 1);
  assert.equal(await db.inviteRedemption.count(), 1);
  const list = (await call(admin, 'GET', '/admin/invites')).json();
  assert.equal(list[0].codeHash, undefined);
  assert.notEqual(list[0].codeHint, invite);
});
test('not-yet-valid, expired and disabled invitations reject registration', async () => {
  const r = await call(admin, 'POST', '/admin/invites', {
    count: 1,
    maxUses: 2,
    startsAt: new Date(now.getTime() + 60000).toISOString(),
    expiresAt: new Date(now.getTime() + 120000).toISOString(),
  });
  const invite = r.json().codes[0];
  const register = () =>
    app.inject({
      method: 'POST',
      url: '/api/auth/register',
      headers: { origin },
      payload: { username: 'future_user', password: fixturePassword, invite },
    });
  assert.equal((await register()).statusCode, 400);
  now = new Date(now.getTime() + 180000);
  assert.equal((await register()).statusCode, 400);
  now = new Date(now.getTime() - 100000);
  const record = await db.invite.findFirstOrThrow();
  await call(admin, 'PATCH', `/admin/invites/${record.id}`, { disabled: true });
  assert.equal((await register()).statusCode, 400);
  assert.equal((await db.invite.findFirstOrThrow()).usedCount, 0);
});
test('invalid or duplicate registration does not consume an invitation', async () => {
  const r = await call(admin, 'POST', '/admin/invites', {
    count: 1,
    maxUses: 2,
    startsAt: new Date(now.getTime() - 1).toISOString(),
    expiresAt: new Date(now.getTime() + 60000).toISOString(),
  });
  const invite = r.json().codes[0];
  const duplicate = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { origin },
    payload: { username: 'fixture_user', password: fixturePassword, invite },
  });
  assert.equal(duplicate.statusCode, 409);
  assert.equal((await db.invite.findFirstOrThrow()).usedCount, 0);
});
test('administrators can edit invitation windows and limits without erasing consumed uses', async () => {
  const created = await call(admin, 'POST', '/admin/invites', {
    count: 1,
    maxUses: 1,
    startsAt: new Date(now.getTime() - 60000).toISOString(),
    expiresAt: new Date(now.getTime() + 60000).toISOString(),
  });
  const invite = created.json().codes[0];
  const registered = await app.inject({
    method: 'POST',
    url: '/api/auth/register',
    headers: { origin },
    payload: { username: 'invite_editor_user', password: fixturePassword, invite },
  });
  assert.equal(registered.statusCode, 201);
  const record = await db.invite.findFirstOrThrow();
  const edited = await call(admin, 'PATCH', `/admin/invites/${record.id}`, {
    maxUses: 2,
    expiresAt: new Date(now.getTime() + 86400000).toISOString(),
  });
  assert.equal(edited.statusCode, 200);
  const updated = await db.invite.findUniqueOrThrow({ where: { id: record.id } });
  assert.equal(updated.maxUses, 2);
  assert.equal(updated.usedCount, 1);
  assert.equal(
    (
      await call(admin, 'PATCH', `/admin/invites/${record.id}`, {
        startsAt: updated.expiresAt.toISOString(),
      })
    ).statusCode,
    400,
  );
});
test('parallel draws choose only one item and retrying a request is idempotent', async () => {
  await select((await task('读书')).id);
  await select((await task('练习')).id);
  const key = randomUUID();
  const results = await Promise.all([draw(key), draw()]);
  assert.deepEqual(results.map((r) => r.statusCode).sort(), [200, 409]);
  const success = results.find((r) => r.statusCode === 200)!;
  const stored = await db.operation.findFirstOrThrow();
  const retry = await draw(stored.key);
  assert.equal(retry.statusCode, 200);
  assert.equal(retry.json().item.id, success.json().item.id);
  assert.equal(await db.segment.count(), 1);
  assert.equal(await db.dailyItem.count({ where: { status: 'RUNNING' } }), 1);
});
test('batch selection adds and removes tasks together, preserves other-device selections, and is repeatable', async () => {
  const a = await task('第一项'),
    b = await task('第二项'),
    c = await task('其他设备选择');
  await select(c.id);
  const payload = {
    date: '2026-10-13',
    changes: [
      { taskId: a.id, selected: true },
      { taskId: b.id, selected: true },
    ],
  };
  assert.equal((await call(user, 'PUT', '/today/selection/batch', payload)).json().items.length, 3);
  assert.equal((await call(user, 'PUT', '/today/selection/batch', payload)).json().items.length, 3);
  assert.equal(await db.dailyItem.count(), 3);
  const result = await call(user, 'PUT', '/today/selection/batch', {
    date: payload.date,
    changes: [
      { taskId: a.id, selected: false },
      { taskId: b.id, selected: false },
    ],
  });
  assert.deepEqual(
    result.json().items.map((item: { taskId: string }) => item.taskId),
    [c.id],
  );
});
test('invalid or locked batch selection rolls back all changes', async () => {
  const a = await task(),
    b = await task('待添加');
  await select(a.id);
  await draw();
  const result = await call(user, 'PUT', '/today/selection/batch', {
    date: '2026-10-13',
    changes: [
      { taskId: b.id, selected: true },
      { taskId: a.id, selected: false },
    ],
  });
  assert.equal(result.statusCode, 409);
  assert.equal(await db.dailyItem.count(), 1);
  await call(user, 'POST', `/today/${(await db.dailyItem.findFirstOrThrow()).id}/complete`);
  assert.equal(
    (
      await call(user, 'PUT', '/today/selection/batch', {
        date: '2026-10-13',
        changes: [{ taskId: a.id, selected: false }],
      })
    ).statusCode,
    409,
  );
  await seedUser(db, 'batch_other');
  const other = await login('batch_other');
  assert.equal(
    (
      await call(other, 'PUT', '/today/selection/batch', {
        date: '2026-10-13',
        changes: [{ taskId: b.id, selected: true }],
      })
    ).statusCode,
    404,
  );
});
test('batch selection rejects duplicate tasks and yesterday drafts without side effects', async () => {
  const a = await task();
  const change = { taskId: a.id, selected: true };
  assert.equal(
    (
      await call(user, 'PUT', '/today/selection/batch', {
        date: '2026-10-13',
        changes: [change, change],
      })
    ).statusCode,
    400,
  );
  now = new Date('2026-10-14T09:00:00+08:00');
  assert.equal(
    (await call(user, 'PUT', '/today/selection/batch', { date: '2026-10-13', changes: [change] }))
      .statusCode,
    409,
  );
  assert.equal(await db.dailyItem.count(), 0);
});
test('draw with missing idempotency key or empty pool is rejected', async () => {
  assert.equal((await call(user, 'POST', '/today/draw')).statusCode, 400);
  assert.equal((await draw()).statusCode, 409);
});
test('active item cannot be removed, archived or rerolled, including while paused', async () => {
  const t = await task();
  await select(t.id);
  const r = await draw(),
    id = r.json().item.id;
  assert.equal(
    (await call(user, 'PUT', '/today/selection', { taskId: t.id, selected: false })).statusCode,
    409,
  );
  assert.equal((await call(user, 'PATCH', `/tasks/${t.id}`, { archived: true })).statusCode, 409);
  await call(user, 'POST', `/today/${id}/pause`);
  assert.equal((await draw()).statusCode, 409);
});
test('pause excludes idle time, resume creates one segment, completion counts once', async () => {
  await select((await task()).id);
  const r = await draw(),
    id = r.json().item.id;
  now = new Date(now.getTime() + 600000);
  await call(user, 'POST', `/today/${id}/pause`);
  now = new Date(now.getTime() + 3600000);
  await call(user, 'POST', `/today/${id}/resume`);
  await call(user, 'POST', `/today/${id}/resume`);
  now = new Date(now.getTime() + 240000);
  const results = await Promise.all([
    call(user, 'POST', `/today/${id}/complete`),
    call(user, 'POST', `/today/${id}/complete`),
  ]);
  assert.ok(results.every((r) => r.statusCode === 200));
  const stats = (await call(user, 'GET', '/stats?year=2026&month=10')).json();
  assert.equal(stats.totals.seconds, 840);
  assert.equal(stats.totals.completed, 1);
  assert.equal(stats.totals.activeStreak, 1);
  assert.equal(await db.segment.count(), 2);
  assert.equal(await db.segment.count({ where: { endedAt: null } }), 0);
});
test('completed task remains in its template and cannot reappear that day', async () => {
  const t = await task();
  await select(t.id);
  const r = await draw(),
    id = r.json().item.id;
  await call(user, 'POST', `/today/${id}/complete`);
  assert.equal(
    (await call(user, 'PUT', '/today/selection', { taskId: t.id, selected: true })).statusCode,
    409,
  );
  assert.equal((await draw()).statusCode, 409);
  assert.equal(await db.task.count(), 1);
});
test('timer caps at 120 minutes even with no browser or maintenance requests', async () => {
  await select((await task()).id);
  const r = await draw(),
    id = r.json().item.id;
  now = new Date(now.getTime() + 3 * 3600000);
  const state = (await call(user, 'GET', '/today')).json();
  assert.equal(state.items[0].status, 'PAUSED');
  assert.equal(state.items[0].elapsedSeconds, 7200);
  assert.equal((await draw()).statusCode, 409);
  await call(user, 'POST', `/today/${id}/resume`);
  now = new Date(now.getTime() + 60000);
  const completed = (await call(user, 'POST', `/today/${id}/complete`)).json();
  assert.equal(completed.items[0].elapsedSeconds, 7260);
});
test('midnight keeps the wheel locked; 04:00 caps timing, expires drafts and unlocks a new day', async () => {
  now = new Date('2026-10-13T23:50:00+08:00');
  const t = await task();
  await select(t.id);
  const first = await draw();
  const id = first.json().item.id;
  now = new Date('2026-10-14T00:10:00+08:00');
  let state = (await call(user, 'GET', '/today')).json();
  assert.equal(state.date, '2026-10-13');
  assert.equal(state.items[0].status, 'RUNNING');
  assert.equal(state.items[0].elapsedSeconds, 1200);
  assert.equal(state.yesterday.length, 0);
  assert.equal((await draw()).statusCode, 409);
  assert.equal((await call(user, 'PATCH', `/tasks/${t.id}`, { archived: true })).statusCode, 409);
  // A draft created before midnight still belongs to the same task day.
  const pending = await task('凌晨继续加入');
  assert.equal(
    (
      await call(user, 'PUT', '/today/selection/batch', {
        date: '2026-10-13',
        changes: [{ taskId: pending.id, selected: true }],
      })
    ).statusCode,
    200,
  );
  await call(user, 'POST', `/today/${id}/pause`);
  now = new Date('2026-10-14T03:50:00+08:00');
  await call(user, 'POST', `/today/${id}/resume`);
  state = (await call(user, 'GET', '/today')).json();
  assert.equal(
    state.items.find((i: { id: string }) => i.id === id).runningDeadline,
    '2026-10-13T20:00:00.000Z',
  );
  now = new Date('2026-10-14T03:59:59+08:00');
  assert.equal((await call(user, 'GET', '/today')).json().date, '2026-10-13');
  now = new Date('2026-10-14T04:00:00+08:00');
  state = (await call(user, 'GET', '/today')).json();
  assert.equal(state.date, '2026-10-14');
  assert.equal(state.items.length, 0);
  const yesterday = state.yesterday.find((i: { id: string }) => i.id === id);
  assert.equal(yesterday.status, 'EXPIRED');
  assert.equal(yesterday.elapsedSeconds, 1800);
  assert.equal((await call(user, 'POST', `/today/${id}/resume`)).statusCode, 409);
  assert.equal(
    (
      await call(user, 'PUT', '/today/selection/batch', {
        date: '2026-10-13',
        changes: [{ taskId: pending.id, selected: false }],
      })
    ).statusCode,
    409,
  );
  await select(t.id);
  assert.equal((await draw()).statusCode, 200);
  const stats = (await call(user, 'GET', '/stats?year=2026&month=10&day=13')).json();
  assert.equal(stats.totals.seconds, 1800);
  assert.equal(stats.history[0].date, '2026-10-13');
  const nextStats = (await call(user, 'GET', '/stats?year=2026&month=10&day=14')).json();
  assert.equal(nextStats.totals.seconds, 0);
});
test('early-morning completions belong to the previous year and goals activate at the next 04:00', async () => {
  now = new Date('2026-12-31T23:50:00+08:00');
  user = await login('fixture_user');
  const t = await task('跨年继续投入');
  await select(t.id);
  const old = await draw();
  now = new Date('2027-01-01T00:10:00+08:00');
  assert.equal((await call(user, 'POST', `/today/${old.json().item.id}/complete`)).statusCode, 200);
  now = new Date('2027-01-01T02:00:00+08:00');
  const settings = (
    await call(user, 'PUT', '/settings', {
      timerCapMinutes: 120,
      goalTasks: 1,
      goalMinutes: 2,
    })
  ).json();
  assert.equal(settings.goalEffectiveDay, '2027-01-01');
  const before = (await call(user, 'GET', '/today')).json();
  assert.equal(before.date, '2026-12-31');
  assert.equal(before.goalTasks, null);
  const oldYear = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(oldYear.totals.completed, 1);
  assert.equal(oldYear.totals.seconds, 1200);
  assert.equal(oldYear.history[0].date, '2026-12-31');
  assert.equal(oldYear.totals.activeStreak, 1);
  const futureYear = (await call(user, 'GET', '/stats?year=2027')).json();
  assert.equal(futureYear.totals.completed, 0);
  assert.equal(futureYear.totals.goalDays, 0);
  now = new Date('2027-01-01T03:59:59.999+08:00');
  assert.equal((await call(user, 'GET', '/today')).json().date, '2026-12-31');
  now = new Date('2027-01-01T04:00:00+08:00');
  const after = (await call(user, 'GET', '/today')).json();
  assert.equal(after.date, '2027-01-01');
  assert.equal(after.goalTasks, 1);
  assert.equal(after.goalMinutes, 2);
  await select(t.id);
  const next = await draw();
  now = new Date(now.getTime() + 120000);
  await call(user, 'POST', `/today/${next.json().item.id}/complete`);
  const daily = (await call(user, 'GET', '/stats?year=2027&month=1&day=1')).json();
  assert.equal(daily.totals.seconds, 120);
  assert.equal(daily.totals.activeStreak, 2);
  assert.equal(daily.totals.goalStreak, 1);
  assert.equal(daily.totals.achievedDays, 1);
  const december = (await call(user, 'GET', '/stats?year=2026&month=12')).json();
  assert.equal(december.totals.seconds, 1200);
  assert.equal(
    december.days.find((d: { date: string }) => d.date === '2026-12-31').goalTasks,
    null,
  );
  assert.equal((await call(user, 'GET', '/stats?year=2027')).json().totals.seconds, 120);
});
test('template edits and archives preserve historical names and durations', async () => {
  const t = await task('原始名称');
  await select(t.id);
  const r = await draw();
  now = new Date(now.getTime() + 120000);
  await call(user, 'POST', `/today/${r.json().item.id}/complete`);
  await call(user, 'PATCH', `/tasks/${t.id}`, { title: '新名称', archived: true });
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.history[0].title, '原始名称');
  assert.equal(stats.totals.seconds, 120);
});
test('history requires more than 60 cumulative focus seconds, excluding pauses and short completions', async () => {
  const started = await task('真正投入过');
  await select(started.id);
  const result = await draw();
  const id = result.json().item.id;
  const pending = await task('只加入了转盘');
  await select(pending.id);
  const removed = await task('加入后又移出');
  await select(removed.id);
  await call(user, 'PUT', '/today/selection', { taskId: removed.id, selected: false });
  const getStats = async () => (await call(user, 'GET', '/stats?year=2026&month=10')).json();
  assert.deepEqual((await getStats()).history, []);
  now = new Date(now.getTime() + 59000);
  assert.deepEqual((await getStats()).history, []);
  now = new Date(now.getTime() + 1000);
  assert.deepEqual((await getStats()).history, []);
  await call(user, 'POST', `/today/${id}/pause`);
  now = new Date(now.getTime() + 600000);
  assert.deepEqual((await getStats()).history, []);
  await call(user, 'POST', `/today/${id}/resume`);
  now = new Date(now.getTime() + 1000);
  let stats = await getStats();
  assert.equal(stats.history.length, 1);
  assert.equal(stats.history[0].id, id);
  assert.equal(stats.history[0].status, 'RUNNING');
  assert.equal(stats.history[0].seconds, 61);
  await call(user, 'POST', `/today/${id}/pause`);
  assert.equal((await getStats()).history[0].status, 'PAUSED');
  now = new Date('2026-10-14T09:00:00+08:00');
  stats = await getStats();
  assert.equal(stats.history.length, 1);
  assert.equal(stats.history[0].status, 'EXPIRED');
  assert.equal(stats.history[0].date, '2026-10-13');
  assert.equal(stats.history[0].seconds, 61);
  // A new day's time is evaluated separately, even for the same template.
  await select(started.id);
  const next = await draw();
  now = new Date(now.getTime() + 60000);
  await call(user, 'POST', `/today/${next.json().item.id}/complete`);
  assert.equal((await getStats()).history.length, 1);
  now = new Date('2026-10-15T09:00:00+08:00');
  await select(started.id);
  const qualifying = await draw();
  now = new Date(now.getTime() + 61000);
  await call(user, 'POST', `/today/${qualifying.json().item.id}/complete`);
  stats = await getStats();
  assert.deepEqual(
    stats.history.map((h: { status: string; seconds: number }) => [h.status, h.seconds]),
    [
      ['COMPLETED', 61],
      ['EXPIRED', 61],
    ],
  );
  for (const query of ['year=2026', 'year=2026&month=10&day=14']) {
    const filtered = (await call(user, 'GET', `/stats?${query}`)).json();
    assert.equal(filtered.history.length, query.includes('day=') ? 0 : 2);
  }
});
test('day filters apply to all statistics, preserve goals and use streaks as of the selected day', async () => {
  now = new Date('2026-09-30T23:50:00+08:00');
  const t = await task('跨月的同一件事');
  await call(user, 'PUT', '/settings', { timerCapMinutes: 120, goalTasks: 1, goalMinutes: 2 });
  await select(t.id);
  let result = await draw();
  now = new Date(now.getTime() + 120000);
  await call(user, 'POST', `/today/${result.json().item.id}/complete`);
  now = new Date('2026-10-01T04:01:00+08:00');
  await select(t.id);
  result = await draw();
  now = new Date(now.getTime() + 180000);
  await call(user, 'POST', `/today/${result.json().item.id}/complete`);
  await select((await task('从未开始')).id);
  now = new Date('2026-10-03T09:00:00+08:00');
  const annual = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(annual.totals.completed, 2);
  assert.equal(annual.totals.seconds, 300);
  assert.equal(annual.totals.activeStreak, 0);
  assert.equal(annual.history.length, 2);
  const monthly = (await call(user, 'GET', '/stats?year=2026&month=10')).json();
  assert.equal(monthly.totals.seconds, 180);
  assert.equal(monthly.history.length, 1);
  const daily = (await call(user, 'GET', '/stats?year=2026&month=10&day=1')).json();
  assert.equal(daily.day, 1);
  assert.equal(daily.days.length, 1);
  assert.equal(daily.days[0].date, '2026-10-01');
  assert.equal(daily.days[0].goalTasks, 1);
  assert.equal(daily.days[0].goalMinutes, 2);
  assert.deepEqual(daily.totals, {
    completed: 1,
    seconds: 180,
    activeDays: 1,
    goalDays: 1,
    achievedDays: 1,
    activeStreak: 2,
    goalStreak: 1,
  });
  assert.equal(daily.distribution.length, 1);
  assert.equal(daily.distribution[0].seconds, 180);
  assert.equal(daily.history.length, 1);
  assert.equal(daily.history[0].date, '2026-10-01');
  const empty = (await call(user, 'GET', '/stats?year=2026&month=10&day=2')).json();
  assert.equal(empty.totals.seconds, 0);
  assert.equal(empty.totals.completed, 0);
  assert.equal(empty.totals.activeDays, 0);
  assert.equal(empty.totals.goalDays, 1);
  assert.equal(empty.totals.achievedDays, 0);
  assert.equal(empty.totals.activeStreak, 0);
  assert.equal(empty.totals.goalStreak, 0);
  assert.deepEqual(empty.history, []);
  assert.deepEqual(empty.distribution, []);
  const future = (await call(user, 'GET', '/stats?year=2026&month=10&day=4')).json();
  assert.equal(future.totals.activeStreak, 0);
  assert.equal(future.totals.goalStreak, 0);
  assert.equal(future.totals.goalDays, 0);
  assert.deepEqual(future.history, []);
  assert.deepEqual(
    (await call(admin, 'GET', '/stats?year=2026&month=10&day=1')).json().history,
    [],
  );
});
test('day filters validate month lengths, leap years and the required month', async () => {
  for (const query of [
    'year=2026&day=1',
    'year=2026&month=2&day=29',
    'year=2024&month=2&day=30',
    'year=2026&month=4&day=31',
    'year=2026&month=10&day=0',
    'year=2026&month=10&day=32',
  ])
    assert.equal((await call(user, 'GET', `/stats?${query}`)).statusCode, 400, query);
  for (const query of ['year=2024&month=2&day=29', 'year=2026&month=10&day=31'])
    assert.equal((await call(user, 'GET', `/stats?${query}`)).statusCode, 200, query);
});
test('goals apply tomorrow, both must be met, and historical snapshots survive later edits', async () => {
  await call(user, 'GET', '/today');
  await call(user, 'PUT', '/settings', { timerCapMinutes: 30, goalTasks: 1, goalMinutes: 2 });
  assert.equal((await call(user, 'GET', '/today')).json().goalTasks, null);
  now = new Date('2026-10-14T09:00:00+08:00');
  const t = await task();
  await select(t.id);
  const r = await draw();
  now = new Date(now.getTime() + 60000);
  await call(user, 'POST', `/today/${r.json().item.id}/complete`);
  let stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.achievedDays, 0);
  await call(user, 'PUT', '/settings', {
    timerCapMinutes: 120,
    goalTasks: null,
    goalMinutes: null,
  });
  now = new Date('2026-10-15T09:00:00+08:00');
  await call(user, 'GET', '/today');
  stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.days.find((d: { date: string }) => d.date === '2026-10-14').goalTasks, 1);
  assert.equal(stats.days.at(-1).goalTasks, null);
});
test('user data is isolated, including guessed task and daily item ids', async () => {
  const other = await seedUser(db, 'other_user');
  const otherAuth = await login('other_user');
  const t = await task();
  await select(t.id);
  const r = await draw();
  assert.deepEqual((await call(otherAuth, 'GET', '/tasks')).json(), []);
  assert.equal(
    (await call(otherAuth, 'PUT', '/today/selection', { taskId: t.id, selected: true })).statusCode,
    404,
  );
  assert.equal(
    (await call(otherAuth, 'POST', `/today/${r.json().item.id}/complete`)).statusCode,
    404,
  );
  assert.equal(
    (await call(otherAuth, 'PATCH', `/tasks/${t.id}`, { title: 'hacked' })).statusCode,
    404,
  );
  assert.equal(other.id, otherAuth.id);
});
test('missed calendar days count toward goal rates, without rewriting their snapshots', async () => {
  await call(user, 'PUT', '/settings', { timerCapMinutes: 120, goalTasks: 1, goalMinutes: null });
  now = new Date('2026-10-17T09:00:00+08:00');
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.goalDays, 4);
  assert.equal(stats.totals.achievedDays, 0);
  for (const date of ['2026-10-14', '2026-10-15', '2026-10-16', '2026-10-17']) {
    assert.equal(stats.days.find((d: { date: string }) => d.date === date).goalTasks, 1);
  }
});
test('password reset revokes sessions and forces the next login to change the temporary password', async () => {
  const temporaryPassword = 'test-only-temporary-password';
  const r = await call(admin, 'POST', `/admin/users/${user.id}/reset-password`, {
    adminPassword: fixturePassword,
    temporaryPassword,
  });
  assert.equal(r.statusCode, 200);
  assert.equal((await call(user, 'GET', '/today')).statusCode, 401);
  const reset = await login('fixture_user', temporaryPassword);
  assert.equal((await call(reset, 'GET', '/today')).statusCode, 403);
  assert.equal(
    (
      await call(reset, 'POST', '/auth/password', {
        currentPassword: temporaryPassword,
        newPassword: fixturePassword,
      })
    ).statusCode,
    200,
  );
  assert.equal((await call(reset, 'GET', '/today')).statusCode, 200);
});
test('disable/re-enable invalidates sessions without deleting user data', async () => {
  await task();
  assert.equal(
    (await call(admin, 'PATCH', `/admin/users/${user.id}`, { disabled: true })).statusCode,
    200,
  );
  assert.equal((await call(user, 'GET', '/tasks')).statusCode, 401);
  assert.equal(
    (await call(admin, 'PATCH', `/admin/users/${user.id}`, { disabled: false })).statusCode,
    200,
  );
  const renewed = await login('fixture_user');
  assert.equal((await call(renewed, 'GET', '/tasks')).json().length, 1);
});
test('permanent deletion cascades all user records and rejects stale sessions', async () => {
  await select((await task()).id);
  await draw();
  assert.equal(
    (
      await call(admin, 'DELETE', `/admin/users/${user.id}`, {
        adminPassword: 'wrong-password',
        confirmUsername: 'fixture_user',
      })
    ).statusCode,
    403,
  );
  assert.equal(
    (
      await call(admin, 'DELETE', `/admin/users/${user.id}`, {
        adminPassword: fixturePassword,
        confirmUsername: 'wrong_user',
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await call(admin, 'DELETE', `/admin/users/${admin.id}`, {
        adminPassword: fixturePassword,
        confirmUsername: 'fixture_admin',
      })
    ).statusCode,
    400,
  );
  assert.equal(
    (
      await call(admin, 'DELETE', `/admin/users/${user.id}`, {
        adminPassword: fixturePassword,
        confirmUsername: 'fixture_user',
      })
    ).statusCode,
    200,
  );
  assert.equal(await db.user.count({ where: { id: user.id } }), 0);
  assert.equal(await db.task.count(), 0);
  assert.equal(await db.day.count(), 0);
  assert.equal(await db.dailyItem.count(), 0);
  assert.equal(await db.segment.count(), 0);
  assert.equal(await db.operation.count(), 0);
  assert.equal(await db.session.count({ where: { userId: user.id } }), 0);
  assert.equal((await call(user, 'GET', '/today')).statusCode, 401);
  const audit = await db.audit.findFirstOrThrow();
  assert.equal(audit.action, 'USER_PERMANENTLY_DELETED');
  assert.equal(Object.keys(audit).length, 3);
});

import {
  newEntry,
  emptyLayout,
  isWork,
  inWheel,
  setSubjectWheel,
  addDays,
  schedule,
  applyPatch,
  inverse,
} from '../server/planning.js';
import { reshape, followMoves } from '../server/blocks.js';
import type { Book, Patch } from '../server/planning.js';
import { parseTable, inferStep, fillValue } from '../src/planner/sheet.js';
test('planner import helpers keep blanks, quoted lines and numeric codes intact', () => {
  assert.deepEqual(parseTable('练习01\t"笔记\n两行"\r\n\t\r\n练习03\t4\n'), [
    ['练习01', '笔记\n两行'],
    ['', ''],
    ['练习03', '4'],
  ]);
  assert.equal(inferStep('阅读02', '阅读04'), 2);
  assert.equal(fillValue('阅读02', 2, 2), '阅读06');
  assert.equal(inferStep('编号2.1.6'), 0);
  assert.equal(inferStep('210106试题'), 0);
});
test('date fill advances calendar days, keeping the source format and inferred interval', () => {
  const first = '2027/2/1';
  const step = inferStep(first);
  assert.equal(step, 1);
  assert.equal(fillValue(first, 1, step), '2027/2/2');
  assert.equal(fillValue(first, 28, step), '2027/3/1');
  assert.equal(fillValue('2028/02/28', 1, step), '2028/02/29');
  assert.equal(fillValue('2028/02/28', 2, step), '2028/03/01');
  assert.equal(fillValue('2027/12/31', 1, step), '2028/1/1');
  assert.equal(fillValue('2027-12-31', 1, step), '2028-01-01');
  assert.equal(inferStep('2027/1/30', '2027/2/1'), 2);
  assert.equal(fillValue(first, 2, 2), '2027/2/5');
  assert.equal(inferStep('2028-03-01', '2028-02-29'), -1);
  assert.equal(fillValue(first, 1, -1), '2027/1/31');
  assert.equal(inferStep('12/31', '1/1', '2026-12-13'), 1);
  assert.equal(fillValue('2/28', 1, 1, '2028-02-28'), '2/29');
  assert.equal(inferStep('2027/2/29'), 0);
  assert.equal(fillValue('2027/2/29', 1, 1), '2027/2/29');
  assert.equal(inferStep(first, '练习02'), 0);
  assert.equal(fillValue(first, 1, 0), first);
});
test('shifting, distributing, rest dates, double days, cumulative and undo across years', () => {
  const entries = Array.from({ length: 6 }, (_, i) =>
    newEntry('阅读' + (i + 1), addDays('2026-12-29', i), 'col-0'),
  );
  const ids = entries.map((e) => e.id);
  const base = { ids, start: '2026-12-30', end: '2027-01-03', capacity: {} };
  const spread = schedule(entries, { ...base, mode: 'spread' });
  assert.deepEqual(
    spread.put.map((e) => e.date),
    ['2026-12-30', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'],
  );
  const custom = schedule(entries, { ...base, mode: 'capacity', capacity: { '2027-01-01': 2 } });
  assert.deepEqual(
    custom.put.slice(2, 4).map((e) => e.date),
    ['2027-01-01', '2027-01-01'],
  );
  assert.throws(() => schedule(entries, { ...base, mode: 'capacity' }), /容量/);
  const cumulative = schedule(entries, {
    ...base,
    mode: 'spread',
    capacity: { '2026-12-31': 0 },
    amount: { prefix: '页', from: 40, to: 100 },
  });
  assert.deepEqual(
    cumulative.put.map((e) => e.title),
    ['页55', '页70', '页85', '页100'],
  );
  const book = { revision: 0, layout: emptyLayout(), entries };
  assert.deepEqual(
    applyPatch(applyPatch(book, cumulative), inverse(book, cumulative)).entries,
    entries,
  );
  entries[1].locked = true;
  entries[2].status = 'skip';
  entries[3].status = 'done';
  const shifted = schedule(entries, { ...base, mode: 'shift' }, entries[4].id);
  assert.deepEqual(
    shifted.put.map((e) => e.date),
    ['2026-12-30', '2027-01-04'],
  );
});
test('planner projects, partial work, timing, automatic reviews and reversible legacy links', async () => {
  const first = (await call(user, 'GET', '/planner')).json();
  assert.equal(first.entries.length, 0);
  const date = dayKey(now);
  const legacy = await task('原任务');
  const project = {
    id: randomUUID(),
    title: '项目甲',
    color: '#b7cdaa',
    wheel: true,
    category: '学习',
  };
  const layout = emptyLayout();
  layout.projects.push(project);
  layout.blocks.push({
    id: randomUUID(),
    project: project.id,
    columns: ['col-0'],
    start: date,
    end: date,
  });
  layout.links.push({ taskId: legacy.id, project: project.id });
  const a = {
    ...newEntry('第一份', date, 'col-0'),
    order: 1,
    rounds: [3, 7, 14].map((days) => ({ days, label: '复习' })),
  };
  const b = { ...newEntry('第二份', date, 'col-0'), order: 2 };
  const write = (revision: number, put: unknown[], remove: string[] = []) =>
    call(user, 'PATCH', '/planner', { revision, patch: { layout, put, remove } });
  const created = await write(0, [a, b]);
  assert.equal(created.statusCode, 200, created.body);
  assert.equal((await write(0, [])).statusCode, 409);
  assert.equal((await call(admin, 'GET', '/planner')).json().entries.length, 0);
  assert.equal((await call(admin, 'POST', '/today/' + b.id + '/continue')).statusCode, 409);
  await select(legacy.id);
  const items = (await call(user, 'GET', '/today')).json().items;
  assert.equal(items.length, 3);
  assert.equal(new Set(items.map((i: any) => i.groupId)).size, 1);
  const drawn = (await draw()).json().item;
  assert.equal(drawn.planId, a.id);
  assert.equal((await write(1, [], [a.id])).statusCode, 409);
  now = new Date(now.getTime() + 70_000);
  await call(user, 'POST', '/today/' + drawn.id + '/return');
  const restart = await draw();
  assert.equal(restart.statusCode, 200);
  now = new Date(now.getTime() + 10_000);
  await call(user, 'POST', '/today/' + drawn.id + '/complete');
  await call(user, 'POST', '/today/' + drawn.id + '/complete');
  const plan = (await call(user, 'GET', '/planner')).json();
  assert.equal(plan.revision, 2);
  assert.deepEqual(
    plan.entries
      .filter((e: any) => e.source === a.id)
      .map((e: any) => e.date)
      .sort(),
    ['2026-10-16', '2026-10-20', '2026-10-27'],
  );
  assert.equal((await write(2, [{ ...b, status: 'done' }])).statusCode, 200);
  const old = (await draw()).json().item;
  assert.equal(old.taskId, legacy.id);
  now = new Date(now.getTime() + 35_000);
  await call(user, 'POST', '/today/' + old.id + '/complete');
  const stats = async () => (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal((await stats()).distribution[0].seconds, 115);
  assert.equal((await stats()).totals.completed, 2);
  assert.equal((await stats()).planning.progress.length, 1);
  layout.links = [];
  await write(3, []);
  assert.equal((await stats()).distribution.length, 2);
  assert.equal((await stats()).totals.seconds, 115);
  now = new Date('2026-10-16T04:01:00+08:00');
  assert.equal((await call(user, 'GET', '/today')).json().items[0].review, true);
  assert.equal((await stats()).totals.completed, 3);
  assert.equal((await stats()).totals.seconds, 115);
});

function framedLayout(date: string, end = date) {
  const layout = emptyLayout();
  const id = randomUUID();
  layout.projects.push({ id, title: '新闻', color: '#538fc3', wheel: true, category: '学习' });
  layout.blocks.push({ id: randomUUID(), project: id, columns: ['col-0'], start: date, end });
  return layout;
}

test('checklist starts the exact eligible item once and uses the wheel timer and completion flow', async () => {
  const date = dayKey(now);
  const layout = framedLayout(date);
  const first = newEntry('第一份', date, 'col-0');
  const second = { ...newEntry('第二份', date, 'col-0'), rounds: [{ days: 3, label: '回顾' }] };
  const excluded = [
    { ...newEntry('不计时', date, 'col-0'), wheel: false },
    { ...newEntry('跳过', date, 'col-0'), status: 'skip' },
    { ...newEntry('完成', date, 'col-0'), status: 'done' },
    newEntry('草稿', date, 'col-1'),
    newEntry('明天', addDays(date, 1), 'col-0'),
  ];
  const saved = await call(user, 'PATCH', '/planner', {
    revision: 0,
    patch: { layout, put: [first, second, ...excluded], remove: [] },
  });
  assert.equal(saved.statusCode, 200, saved.body);
  const start = (planId: string, when = date, account = user) =>
    call(account, 'POST', '/today/start', { date: when, planId });
  for (const e of excluded) assert.equal((await start(e.id)).statusCode, 409);
  assert.equal((await start(second.id, date, admin)).statusCode, 409);
  assert.equal((await start(second.id, previousDay(date))).statusCode, 409);
  assert.equal((await call(user, 'POST', '/today/' + second.id + '/continue')).statusCode, 409);
  const results = await Promise.all([start(second.id), start(second.id)]);
  for (const r of results) assert.equal(r.statusCode, 200, r.body);
  const current = results[0].json().items.find((i: { status: string }) => i.status === 'RUNNING');
  assert.equal(current.planId, second.id);
  assert.equal(await db.segment.count({ where: { itemId: current.id } }), 1);
  assert.equal((await draw()).statusCode, 409);
  assert.equal((await start(first.id)).statusCode, 409);
  now = new Date(now.getTime() + 73000);
  await call(user, 'POST', '/today/' + current.id + '/pause');
  assert.equal((await start(first.id)).statusCode, 409);
  now = new Date(now.getTime() + 60000);
  await call(user, 'POST', '/today/' + current.id + '/resume');
  now = new Date(now.getTime() + 2000);
  await call(user, 'POST', '/today/' + current.id + '/complete');
  assert.equal((await start(second.id)).statusCode, 409);
  const book: Book = (await call(user, 'GET', '/planner')).json();
  assert.equal(book.entries.find((e) => e.id === second.id)?.status, 'done');
  assert.equal(book.entries.find((e) => e.source === second.id)?.date, addDays(date, 3));
  assert.equal((await call(user, 'GET', '/stats?year=2026')).json().totals.seconds, 75);
  assert.equal((await call(user, 'POST', '/today/' + first.id + '/continue')).statusCode, 200);
});

test('removed wheel items cannot start or resume and time is preserved when eligibility changes', async () => {
  const date = dayKey(now);
  const legacy = await task('关联长期任务');
  let layout = framedLayout(date);
  layout.columns[0].subject = '数学';
  layout.links.push({ taskId: legacy.id, project: layout.projects[0].id });
  const entry = newEntry('练习', date, 'col-0');
  const write = async (revision: number) => {
    const r = await call(user, 'PATCH', '/planner', {
      revision,
      patch: { layout, put: revision ? [] : [entry], remove: [] },
    });
    assert.equal(r.statusCode, 200, r.body);
  };
  const start = (target: { taskId: string } | { planId: string }) =>
    call(user, 'POST', '/today/start', { date, ...target });
  await write(0);
  const manual = { taskId: legacy.id },
    plan = { planId: entry.id };
  assert.equal((await start(manual)).statusCode, 409);
  await select(legacy.id);
  const r = await start(manual);
  assert.equal(r.statusCode, 200, r.body);
  const manualId = r.json().items.find((i: { taskId: string }) => i.taskId === legacy.id).id;
  now = new Date(now.getTime() + 44000);
  layout = setSubjectWheel(layout, '数学', false);
  await write(1);
  assert.equal((await start(manual)).statusCode, 409);
  assert.equal((await start(plan)).statusCode, 409);
  assert.equal((await call(user, 'POST', '/today/' + manualId + '/resume')).statusCode, 409);
  now = new Date(now.getTime() + 30000);
  layout = setSubjectWheel(layout, '数学', true);
  await write(2);
  const id = (await start(plan)).json().items[0].id;
  now = new Date(now.getTime() + 27000);
  await call(user, 'POST', '/today/' + id + '/pause');
  layout.projects[0].wheel = false;
  await write(3);
  assert.equal((await start(plan)).statusCode, 409);
  assert.equal((await call(user, 'POST', '/today/' + id + '/resume')).statusCode, 409);
  assert.equal((await draw()).statusCode, 409);
  assert.equal(await db.segment.count({ where: { endedAt: null } }), 0);
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.seconds, 71);
  assert.equal(stats.totals.completed, 0);
});

test('manual marks settle exactly once at 04:00, without creating a timer', async () => {
  const layout = framedLayout(dayKey(now));
  const entry = { ...newEntry('只用颜色', dayKey(now), 'col-0'), wheel: false };
  const write = (revision: number, status: string) =>
    call(user, 'PATCH', '/planner', {
      revision,
      patch: {
        layout: revision === 0 ? layout : undefined,
        put: [{ ...entry, status }],
        remove: [],
      },
    });
  const stats = async () => (await call(user, 'GET', '/stats?year=2026')).json();
  for (const [i, status] of ['done', 'todo', 'skip', 'done'].entries())
    assert.equal((await write(i, status)).statusCode, 200);
  assert.equal(await db.dailyItem.count(), 0);
  now = new Date('2026-10-14T03:59:59+08:00');
  assert.equal((await stats()).totals.completed, 0);
  assert.deepEqual((await stats()).planning.progress, []);
  now = new Date('2026-10-14T04:00:00+08:00');
  assert.equal((await write(4, 'todo')).statusCode, 200);
  const settled = await stats();
  assert.equal(settled.totals.completed, 1);
  assert.equal(settled.totals.seconds, 0);
  assert.equal(settled.planning.progress[0].status, 'done');
  assert.equal((await stats()).totals.completed, 1);
});

test('linked schedules follow edits without duplicating completed rounds', async () => {
  const date = dayKey(now),
    layout = framedLayout(date),
    table = randomUUID(),
    project = layout.projects[0].id;
  const rounds = [1, 3, 7, 14].map((days) => ({ days, label: '回顾' + days }));
  layout.tables.push({ id: table, title: '周期回顾', project, note: '', kind: 'linked', rounds });
  const root = { ...newEntry('第一次学习', date, 'col-0'), rounds, table, project, status: 'done' };
  const write = async (revision: number, put: unknown[], remove: string[] = []) => {
    const res = await call(user, 'PATCH', '/planner', {
      revision,
      patch: { layout: revision === 0 ? layout : undefined, put, remove },
    });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().patch.put;
  };
  const [, first, ...rest] = await write(0, [root]);
  assert.equal(rest.length, 3);
  assert.equal(first.date, '2026-10-14');
  await write(1, [{ ...first, status: 'done' }]);
  await write(
    2,
    [{ ...root, status: 'todo' }],
    rest.map((r) => r.id),
  );
  const added = await write(3, [root]);
  assert.equal(added.length, 4);
  const renamed = await write(4, [{ ...root, title: '更新后' }]);
  assert.equal(renamed.length, 5);
  assert.ok(renamed.every((r: { title: string }) => r.title.endsWith('更新后')));
  const all = (await call(user, 'GET', '/planner')).json().entries;
  assert.equal(all.length, 5);
  assert.equal(all.find((r: { id: string }) => r.id === first.id).status, 'done');
  assert.equal(await db.segment.count(), 0);
});

test('archive only one column, preserve reviews and history, and restore pending work', async () => {
  const date = dayKey(now);
  const layout = framedLayout(date, addDays(date, 1));
  const col = layout.columns[0];
  col.subject = '日语';
  col.title = '读新闻';
  layout.columns[1].subject = '日语';
  layout.columns[1].title = '听力';
  const rounds = [{ days: 1, label: '复习' }];
  const table = randomUUID();
  const project = layout.projects[0].id;
  layout.tables.push({ id: table, title: '阅读回顾', project, kind: 'linked', note: '', rounds });
  const first = { ...newEntry('第一篇', date, col.id), rounds, table, project, order: 0 };
  // Both tasks explicitly belong to the same frame, so draw order is deterministic.
  const second = { ...newEntry('第二篇', date, col.id), project, order: 1 };
  const later = newEntry('第三篇', addDays(date, 1), col.id);
  const marked = { ...newEntry('手动完成', date, col.id), status: 'done' };
  const write = (revision: number, put: unknown[] = []) =>
    call(user, 'PATCH', '/planner', { revision, patch: { layout, put, remove: [] } });
  const today = async () => (await call(user, 'GET', '/today')).json();
  assert.equal((await write(0, [first, second, later, marked])).statusCode, 200);
  const drawn = (await draw()).json().item;
  assert.equal(drawn.planId, first.id);
  col.archivedOn = date;
  assert.equal((await write(1)).statusCode, 409);
  now = new Date(now.getTime() + 90000);
  await call(user, 'POST', '/today/' + drawn.id + '/complete');
  assert.equal((await write(2)).statusCode, 200);
  const items = (await today()).items;
  assert.equal(items.length, 1);
  assert.equal(items[0].groupTitle, '日语-读新闻-新闻');
  assert.equal(items[0].status, 'COMPLETED');
  assert.equal((await write(3, [{ ...second, title: '覆盖' }])).statusCode, 409);
  now = nextDayStart(date);
  const pending = (await today()).items;
  assert.equal(pending.length, 1);
  assert.equal(pending[0].review, true);
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.seconds, 90);
  assert.equal(stats.totals.completed, 2);
  delete col.archivedOn;
  assert.equal((await write(3)).statusCode, 200);
  assert.equal((await today()).items.length, 2);
  const saved = (await call(user, 'GET', '/planner')).json();
  assert.equal(saved.entries.length, 5);
  assert.equal(saved.entries.find((e: { id: string }) => e.id === second.id).title, '第二篇');
});

test('project ranges link new work, protect neighbours and leave undated drafts out of daily work', async () => {
  const date = dayKey(now),
    layout = emptyLayout(),
    project = randomUUID(),
    table = randomUUID();
  const rounds = [{ label: '回看', days: 1 }];
  layout.projects.push({
    id: project,
    title: '读新闻',
    category: '学习',
    color: '#537fc3',
    wheel: true,
  });
  layout.tables.push({ id: table, title: '回顾', kind: 'linked', note: '', project, rounds });
  const block = {
    id: randomUUID(),
    project,
    start: date,
    end: addDays(date, 3),
    columns: ['col-0', 'col-1'],
    table,
  };
  layout.blocks.push(block);
  layout.upcoming.push({
    id: randomUUID(),
    after: date,
    cells: [{ column: 'col-0', title: '待排', items: ['不要计时'] }],
  });
  const get = async (): Promise<Book> => (await call(user, 'GET', '/planner')).json();
  const today = async () => (await call(user, 'GET', '/today')).json().items;
  const write = async (revision: number, patch: Patch, status = 200) => {
    const res = await call(user, 'PATCH', '/planner', { revision, patch });
    assert.equal(res.statusCode, status, res.body);
  };
  await write(0, { layout, put: [], remove: [] });
  assert.equal((await today()).length, 0);
  const task = newEntry('新闻01', date, 'col-1');
  await write(1, { put: [task], remove: [] });
  const book = await get(),
    root = book.entries[0];
  assert.equal(root.block, block.id);
  assert.equal(root.table, table);
  assert.equal(root.project, project);
  assert.deepEqual(root.rounds, rounds);
  assert.equal((await today())[0].groupTitle, '任务 1-读新闻');
  await write(
    2,
    { layout: { ...layout, blocks: [block, { ...block, id: randomUUID() }] }, put: [], remove: [] },
    409,
  );
  const moved = followMoves(
    book,
    { put: [{ ...root, date: addDays(date, 2) }], remove: [] },
    block.id,
  );
  assert.equal(moved.layout?.blocks[0].end, addDays(date, 5));
  await write(2, moved);
  assert.equal((await today()).length, 0);
  await write(3, inverse(book, moved));
  assert.equal((await today()).length, 1);
  await write(4, { put: [{ ...root, status: 'done' }], remove: [] });
  const completed = await get();
  assert.equal(completed.entries.length, 2);
  const child = completed.entries.find((e) => e.source === task.id)!;
  assert.equal(child.date, addDays(date, 1));
  assert.equal(child.block, undefined);
  assert.equal(child.project, project);
  const shrunk = reshape(completed, { ...block, columns: ['col-0'] });
  assert.equal(shrunk.put[0].block, undefined);
  assert.equal(shrunk.put[0].table, table);
  await write(5, shrunk);
  await write(6, inverse(completed, shrunk));
  await write(7, {
    layout: { ...layout, blocks: [{ ...block, archivedOn: date }] },
    put: [],
    remove: [],
  });
  now = nextDayStart(date);
  const remaining = await today();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].review, true);
  assert.equal((await get()).layout.upcoming[0].cells[0].title, '待排');
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.seconds, 0);
  assert.equal(stats.totals.completed, 1);
});

test('removing a review table from an archived project keeps annual tasks, including on undo', async () => {
  const date = dayKey(now);
  const layout = emptyLayout();
  const project = randomUUID(),
    table = randomUUID(),
    block = randomUUID();
  const rounds = [{ days: 3, label: '复习' }];
  Object.assign(layout.columns[0], { subject: '408', title: '王道课程' });
  layout.projects.push({
    id: project,
    title: '计算机网络',
    wheel: true,
    color: '#537fc3',
    category: '学习',
  });
  layout.tables.push({ id: table, title: '错题', kind: 'linked', project, note: '', rounds });
  layout.blocks.push({ id: block, project, table, columns: ['col-0'], start: date, end: date });
  const root = newEntry('第一章', date, 'col-0');
  const unframed = newEntry('临时阅读', date, 'col-1');
  const get = async (): Promise<Book> => (await call(user, 'GET', '/planner')).json();
  async function write(revision: number, patch: Patch) {
    const res = await call(user, 'PATCH', '/planner', { revision, patch });
    assert.equal(res.statusCode, 200, res.body);
  }
  await write(0, { layout, put: [root, unframed], remove: [] });
  const items = (await call(user, 'GET', '/today')).json().items;
  assert.equal(
    items.find((i: { planId: string }) => i.planId === root.id).groupTitle,
    '408-王道课程-计算机网络',
  );
  assert.ok(!items.some((i: { planId: string }) => i.planId === unframed.id));
  const saved = (await get()).entries.find((e) => e.id === root.id)!;
  await write(1, { put: [{ ...saved, status: 'done' }], remove: [] });
  layout.blocks[0].archivedOn = date;
  await write(2, { layout, put: [], remove: [] });
  const before = await get();
  const { removeReviews } = await import('../src/planner/changes.js');
  const patch = removeReviews(before, layout.tables);
  await write(3, patch);
  const after = await get();
  assert.equal(after.entries.length, 2);
  assert.equal(after.layout.blocks[0].table, undefined);
  assert.equal(after.entries.find((e) => e.id === root.id)!.status, 'done');
  assert.equal(after.layout.tables.length, 0);
  await write(4, inverse(before, patch));
  assert.equal((await get()).entries.length, 3);
});

test('column migration preserves inherited task membership without applying it to new entries', async () => {
  const { readFileSync } = await import('node:fs');
  const layout = emptyLayout();
  const old = randomUUID(),
    explicit = randomUUID(),
    date = dayKey(now);
  layout.projects.push(
    ...[old, explicit].map((id) => ({
      id,
      title: '旧项目',
      category: '学习',
      color: '#537fc3',
      wheel: true,
    })),
  );
  Object.assign(layout.columns[0], { project: old });
  await db.planner.create({ data: { userId: user.id, layout } });
  const a = newEntry('继承', date, 'col-0'),
    b = { ...newEntry('显式指定', date, 'col-0'), project: explicit };
  await db.planEntry.createMany({
    data: [a, b].map((e) => ({ userId: user.id, id: e.id, date, content: e })),
  });
  const sql = readFileSync(
    new URL('../prisma/migrations/202612130004_column_categories/migration.sql', import.meta.url),
    'utf8',
  );
  const commands = sql
    .slice(sql.indexOf('BEGIN;') + 6, sql.indexOf('COMMIT;'))
    .split(';')
    .map((s) => s.trim())
    .filter(Boolean);
  await db.$transaction(commands.map((cmd) => db.$executeRawUnsafe(cmd)));
  const after = (await call(user, 'GET', '/planner')).json() as Book;
  assert.equal(after.revision, 1);
  assert.equal('project' in after.layout.columns[0], false);
  assert.equal(after.entries.find((e) => e.id === a.id)?.project, old);
  assert.equal(after.entries.find((e) => e.id === b.id)?.project, explicit);
  assert.deepEqual(
    after.layout.columns.map((c) => c.id),
    layout.columns.map((c) => c.id),
  );
  const c = newEntry('新任务', date, 'col-0');
  assert.equal(
    (await call(user, 'PATCH', '/planner', { revision: 1, patch: { put: [c], remove: [] } }))
      .statusCode,
    200,
  );
  const items = (await call(user, 'GET', '/today')).json().items;
  assert.deepEqual(items, []);
});

test('independent reviews share a type column, keep their own stable project IDs and follow renames', async () => {
  const { annualView } = await import('../server/planning.js');
  const layout = emptyLayout(),
    date = dayKey(now);
  Object.assign(layout.columns[0], { subject: '408', title: '作业' });
  Object.assign(layout.columns[1], { subject: '408', title: '课程' });
  const projects = ['数据结构课本', '计网'].map((title) => ({
    id: randomUUID(),
    subject: '408',
    taskType: '作业',
    title,
    category: '学习',
    color: '#537fc3',
    wheel: true,
  }));
  layout.projects = projects;
  layout.tables = [0, 0, 1].map((i, n) => ({
    id: randomUUID(),
    kind: 'standalone',
    title: '明细' + n,
    note: '',
    project: projects[i].id,
  }));
  const put = layout.tables.map((t, n) => ({
    ...newEntry('P' + n, date, t.id),
    table: t.id,
    project: t.project,
  }));
  const write = async (revision: number, patch: Patch) => {
    const r = await call(user, 'PATCH', '/planner', { revision, patch });
    assert.equal(r.statusCode, 200, r.body);
    return (await call(user, 'GET', '/planner')).json() as Book;
  };
  const book = await write(0, { layout, put, remove: [] });
  const { columns, links } = annualView(book.layout, book.entries);
  assert.equal(columns.length, 6);
  assert.equal(columns[1].type, 'review');
  assert.equal(columns[2].title, '课程');
  assert.deepEqual(
    links
      .get(date + ':' + columns[1].id)
      ?.map((x) => x.title)
      .sort(),
    projects.map((x) => x.title).sort(),
  );
  const mixed = annualView(layout, [
    { ...put[0], status: 'done' },
    put[1],
    { ...put[2], status: 'skip' },
  ]);
  assert.deepEqual(
    mixed.links.get(date + ':' + columns[1].id)?.map((x) => x.hasTodo),
    [true, false],
  );
  const today = async () => (await call(user, 'GET', '/today')).json().items;
  assert.equal((await today()).length, 3);
  const { item, today: wheel } = (await draw()).json();
  const drawn = wheel.items.find((i: { id: string }) => i.id === item.id);
  const project = projects.find((p) => p.id === drawn.groupId)!;
  assert.equal(drawn.groupTitle, '408-作业-' + project.title);
  now = new Date(now.getTime() + 72000);
  await call(user, 'POST', '/today/' + drawn.id + '/complete');
  now = nextDayStart(date);
  await today();
  const settled: Book = (await call(user, 'GET', '/planner')).json();
  settled.layout.columns[0].title = '课后习题';
  const renamed = await write(settled.revision, { layout: settled.layout, put: [], remove: [] });
  assert.equal(annualView(renamed.layout, renamed.entries).columns[1].title, '课后习题');
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.distribution[0].title, '408-课后习题-' + project.title);
  assert.equal(stats.distribution[0].seconds, 72);
  assert.equal(
    stats.planning.progress.find((r: { id: string }) => r.id === drawn.planId).project,
    '408-课后习题-' + project.title,
  );
  renamed.layout.columns.shift();
  const kept = await write(renamed.revision, { layout: renamed.layout, put: [], remove: [] });
  const after = annualView(kept.layout, kept.entries);
  assert.equal(after.columns[1].type, 'review');
  assert.equal(after.columns[1].title, '课后习题');
  assert.equal(kept.entries.length, 3);
});

test('unframed notes stay drafts even when marked, archived or explicitly enabled for the wheel', async () => {
  const date = dayKey(now);
  const layout = emptyLayout();
  const a = { ...newEntry('待安排', date, 'col-0'), wheel: true };
  const b = { ...newEntry('标过色', date, 'col-0'), status: 'done' as const };
  const c = { ...newEntry('以后再定', date, 'col-1'), status: 'done' as const };
  const write = async (revision: number, put: Book['entries']) => {
    const r = await call(user, 'PATCH', '/planner', {
      revision,
      patch: { layout, put, remove: [] },
    });
    assert.equal(r.statusCode, 200, r.body);
  };
  await write(0, [a, b, c]);
  assert.equal(inWheel(layout, a), false);
  assert.equal((await draw()).statusCode, 409);
  layout.columns[1].archivedOn = date;
  await write(1, []);
  now = nextDayStart(date);
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.completed, 0);
  assert.deepEqual(stats.planning.progress, []);
  assert.equal((await call(user, 'GET', '/planner')).json().entries.length, 3);
});

test('a subject vetoes project and task opt-ins, standalone reviews and linked library tasks without changing saved preferences', async () => {
  const date = dayKey(now);
  let layout = framedLayout(date);
  const project = layout.projects[0];
  layout.columns[0].subject = '娱乐';
  const legacy = await task('旧任务');
  layout.links.push({ taskId: legacy.id, project: project.id });
  layout.projects.push({
    ...project,
    id: 'side',
    title: '电影',
    subject: '娱乐',
    taskType: '观影',
  });
  layout.tables.push({
    id: 'sheet',
    project: 'side',
    title: '电影表',
    kind: 'standalone',
    note: '',
  });
  const a = { ...newEntry('游戏', date, 'col-0'), wheel: true };
  const optOut = { ...newEntry('单独关闭', date, 'col-0'), wheel: false };
  const b = { ...newEntry('电影', date, 'sheet'), project: 'side', table: 'sheet' };
  const child = {
    ...newEntry('复习', date, 'sheet'),
    project: 'side',
    table: 'sheet',
    source: b.id,
    wheel: true,
  };
  const write = async (revision: number, put: Book['entries'] = []) => {
    const r = await call(user, 'PATCH', '/planner', {
      revision,
      patch: { layout, put, remove: [] },
    });
    assert.equal(r.statusCode, 200, r.body);
    layout = r.json().patch.layout;
  };
  const today = async () => (await call(user, 'GET', '/today')).json();
  await write(0, [a, optOut, b, child]);
  assert.equal(isWork(layout, b), true);
  assert.deepEqual((await today()).items, []);
  assert.equal((await draw()).statusCode, 409);
  layout = setSubjectWheel(layout, '娱乐', true);
  await write(1);
  await select(legacy.id);
  assert.equal((await today()).items.length, 4);
  layout = setSubjectWheel(layout, '娱乐', false);
  await write(2);
  assert.equal((await draw()).statusCode, 409);
  assert.equal(
    (await call(user, 'PUT', '/today/selection', { taskId: legacy.id, selected: true })).statusCode,
    409,
  );
  assert.equal(
    (
      await call(user, 'PUT', '/today/selection/batch', {
        date,
        changes: [{ taskId: legacy.id, selected: true }],
      })
    ).statusCode,
    409,
  );
  assert.deepEqual((await today()).items, []);
  assert.equal(layout.projects[0].wheel, true);
  layout = setSubjectWheel(layout, '娱乐', true);
  await write(3);
  assert.deepEqual(
    (await today()).items.map((e: { planId: string }) => e.planId).sort(),
    [a.id, b.id, child.id].sort(),
  );
  layout = setSubjectWheel(layout, '娱乐', false);
  await write(4, [{ ...a, status: 'done' }]);
  now = nextDayStart(date);
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.completed, 1);
  assert.equal(stats.planning.progress.length, 4);
});

test('archiving reviews ends timers and pending rounds but keeps the linked annual task and history', async () => {
  const date = dayKey(now);
  const tomorrow = addDays(date, 1);
  const layout = framedLayout(date, tomorrow);
  const project = layout.projects[0].id;
  const rounds = [{ days: 1, label: '回顾' }];
  const linked = randomUUID(),
    standalone = randomUUID();
  layout.tables.push(
    { id: linked, project, title: '新闻', kind: 'linked', rounds, note: '备注' },
    { id: standalone, project, title: '作业', kind: 'standalone', note: '' },
  );
  layout.blocks[0].table = linked;
  const first = { ...newEntry('第一篇', date, 'col-0'), status: 'done' };
  const original = newEntry('第二篇', tomorrow, 'col-0');
  const homework = { ...newEntry('练习', tomorrow, standalone), table: standalone, project };
  const get = async () => (await call(user, 'GET', '/planner')).json() as Book;
  const today = async () => (await call(user, 'GET', '/today')).json().items;
  async function write(revision: number, put: unknown[] = []) {
    const r = await call(user, 'PATCH', '/planner', {
      revision,
      patch: { layout, put, remove: [] },
    });
    assert.equal(r.statusCode, 200, r.body);
    return r.json();
  }
  await write(0, [first, original, homework]);
  now = nextDayStart(date);
  const initial = await get();
  const round = initial.entries.find((e) => e.source === first.id)!;
  assert.equal(round.date, tomorrow);
  assert.equal((await today()).length, 3);
  const start = () => call(user, 'POST', '/today/start', { date: tomorrow, planId: round.id });
  assert.equal((await start()).statusCode, 200);
  now = new Date(now.getTime() + 75000);
  layout.tables[0].archivedOn = tomorrow;
  assert.equal((await write(1)).timerStopped, true);
  assert.equal((await start()).statusCode, 409);
  assert.equal((await today()).length, 2);
  layout.tables[1].archivedOn = tomorrow;
  await write(2);
  assert.equal((await today()).length, 1);
  assert.equal((await today())[0].planId, original.id);
  const parent = initial.entries.find((e) => e.id === original.id)!;
  const extra = { ...newEntry('第三篇', tomorrow, 'col-0'), table: linked, rounds, project };
  await write(3, [{ ...parent, status: 'done' }, extra]);
  const ended = await get();
  assert.equal(ended.entries.find((e) => e.id === extra.id)?.table, undefined);
  assert.equal(
    ended.entries.some((e) => e.source === original.id),
    false,
  );
  assert.equal(ended.entries.find((e) => e.id === round.id)?.status, 'todo');
  now = nextDayStart(tomorrow);
  assert.deepEqual(await today(), []);
  const stats = (await call(user, 'GET', '/stats?year=2026')).json();
  assert.equal(stats.totals.seconds, 75);
  assert.equal(
    stats.planning.progress.find((r: { id: string }) => r.id === round.id).archived,
    true,
  );
  delete layout.tables[0].archivedOn;
  await write(4);
  const restored = await get();
  assert.equal(isWork(restored.layout, round), true);
  assert.equal(isWork(restored.layout, homework), false);
  assert.equal(restored.layout.tables[0].note, '备注');
});

test('editing linked columns keeps identities, marked history and moved dates, including undo', async () => {
  const { editReviewTable } = await import('../src/planner/reviewColumns.js');
  const date = dayKey(now);
  const layout = framedLayout(date);
  const project = layout.projects[0].id;
  const rounds = [1, 3, 7].map((days) => ({ days, label: '复习' + days }));
  layout.tables.push({
    id: 'review',
    kind: 'linked',
    title: '新闻',
    project,
    note: '要点',
    rounds,
  });
  layout.blocks[0].table = 'review';
  const load = async () => (await call(user, 'GET', '/planner')).json() as Book;
  async function write(revision: number, patch: Patch) {
    const res = await call(user, 'PATCH', '/planner', { revision, patch });
    assert.equal(res.statusCode, 200, res.body);
    return res.json().patch as Patch;
  }
  const root = { ...newEntry('周刊', date, 'col-0'), status: 'done' as const };
  const later = newEntry('晨报', date, 'col-0');
  await write(0, { layout, put: [root, later], remove: [] });
  const current = await load();
  const child = (n: number) => current.entries.find((e) => e.roundDay === n)!;
  await write(1, {
    put: [
      { ...child(3), status: 'done' },
      { ...child(7), date: addDays(date, 10) },
    ],
    remove: [],
  });
  const before = await load();
  const edit = editReviewTable(before, before.layout.tables[0], '日报', '精读', [
    { from: 1, days: 2, label: '听写' },
    { from: 7, days: 8, label: '复述' },
    { days: 14, label: '查漏' },
  ]);
  const applied = await write(2, edit);
  const after = await load();
  const find = (id: string) => after.entries.find((e) => e.id === id)!;
  assert.equal(find(child(1).id).title, '听写 · 周刊');
  assert.equal(find(child(1).id).date, addDays(date, 2));
  assert.equal(find(child(7).id).date, addDays(date, 10));
  assert.equal(find(child(7).id).roundDay, 8);
  assert.equal(find(child(3).id).retired, true);
  assert.equal(find(child(3).id).status, 'done');
  assert.equal(isWork(after.layout, find(child(3).id)), false);
  assert.equal(after.entries.filter((e) => e.roundDay === 14).length, 1);
  assert.equal(after.layout.tables[0].note, '要点');
  assert.deepEqual(find(later.id).rounds, after.layout.tables[0].rounds);
  assert.equal(
    after.entries.some((e) => e.source === later.id),
    false,
  );
  await write(3, inverse(before, applied));
  assert.deepEqual(
    (await load()).entries.sort((a, b) => a.id.localeCompare(b.id)),
    before.entries.sort((a, b) => a.id.localeCompare(b.id)),
  );
  const clear = editReviewTable(before, before.layout.tables[0], '新闻', '首次学习', []);
  await write(4, clear);
  const cleared = await load();
  assert.equal(cleared.entries.filter((e) => e.source && !e.retired).length, 0);
  assert.equal(cleared.entries.find((e) => e.id === root.id)?.table, 'review');
  await write(
    5,
    editReviewTable(cleared, cleared.layout.tables[0], '新闻', '首次学习', [
      { days: 3, label: '再读' },
    ]),
  );
  const added = await load();
  assert.equal(added.entries.filter((e) => e.source && !e.retired).length, 1);
  assert.equal(added.entries.filter((e) => e.retired).length, 1);
  const fresh = newEntry('下一篇', date, 'col-0');
  await write(6, { put: [fresh], remove: [] });
  assert.deepEqual((await load()).entries.find((e) => e.id === fresh.id)?.rounds, [
    { days: 3, label: '再读' },
  ]);
});
