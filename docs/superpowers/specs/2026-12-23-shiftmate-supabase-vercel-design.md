# สเปก: ShiftMate ออนไลน์ข้ามอุปกรณ์ด้วย Supabase + Vercel

## เจตนา (Intent)
ผู้ใช้ต้องการให้ข้อมูลตารางงาน **ไม่หายเมื่อล้างเบราว์เซอร์/เปลี่ยนอุปกรณ์** และเปิดดู-แก้ได้จากหลายเครื่อง ปัจจุบันแอปเป็น static site (`index.html`, `style.css`, `app.js`) เก็บข้อมูลใน `localStorage` เท่านั้น และมี `backend/` (Flask + SQLite) ที่หน้าเว็บไม่ได้เรียกใช้

## เป้าหมาย
- เก็บข้อมูลจริงบน **Supabase (Postgres SQL)** โปรเจกต์ `aqxzfppbbojgoozrcqya`
- เข้าถึงได้ข้ามอุปกรณ์ด้วย **Supabase Auth (อีเมล/รหัสผ่าน 1 บัญชี)** + **RLS** ปิดกั้นคนอื่น
- ย้ายข้อมูลเดิมใน `localStorage` ขึ้นออนไลน์ได้โดยไม่สูญหาย
- คงฟีเจอร์เดิมครบ: ตารางงาน, ผลัด, ย้อนหลัง, สรุปทีม, Export/Import JSON/CSV/XLSX
- deploy ผ่าน **Vercel** แบบ lings กับ `olympus-xi/shiftmate` (auto deploy ทุก push)

## ไม่ทำ (Non-goals / Anti-goals)
- ไม่ใช้ Cloudflare D1 หรือ Workers (ผู้ใช้เลือก Supabase)
- ไม่แก้ตรรกะBusiness ของตารางงาน/ผลัด/OT/สรุป
- ไม่เก็บ `service_role` key หรือรหัสผ่านใน repo หรือแชท
- ไม่เปิดให้สาธารณะแก้ข้อมูลได้โดยไม่ล็อกอิน (API เดิมใน `backend/app.py` ไม่มี auth จึงไม่นำมาเปิดออนไลน์)
- ไม่ลบโหมด GitHub Pages เดิมจนกว่าจะยืนยัน Vercel ทำงานได้

## ข้อจำกัด
- มีเพียง **Supabase publishable key** + Project URL → ใช้ฝั่ง browser ได้ แต่ **สร้างตาราง/RLS ไม่ได้** ผู้ใช้ต้องรันไฟล์ SQL ใน Supabase SQL Editor เอง
- ต้องมีผู้ใช้ใน Supabase Auth (สร้างใน Dashboard) ก่อนล็อกอิน
- ข้อมูลใน `localStorage` ทำหน้าที่เป็นแคช/offline สำรอง และเป็นแหล่งย้ายข้อมูลครั้งแรก
- ทุกข้อความที่ผู้ใช้เห็นต้องเป็น **ภาษาไทย** (ตามธรรมเนียมโปรเจกต์)

## ทางเลือกที่พิจารณา
| ทางเลือก | ข้อดี | ข้อเสีย | ตัดสินใจ |
|---|---|---|---|
| Vercel + Supabase (Postgres + RLS + RPC) | SQL จริง แยกตารางตาม `backend/database.py` เดิม, atomic save ผ่าน RPC 1 คalled, RLS ปลอดภัย, deploy ง่าย | ต้องรัน SQL สร้างตารางใน Dashboard ครั้งเดียว | **เลือก** |
| Cloudflare Workers + D1 | SQL เดิมตรงตัว, อยู่บนบัญชี CF เดิม | MCP ไม่มีเครื่องมือ deploy Worker ต้องใช้ token/CLI เพิ่ม | ไม่เลือก |
| Vercel + Blob (JSON) | ทำครบด้วย MCP ทันที | ไม่ใช่ SQL, เขียนพร้อมกันหลายเครื่องทับกันได้ | ไม่เลือก |
| Vercel + Neon | Postgres เช่นกัน | ต้องเชื่อม Marketplace เพิ่มและไม่ได้คีย์ของผู้ใช้ | ไม่เลือก |

## การออกแบบที่ตกลงไว้
1. **`supabase/schema.sql`** — สร้างตาราง `employees`, `shifts`, `schedule`, `app_meta` (แปลง SQLite → Postgres: `INTEGER` → `boolean`, `TEXT` → `text`, `date`), เปิด RLS ทุกตารางด้วยเงื่อนไข `owner_id = auth.uid()`, seed ผลัด 8 รายการแบบเดิมเมื่อตารางว่าง, และสร้างฟังก์ชัน `shiftmate_load_snapshot()` / `shiftmate_save_snapshot(...)` (PL/pgSQL, `security invoker`) เพื่อโหลด/บันทึกข้อมูลทั้งชุดแบบ atomic 1 คำสั่ง
2. **Auth + config** — `config.js` เก็บ Project URL + publishable key (คีย์สาธารณะ ออกแบบให้ฝัง frontend ได้) ไม่มี secret; หน้า Log-in ภาษาไทย เรียก Supabase Auth REST (`/auth/v1/token`) เก็บ session ใน `localStorage` และรีเฟรชเมื่อหมดอายุ; มีปุ่มออกจากระบบในตั้งค่า
3. **ชั้น Storage ของ `app.js`** — เปลี่ยน `loadAll` / `saveEmployees` / `saveShifts` / `saveSchedule` / `saveOwnerId` / `saveAll` เป็น async เรียก RPC ผ่าน `cloud.js` โดยแปลงระหว่าง `state` เดิมกับตาราง SQL; หลังบันทึกสำเร็จอัปเดตแคช `localStorage` ด้วย; ถ้า network พังให้ toast ภาษาไทยและไม่ทิ้งข้อมูลในแคช
4. **Migration ครั้งแรก** — หลังล็อกอิน ถ้า Supabase ยังว่างแต่ `localStorage` มีข้อมูล แสดงปุ่ม "ย้ายข้อมูลจากเครื่องนี้ขึ้นออนไลน์" (หรือย้ายอัตโนมัติพร้อมยืนยัน) เพื่ออัปโหลด snapshot เดิมขึ้น SQL
5. **Vercel** — ลิงก์ `olympus-xi/shiftmate` กับทีม `saharatyokthuan-4479's projects` (`team_heuTokphPjAtGhtfIKNG7Kkl`) แล้ว deploy ตรวจ URL จริง

## สิ่งที่เหลือให้ผู้ทำ (Builder)
- เขียน SQL ให้รันใน Supabase SQL Editor ได้ครั้งเดียวไม่พังถ้ารันซ้ำ (`create table if not exists`, `create or replace function`)
- รักษา ID รูปแบบ `id_...` ของพนักงาน/ผลัด และความสัมพันธ์ `schedule(date, emp_id, shift_id)` ให้ตรงกับ `sanitizeAll`
- ทดสอบ mapping ระหว่าง state ↔ rows (โดยเฉพาะ `overnight`, `otUntil`, `active`, `ot`, `ownerId`)
- ใส่ข้อความ error/แจ้งเตือนเป็นภาษาไทยทั้งหมด
