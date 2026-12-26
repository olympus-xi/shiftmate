'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const cloud = require('../cloud.js');

const URL = 'https://aqxzfppbbojgoozrcqya.supabase.co';
const KEY = 'sb_publishable_test_key';

function setupStorage() {
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
    removeItem: (k) => store.delete(k)
  };
  return store;
}

function setupFetch(handler) {
  const calls = [];
  globalThis.fetch = async function (url, options) {
    calls.push({ url: String(url), options: options || {} });
    return handler(String(url), options || {});
  };
  return calls;
}

function jsonResponse(body, status) {
  return {
    ok: (status || 200) >= 200 && (status || 200) < 300,
    status: status || 200,
    json: async () => body,
    text: async () => JSON.stringify(body)
  };
}

test('signIn เรียก Auth password grant พร้อม apikey และบันทึก session', async () => {
  const store = setupStorage();
  const calls = setupFetch(() => jsonResponse({
    access_token: 'tok_1', refresh_token: 'ref_1', expires_in: 3600, expires_at: 9999999999
  }));
  globalThis.SHIFTMATE_CONFIG = { supabaseUrl: URL, supabasePublishableKey: KEY };

  const session = await cloud.signIn({ email: 'me@example.com', password: 'pass123' });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, URL + '/auth/v1/token?grant_type=password');
  assert.equal(calls[0].options.headers.apikey, KEY);
  assert.equal(calls[0].options.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].options.body), { email: 'me@example.com', password: 'pass123' });
  assert.equal(session.access_token, 'tok_1');
  assert.equal(JSON.parse(store.get('wk_supabase_session')).access_token, 'tok_1');
  assert.equal(cloud.isSignedIn(), true);
});

test('getSession รีเฟรช token อัตโนมัติเมื่อใกล้หมดอายุ', async () => {
  const store = setupStorage();
  const old = {
    access_token: 'old', refresh_token: 'ref_1',
    expires_at: Math.floor(Date.now() / 1000) - 10
  };
  store.set('wk_supabase_session', JSON.stringify(old));
  const calls = setupFetch(() => jsonResponse({
    access_token: 'new_tok', refresh_token: 'ref_2', expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600
  }));
  globalThis.SHIFTMATE_CONFIG = { supabaseUrl: URL, supabasePublishableKey: KEY };

  const session = await cloud.getSession();

  assert.equal(calls[0].url, URL + '/auth/v1/token?grant_type=refresh_token');
  assert.deepEqual(JSON.parse(calls[0].options.body), { refresh_token: 'ref_1' });
  assert.equal(session.access_token, 'new_tok');
  assert.equal(JSON.parse(store.get('wk_supabase_session')).access_token, 'new_tok');
});

test('loadSnapshot เรียก RPC พร้อม Bearer token และแปลงผลลัพธ์', async () => {
  const store = setupStorage();
  store.set('wk_supabase_session', JSON.stringify({
    access_token: 'tok_ok', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600
  }));
  const calls = setupFetch(() => jsonResponse({
    employees: [{ id: 'e1', code: '', fullname: 'ฉัน', position: '', phone: '' }],
    shifts: [], schedule: {}, ownerId: 'e1'
  }));
  globalThis.SHIFTMATE_CONFIG = { supabaseUrl: URL, supabasePublishableKey: KEY };

  const snapshot = await cloud.loadSnapshot();

  assert.equal(calls[0].url, URL + '/rest/v1/rpc/shiftmate_load_snapshot');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer tok_ok');
  assert.equal(calls[0].options.headers.apikey, KEY);
  assert.equal(snapshot.ownerId, 'e1');
  assert.equal(snapshot.employees[0].fullname, 'ฉัน');
});

test('saveSnapshot ส่ง p_schedule แบบ nested ให้ RPC ตาม schema', async () => {
  const store = setupStorage();
  store.set('wk_supabase_session', JSON.stringify({
    access_token: 'tok_ok', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600
  }));
  const calls = setupFetch((url) => jsonResponse(
    url.endsWith('shiftmate_save_snapshot')
      ? { employees: [], shifts: [], schedule: {}, ownerId: '' }
      : {}
  ));
  globalThis.SHIFTMATE_CONFIG = { supabaseUrl: URL, supabasePublishableKey: KEY };

  await cloud.saveSnapshot({
    employees: [{ id: 'e1', fullname: 'ฉัน' }],
    shifts: [{ id: 's1', code: 'M', startTime: '07:00', overnight: false, active: true }],
    schedule: { '2026-12-23': { e1: { shiftId: 's1', ot: true } } },
    ownerId: 'e1'
  });

  assert.equal(calls[0].url, URL + '/rest/v1/rpc/shiftmate_save_snapshot');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer tok_ok');
  const body = JSON.parse(calls[0].options.body);
  assert.equal(body.p_owner_id, 'e1');
  assert.equal(body.p_employees[0].fullname, 'ฉัน');
  assert.equal(body.p_shifts[0].start_time, '07:00');
  assert.deepEqual(body.p_schedule, {
    '2026-12-23': { e1: { shiftId: 's1', ot: true } }
  });
});

test('RPC ตอบ 401 โยนข้อความภาษาไทยและไม่ลบ session ทิ้ง', async () => {
  const store = setupStorage();
  store.set('wk_supabase_session', JSON.stringify({
    access_token: 'bad', refresh_token: 'r', expires_at: Math.floor(Date.now() / 1000) + 3600
  }));
  setupFetch(() => jsonResponse({ message: 'JWT expired' }, 401));
  globalThis.SHIFTMATE_CONFIG = { supabaseUrl: URL, supabasePublishableKey: KEY };

  await assert.rejects(
    () => cloud.loadSnapshot(),
    (e) => /เข้าสู่ระบบ|ล็อกอิน|ไม่สำเร็จ/.test(e.message) && e.isAuthError === true
  );
  assert.ok(store.get('wk_supabase_session'), 'ต้องคง session ไว้ไม่ให้ข้อมูลหาย');
});

test('รีเฟรช token ไม่สำเร็จ (400 validation_failed) ต้องถือเป็น auth error', async () => {
  const store = setupStorage();
  store.set('wk_supabase_session', JSON.stringify({
    access_token: 'expired', refresh_token: 'bad_refresh',
    expires_at: Math.floor(Date.now() / 1000) - 10
  }));
  setupFetch(() => jsonResponse({
    code: 400, error_code: 'validation_failed', msg: 'Refresh token is not valid'
  }, 400));
  globalThis.SHIFTMATE_CONFIG = { supabaseUrl: URL, supabasePublishableKey: KEY };

  await assert.rejects(
    () => cloud.loadSnapshot(),
    (e) => /เข้าสู่ระบบใหม่|ล็อกอินใหม่/.test(e.message) && e.isAuthError === true
  );
});
