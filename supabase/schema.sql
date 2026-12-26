-- =====================================================================
-- ShiftMate — Supabase (Postgres) schema, RLS และ Snapshot RPC
-- รันไฟล์นี้ครั้งเดียวใน Supabase SQL Editor (รันซ้ำได้ ปลอดภัย)
-- ก่อนรัน ควรสร้างผู้ใช้ 1 บัญชีใน Authentication → Users ก่อน
-- =====================================================================

create table if not exists public.employees (
  id        text primary key,
  code      text not null default '',
  fullname  text not null default '',
  position  text not null default '',
  phone     text not null default '',
  owner_id  uuid not null default auth.uid()
);

create table if not exists public.shifts (
  id         text primary key,
  code       text not null,
  name       text not null default '',
  start_time text not null default '',
  end_time   text not null default '',
  color      text not null default '#3498db',
  overnight  boolean not null default false,
  ot_until   text,
  is_off     boolean not null default false,
  active     boolean not null default true,
  owner_id   uuid not null default auth.uid()
);

create table if not exists public.schedule (
  date      date not null,
  emp_id    text not null references public.employees(id) on delete cascade,
  shift_id  text not null references public.shifts(id) on delete restrict,
  ot        boolean not null default false,
  owner_id  uuid not null default auth.uid(),
  primary key (date, emp_id)
);

create table if not exists public.app_meta (
  key       text primary key,
  value     text not null default '',
  owner_id  uuid not null default auth.uid()
);

-- ---------------------------------------------------------------------
-- Row Level Security: เฉพาะเจ้าของแถว (auth.uid()) เข้าถึงได้
-- ---------------------------------------------------------------------

alter table public.employees enable row level security;
drop policy if exists "shiftmate_employees_owner" on public.employees;
create policy "shiftmate_employees_owner" on public.employees
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

alter table public.shifts enable row level security;
drop policy if exists "shiftmate_shifts_owner" on public.shifts;
create policy "shiftmate_shifts_owner" on public.shifts
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

alter table public.schedule enable row level security;
drop policy if exists "shiftmate_schedule_owner" on public.schedule;
create policy "shiftmate_schedule_owner" on public.schedule
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

alter table public.app_meta enable row level security;
drop policy if exists "shiftmate_app_meta_owner" on public.app_meta;
create policy "shiftmate_app_meta_owner" on public.app_meta
  for all to authenticated
  using (owner_id = auth.uid())
  with check (owner_id = auth.uid());

-- ---------------------------------------------------------------------
-- Seed ผลัดเริ่มต้น 8 รายการ เฉพาะตารางยังว่างและมีผู้ใช้แล้ว
-- (owner_id ใช้ผู้ใช้แรกใน auth.users เพราะ SQL Editor รันในบทบาท postgres
--  ซึ่ง auth.uid() จะเป็น NULL)
-- ---------------------------------------------------------------------

insert into public.shifts
  (id, code, name, start_time, end_time, color, overnight, ot_until, is_off, active, owner_id)
select
  'S' || v.g, v.code, v.name, v.start_time, v.end_time,
  v.color, v.overnight, v.ot_until, v.is_off, true,
  (select id from auth.users order by created_at limit 1)
from (values
  (1, 'M',   'เช้า',     '07:00', '16:00', '#f39c12', false, null::text, false),
  (2, 'A',   'บ่าย',     '13:30', '22:30', '#3498db', false, null::text, false),
  (3, 'N',   'ดึก',      '22:00', '07:00', '#8e44ad', true,  '10:00',    false),
  (4, 'T08', '',         '08:00', '17:00', '#16a085', false, null::text, false),
  (5, 'T10', '',         '10:00', '19:00', '#27ae60', false, '22:30',    false),
  (6, 'T13', '',         '13:00', '22:00', '#2ecc71', false, null::text, false),
  (7, 'MGR', 'ผู้จัดการ', '08:30', '17:30', '#c0392b', false, null::text, false),
  (8, 'OFF', 'หยุด',     '',      '',      '#95a5a6', false, null::text, true)
) as v(g, code, name, start_time, end_time, color, overnight, ot_until, is_off)
where not exists (select 1 from public.shifts)
  and exists (select 1 from auth.users);

-- ---------------------------------------------------------------------
-- RPC: โหลดข้อมูลทั้งชุดของผู้ใช้ปัจจุบัน
-- ---------------------------------------------------------------------

create or replace function public.shiftmate_load_snapshot()
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_schedule jsonb;
begin
  if auth.uid() is null then
    raise exception 'ต้องเข้าสู่ระบบก่อนโหลดข้อมูล';
  end if;

  select coalesce(jsonb_object_agg(d, emp_map), '{}'::jsonb)
  into v_schedule
  from (
    select date::text as d,
           jsonb_object_agg(emp_id, jsonb_build_object('shiftId', shift_id, 'ot', ot)) as emp_map
    from public.schedule
    group by date
  ) t;

  return jsonb_build_object(
    'employees', coalesce(
      (select jsonb_agg(to_jsonb(e) - 'owner_id' order by e.id) from public.employees e),
      '[]'::jsonb),
    'shifts', coalesce(
      (select jsonb_agg(to_jsonb(s) - 'owner_id' order by s.id) from public.shifts s),
      '[]'::jsonb),
    'schedule', v_schedule,
    'ownerId', coalesce(
      (select value from public.app_meta where key = 'owner_id' limit 1), ''),
    'updatedAt', now()::text
  );
end
$$;

-- ---------------------------------------------------------------------
-- RPC: บันทึกข้อมูลทั้งชุดแบบ atomic (แทนที่เฉพาะข้อมูลของผู้ใช้ปัจจุบัน)
-- ---------------------------------------------------------------------

create or replace function public.shiftmate_save_snapshot(
  p_employees jsonb,
  p_shifts jsonb,
  p_schedule jsonb,
  p_owner_id text
)
returns jsonb
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_uid uuid := auth.uid();
  v_date record;
  v_entry record;
begin
  if v_uid is null then
    raise exception 'ต้องเข้าสู่ระบบก่อนบันทึกข้อมูล';
  end if;

  -- Supabase กัน DELETE/UPDATE ที่ไม่มี WHERE (safeupdate) → ระบุ owner_id ทุกครั้ง
  delete from public.schedule where owner_id = v_uid;
  delete from public.shifts where owner_id = v_uid;
  delete from public.employees where owner_id = v_uid;

  insert into public.employees (id, code, fullname, position, phone, owner_id)
  select
    e->>'id',
    coalesce(e->>'code', ''),
    coalesce(e->>'fullname', ''),
    coalesce(e->>'position', ''),
    coalesce(e->>'phone', ''),
    v_uid
  from jsonb_array_elements(coalesce(p_employees, '[]'::jsonb)) e;

  insert into public.shifts
    (id, code, name, start_time, end_time, color, overnight, ot_until, is_off, active, owner_id)
  select
    s->>'id',
    coalesce(s->>'code', ''),
    coalesce(s->>'name', ''),
    coalesce(s->>'start_time', s->>'startTime', ''),
    coalesce(s->>'end_time', s->>'endTime', ''),
    coalesce(s->>'color', '#3498db'),
    coalesce((s->>'overnight')::boolean, false),
    nullif(coalesce(s->>'ot_until', s->>'otUntil'), ''),
    coalesce((s->>'is_off')::boolean, (s->>'isOff')::boolean, false),
    coalesce((s->>'active')::boolean, true),
    v_uid
  from jsonb_array_elements(coalesce(p_shifts, '[]'::jsonb)) s;

  for v_date in
    select key as d, value as emp_map
    from jsonb_each(coalesce(p_schedule, '{}'::jsonb))
  loop
    for v_entry in
      select key as emp_id, value as item
      from jsonb_each(v_date.emp_map)
    loop
      insert into public.schedule (date, emp_id, shift_id, ot, owner_id)
      values (
        v_date.d::date,
        v_entry.emp_id,
        v_entry.item->>'shiftId',
        coalesce((v_entry.item->>'ot')::boolean, false),
        v_uid
      );
    end loop;
  end loop;

  insert into public.app_meta (key, value, owner_id)
  values ('owner_id', coalesce(p_owner_id, ''), v_uid)
  on conflict (key) do update set value = excluded.value, owner_id = excluded.owner_id;

  return public.shiftmate_load_snapshot();
end
$$;

grant execute on function public.shiftmate_load_snapshot() to authenticated;
grant execute on function public.shiftmate_save_snapshot(jsonb, jsonb, jsonb, text) to authenticated;
