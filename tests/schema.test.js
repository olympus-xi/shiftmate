'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SQL_PATH = path.join(__dirname, '..', 'supabase', 'schema.sql');
const sql = fs.existsSync(SQL_PATH) ? fs.readFileSync(SQL_PATH, 'utf8') : '';
const compact = sql.replace(/\s+/g, ' ').toLowerCase();

test('schema สร้างตารางทั้ง 4 ด้วย if not exists', () => {
  for (const table of ['employees', 'shifts', 'schedule', 'app_meta']) {
    assert.match(compact, new RegExp(`create table if not exists public\\.${table}\\b`), table);
  }
});

test('schema เปิด RLS และตั้ง policy ด้วย owner_id = auth.uid() ครบทุกตาราง', () => {
  for (const table of ['employees', 'shifts', 'schedule', 'app_meta']) {
    assert.match(compact, new RegExp(`alter table public\\.${table} enable row level security`), table);
    assert.match(compact, new RegExp(`drop policy if exists .* on public\\.${table}`), table);
    assert.match(compact, new RegExp(`create policy .* on public\\.${table} for all to authenticated using \\(owner_id = auth\\.uid\\(\\)\\) with check \\(owner_id = auth\\.uid\\(\\)\\)`), table);
  }
});

test('schema สร้างฟังก์ชัน RPC ทั้ง 2 ตัวแบบ create or replace และ security invoker', () => {
  assert.match(compact, /create or replace function public\.shiftmate_load_snapshot\(\) returns jsonb/);
  assert.match(compact, /create or replace function public\.shiftmate_save_snapshot\( ?p_employees jsonb, p_shifts jsonb, p_schedule jsonb, p_owner_id text ?\) returns jsonb/);
  assert.equal((compact.match(/security invoker/g) || []).length, 2);
});

test('schema seed ผลัดเริ่มต้น 8 รายการเฉพาะตารางว่าง', () => {
  assert.match(compact, /where not exists \(select 1 from public\.shifts\)/);
  for (const code of ['M', 'A', 'N', 'T08', 'T10', 'T13', 'MGR', 'OFF']) {
    assert.match(sql, new RegExp(`'${code}'`), code);
  }
});

test('ทุก DELETE ใน shiftmate_save_snapshot ต้องมี WHERE owner_id = v_uid ( Supabase safeupdate )', () => {
  const fn = sql.slice(sql.indexOf('create or replace function public.shiftmate_save_snapshot'));
  const deletes = (fn.match(/delete from public\.[a-z_]+[^;]*;/gi) || []).map(s => s.replace(/\s+/g, ' ').toLowerCase());
  assert.equal(deletes.length, 3);
  for (const stmt of deletes) {
    assert.match(stmt, /where owner_id = v_uid/, stmt);
  }
});
