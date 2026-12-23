# ShiftMate ออนไลน์ข้ามอุปกรณ์ (Supabase + Vercel) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ย้ายข้อมูลตารางงานของ ShiftMate จาก `localStorage` ไปเก็บใน Supabase (Postgres SQL + Auth + RLS) ให้เปิดได้ข้ามอุปกรณ์ และ deploy ผ่าน Vercel

**Architecture:** หน้าเว็บ static เดิม (`index.html`, `style.css`, `app.js`) เรียก Supabase REST โดยตรงด้วย publishable key หลังล็อกอินด้วย Supabase Auth; การโหลด/บันทึกข้อมูลทั้งชุดทำผ่านฟังก์ชัน RPC ใน Postgres 2 ตัวที่เปิด RLS ทำให้ atomic และปลอดภัย; `localStorage` ยังใช้เป็นแคชและแหล่งย้ายข้อมูลครั้งแรก

**Tech Stack:** Vanilla JS (browser global scripts, ไม่มี build step), Supabase PostgREST + Auth + PL/pgSQL, Node `node:test` สำหรับเทสต์, Vercel Git-linked project

**Spec:** `docs/superpowers/specs/2026-12-23-shiftmate-supabase-vercel-design.md`

## Global Constraints
- ทุกข้อความที่ผู้ใช้เห็น (ปุ่ม คำอธิบาย ข้อความ error/toast) ต้องเป็น **ภาษาไทย**
- โปรเจกต์ Supabase: URL `https://aqxzfppbbojgoozrcqya.supabase.co`, ใช้ **publishable key เท่านั้น** ห้ามใส่ `service_role` key หรือรหัสผ่านลงโค้ด/commit
- ทีม Vercel: `team_heuTokphPjAtGhtfIKNG7Kkl` (`saharatyokthuan-4479's projects`), repo `olympus-xi/shiftmate`, branch `main`
- รูปแบบ state เดิมต้องไม่เปลี่ยน: `employees [{id,code,fullname,position,phone}]`, `shifts [{id,code,name,startTime,endTime,color,overnight,otUntil,isOff,active}]`, `schedule { "YYYY-MM-DD": { [empId]: { shiftId, ot } } }`, `ownerId` string
- ไม่แก้ตรรกะตารางงาน/ผลัด/OT/สรุป/Export-Import เดิม
- เก็บโค้ดใน 1 repo `shiftmate` แบบไม่แยก Cog/package ใหม่ ไม่เพิ่ม npm dependency

## Review Focus
| ความเสี่ยง | เทสต์ที่คุม |
|---|---|
| ล็อกอินแล้วข้อมูลเดิมใน `localStorage` หายเพราะโหลด snapshot ว่างทับ | Task 5: `loadAll` เมื่อ cloud ว่างต้องคงข้อมูล local และตั้ง `state.needsMigration = true` |
| บันทึกพร้อมกันหลายครั้ง (แตะวันเร็ว ๆ) แล้วเขียนทับกัน / ลำดับพัง | Task 5: `saveAll` ต้องผ่านคิว serialized promise |
| `schedule` หลายพนักงานในวันเดียวกันถูก aggregate ผิดตอนแปลงเป็น JSON object | Task 2: `fromRows` ทดสอบ 2 วัน × 2 พนักงาน + `ot` จริง/เท็จ |
|', `overnight` / `otUntil` / `active` / `isOff` แปลง Boolean↔jsonb ผิด | Task 2: `toRows` และ `fromRows` ทดสอบค่าจริง/เท็จ/null ทุกฟิลด์ |
| session หมดอายุแล้ว RPC ถูกเรียก → 401 และผู้ใช้คิดว่าข้อมูลหาย | Task 3: expired session ต้องรีเฟรชก่อนเรียก RPC และถ้าล้มเหลวต้อง toast ภาษาไทยโดยไม่ลบแคช |
| รัน `schema.sql` ซ้ำแล้วพัง / seed ผลัดซ้ำ | Task 1: SQL ต้องใช้ `if not exists`, `create or replace`, `drop policy if exists` และ seed เฉพาะตารางว่าง |

---

### Task 1: สร้าง SQL schema + RLS + RPC บน Supabase

**Files:**
- Create: `supabase/schema.sql`
- Test: `tests/schema.test.js`

**Interfaces:**
- Produces: ตาราง `public.employees`, `public.shifts`, `public.schedule`, `public.app_meta`; ฟังก์ชัน `public.shiftmate_load_snapshot() returns jsonb` และ `public.shiftmate_save_snapshot(p_employees jsonb, p_shifts jsonb, p_schedule jsonb, p_owner_id text) returns jsonb` (ทั้งคู่ `security invoker`)
- `shiftmate_load_snapshot()` คืน `{"employees":[...],"shifts":[...],"schedule":{...},"ownerId":"...","updatedAt":"..."}`

- [ ] **Step 1: Write the failing test**

`tests/schema.test.js` (ใช้ `node:test`) อ่าน `supabase/schema.sql` แล้ว assert: มี `create table if not exists` ครบ 4 ตาราง, มี `enable row level security` ครบ, มี policy `owner_id = auth.uid()` ครบ, มี `create or replace function` ครบ 2 ตัว, มี `drop policy if exists`, และมี seed 8 ผลัด (`'M'`, `'A'`, `'N'`, `'T08'`, `'T10'`, `'T13'`, `'MGR'`, `'OFF'`)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/schema.test.js`
Expected: FAIL (ยังไม่มีไฟล์ SQL)

- [ ] **Step 3: Implement `supabase/schema.sql`**

แปลง `backend/database.py` เป็น Postgres: `id text primary key`, `overnight/ot_until/is_off/active` → `boolean` (`ot_until text`), `schedule.date date`, FK `emp_id references employees(id) on delete cascade`, `shift_id references shifts(id) on delete restrict`, ทุกตารางมี `owner_id uuid not null default auth.uid()`; เปิด RLS และ policy `for all to authenticated using (owner_id = auth.uid()) with check (owner_id = auth.uid())`; `shiftmate_save_snapshot` ลบตามลำดับ `schedule → shifts → employees` แล้ว insert ใหม่ด้วย `auth.uid()` และ upsert `app_meta('owner_id')` ใน business transaction เดียว แล้วคืน `shiftmate_load_snapshot()`

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/schema.test.js`
Expected: PASS (และผู้ใช้รันไฟล์นี้ใน Supabase SQL Editor ครั้งเดียวจนสำเร็จก่อนทดสอบออนไลน์)

- [ ] **Step 5: Commit**

```bash
git add supabase/schema.sql tests/schema.test.js
git commit -m "feat: add Supabase schema, RLS and snapshot RPC"
```

---

### Task 2: ตั้งค่า public config + แปลงข้อมูล state ↔ rows

**Files:**
- Create: `config.js`
- Create: `cloud.js` (เฉพาะ `toRows`, `fromRows` และการผูก `globalThis.ShiftMateCloud`)
- Test: `tests/cloud-mapping.test.js`

**Interfaces:**
- Consumes: โครงสร้าง `state` ใน `app.js` (Global Constraints)
- Produces: `window.SHIFTMATE_CONFIG = { supabaseUrl, supabasePublishableKey }`; `ShiftMateCloud.toRows(snapshot)` → `{ employees, shifts, schedule: [{date, emp_id, shift_id, ot}], ownerId }`; `ShiftMateCloud.fromRows(rows)` → snapshot object (คืนค่า `null` ถ้า `rows` ไม่มีตาราง/ว่างทั้งหมด)

- [ ] **Step 1: Write the failing test**

`tests/cloud-mapping.test.js` ทดสอบ: `toRows` แปลง `startTime→start_time`, `endTime→end_time`, `otUntil→ot_until`, `isOff→is_off`, `active`, `overnight` เป็น boolean; `schedule` แปลงเป็น array ของ row `(date, emp_id, shift_id, ot)`; `fromRows` แปลงกลับ併เป็น nested `schedule` สำหรับ 2 วัน × 2 พนักงานโดยไม่ทับกัน และคืน `null` เมื่อไม่มีข้อมูลเลย

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/cloud-mapping.test.js`
Expected: FAIL (โมดูลยังไม่มี)

- [ ] **Step 3: Implement `config.js` และ mapping ใน `cloud.js`**

`config.js` ใส่ URL และ publishable key ที่ผู้ใช้ให้มา (คอมเมนต์ว่าคีย์สาธารณะฝัง frontend ได้); `cloud.js` เขียนให้โหลดได้ทั้งใน browser (`globalThis.ShiftMateCloud`) และ `require()` ใน Node (`module.exports`) โดยไม่มี dependency

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/cloud-mapping.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add config.js cloud.js tests/cloud-mapping.test.js
git commit -m "feat: add public config and state/row mapping"
```

---

### Task 3: ล็อกอิน Supabase Auth + เรียก RPC พร้อมจัดการ session

**Files:**
- Modify: `cloud.js`
- Test: `tests/cloud-client.test.js`

**Interfaces:**
- Produces: `ShiftMateCloud.signIn({email, password}) -> Promise<session>`, `signOut() -> void`, `getSession() -> session|null` (รีเฟรชอัตโนมัติถ้าใกล้หมดอายุ), `loadSnapshot() -> Promise<snapshot|null>`, `saveSnapshot(snapshot) -> Promise<snapshot>`, `isSignedIn() -> boolean`; session เก็บใน `localStorage` คีย์ `wk_supabase_session`; ทุก error เป็นภาษาไทย

- [ ] **Step 1: Write the failing test**

`tests/cloud-client.test.js` stub `global.fetch` และ `localStorage` แล้วทดสอบ: `signIn` POST `/auth/v1/token?grant_type=password` พร้อม `apikey` และบันทึก session; `getSession` เมื่อ `expires_at` ผ่านแล้วเรียก `/auth/v1/token?grant_type=refresh_token` ก่อน; `loadSnapshot` POST `/rest/v1/rpc/shiftmate_load_snapshot` พร้อม `Authorization: Bearer <token>`; `saveSnapshot` POST `/rest/v1/rpc/shiftmate_save_snapshot` พร้อม payload แปลงแล้ว; 401/network error โยน Error ภาษาไทยโดยไม่ลบ session ทิ้ง

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/cloud-client.test.js`
Expected: FAIL (ฟังก์ชันยังไม่มี)

- [ ] **Step 3: Implement auth + RPC client ใน `cloud.js`**

ใช้ `fetch` ตรง ๆ (ไม่เพิ่ม SDK), `apiFetch` ใส่ `apikey`, `Authorization`, `Content-Type`; กัน unhandled rejection ด้วยการโยน Error ข้อความภาษาไทย; รีเฟรช token เมื่อ `expires_at <= Date.now()/1000 + 60`

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/cloud-client.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add cloud.js tests/cloud-client.test.js
git commit -m "feat: add Supabase auth and RPC client"
```

---

### Task 4: หน้าล็อกอินภาษาไทย + ประตูก่อนเริ่มแอป

**Files:**
- Modify: `index.html`, `style.css`, `app.js`
- Test: `tests/ui.test.js`

**Interfaces:**
- Consumes: `ShiftMateCloud.signIn`, `signOut`, `isSignedIn` (Task 3)
- Produces: `#loginOverlay` (ฟอร์ม `#loginEmail`, `#loginPassword`, `#loginSubmit`, `#loginError`), `#signOutBtn` ในตั้งค่า, `#syncStatus` แสดงสถานะ; `init()` ใน `app.js` ต้องรอผลล็อกอินก่อน `bindNavigation()`/`openPersonalSchedule()`

- [ ] **Step 1: Write the failing test**

`tests/ui.test.js` อ่าน `index.html`, `style.css`, `app.js` แล้ว assert: มี element ตามชื่อข้างต้น, label/button/error เป็นภาษาไทย, ลำดับ `<script>` เป็น `config.js → cloud.js → app.js`, ไม่มี `service_role` หรือรหัสผ่านฝังอยู่, และ `app.js` เรียก `ShiftMateCloud.isSignedIn()` ใน `init()`

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/ui.test.js`
Expected: FAIL

- [ ] **Step 3: Implement UI และ gate ใน `init()`**

เพิ่ม overlay ล็อกอิน + CSS ให้เข้ากับธีมมืดเดิม; `init()` ถ้า `isSignedIn()` เป็นจริงให้ `await loadAll()` แล้ว proceed ปกติ ถ้าไม่ให้โชว์ `#loginOverlay` และผูก `#loginSubmit` ให้เรียก `signIn` แล้ว proceed หลังสำเร็จ; ผูก `#signOutBtn` ให้ `signOut()` + โชว์ overlay ใหม่

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/ui.test.js`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add index.html style.css app.js tests/ui.test.js
git commit -m "feat: add Thai login screen and cloud gate"
```

---

### Task 5: เปลี่ยนชั้น Storage เป็น async cloud sync + ย้ายข้อมูลครั้งแรก

**Files:**
- Modify: `app.js`, `index.html`
- Test: `tests/storage-sync.test.js`

**Interfaces:**
- Consumes: `ShiftMateCloud.loadSnapshot`, `saveSnapshot`, `isSignedIn` (Task 3); `#migrateBtn` ในตั้งค่า
- Produces: `loadAll()` async เลือก cloud ถ้ามี snapshot มิเช่นนั้นใช้ local และตั้ง `state.needsMigration`; `saveAll()` async ส่ง snapshot ปัจจุบันผ่านคิว serialized และอัปเดตแคช local เฉพาะเมื่อสำเร็จ; `migrateLocalToCloud()` อัปโหลดข้อมูล local ขึ้น cloud

- [ ] **Step 1: Write the failing test**

`tests/storage-sync.test.js` stub `ShiftMateCloud` และ `localStorage` แล้วทดสอบ: `loadAll` เมื่อ cloud มี snapshot ให้ใช้ cloud (ทับ local) และตั้ง `needsMigration=false`; เมื่อ cloud ว่างแต่ local มีข้อมูลให้คง local และตั้ง `needsMigration=true`; `saveAll` เรียก `saveSnapshot` ด้วย state ปัจจุบันและเขียนแคช local; เมื่อ `saveSnapshot` reject ให้คงแคชเดิมและไม่ throw; เรียก `saveAll` สองครั้งติดกันต้องไม่ overlapping (คิว)

- [ ] **Step 2: Run test to verify it fails**

Run: `node --test tests/storage-sync.test.js`
Expected: FAIL

- [ ] **Step 3: Implement storage sync ใน `app.js`**

เปลี่ยน `saveEmployees/Shifts/Schedule/OwnerId/saveAll` ให้เป็น async ที่ delegate ไป `saveAll()` เดียว (คิว `syncChain`), เก็บ `localStorage` เป็นแคชหลังสำเร็จ, แสดง `#syncStatus` และ toast ภาษาไทยเมื่อพัง; ผูก `#migrateBtn` ให้แสดงเฉพาะตอน `state.needsMigration` และเรียก `migrateLocalToCloud()`

- [ ] **Step 4: Run test to verify it passes**

Run: `node --test tests/storage-sync.test.js && node --test tests/*.test.js`
Expected: PASS ทุกไฟล์

- [ ] **Step 5: Commit**

```bash
git add app.js index.html tests/storage-sync.test.js
git commit -m "feat: sync ShiftMate state to Supabase with local cache"
```

---

### Task 6: ลิงก์ Vercel + deploy + อัปเดต README

**Files:**
- Modify: `README.md`

**Interfaces:**
- Consumes: ทุก task ก่อนหน้า
- Produces: Vercel project ที่ลิงก์ `olympus-xi/shiftmate` และ URL จริงที่ deploy สำเร็จ; README ภาษาไทยอธิบายขั้นตอนรัน SQL + สร้างผู้ใช้ + ล็อกอิน + ย้ายข้อมูล

- [ ] **Step 1: อัปเดต `README.md`**

เพิ่มหัวข้อ "โหมดออนไลน์ (Supabase + Vercel)" อธิบาย: รัน `supabase/schema.sql` ใน SQL Editor, สร้างผู้ใช้ใน Authentication, ล็อกอินในเว็บ, ย้ายข้อมูลจากเครื่องแรก, และเปิด URL Vercel จากเครื่องอื่น; อธิบายว่า publishable key เป็นคีย์สาธารณะและข้อมูลป้องกันด้วย RLS

- [ ] **Step 2: ลิงก์ repo กับ Vercel**

เรียก `create_git_project({ repo: "olympus-xi/shiftmate", teamId: "team_heuTokphPjAtGhtfIKNG7Kkl" })` แล้วตรวจว่าสร้าง/ใช้ project เดิมสำเร็จ

- [ ] **Step 3: ตรวจ deploy จริง**

เปิด URL ที่ Vercel คืนมา (หรือ `open_deployments` / `list_deployments`) ให้เห็นสถานะ `READY` และ HTML หน้าเว็บโหลดได้ พร้อม script `config.js`, `cloud.js`, `app.js`

- [ ] **Step 4: Commit**

```bash
git add README.md
git commit -m "docs: document Supabase and Vercel setup"
```
