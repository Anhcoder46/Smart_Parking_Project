-- Run after 01_tables_setup.sql and 02_views_setup.sql, before 03_storage_buckets.sql.
-- Promote dashboard operators by setting app_metadata.role = 'admin' in Supabase Auth.

alter table public.parking_logs
  drop column if exists face_match_user_id,
  add column if not exists face_match boolean default false,
  add column if not exists plate_confidence numeric(5, 2),
  add column if not exists face_confidence numeric(5, 2),
  add column if not exists is_authorized boolean not null default false,
  add column if not exists image_path text;

drop table if exists public.registered_users cascade;

alter table public.parking_logs
  alter column face_match drop not null;

create table if not exists public.parking_settings (
  id boolean primary key default true check (id),
  max_capacity integer not null default 50 check (max_capacity > 0),
  updated_at timestamptz not null default now()
);

drop table if exists public.parking_invoices;

alter table public.parking_settings
  drop column if exists hourly_rate_vnd;

alter table public.parking_sessions
  add column if not exists exit_face_image_path text;

alter table public.parking_sessions
  drop constraint if exists parking_sessions_completion_consistency,
  drop column if exists billed_hours,
  drop column if exists hourly_rate_vnd,
  drop column if exists amount_vnd,
  add constraint parking_sessions_completion_consistency check (
    (status = 'active' and time_out is null)
    or
    (status = 'completed' and time_out is not null)
  );

insert into public.parking_settings (id)
values (true)
on conflict (id) do nothing;

alter table public.parking_logs
  add column if not exists session_id uuid references public.parking_sessions(id) on delete set null;

create unique index if not exists parking_sessions_one_active_plate_idx
  on public.parking_sessions (license_plate)
  where status = 'active';
create index if not exists parking_sessions_status_time_in_idx
  on public.parking_sessions (status, time_in desc);

create index if not exists parking_logs_created_at_idx
  on public.parking_logs (created_at desc);
create index if not exists parking_logs_license_plate_created_at_idx
  on public.parking_logs (license_plate, created_at desc);
create index if not exists system_logs_created_at_idx
  on public.system_logs (created_at desc);
create index if not exists parking_logs_session_id_idx
  on public.parking_logs (session_id);

create or replace function public.parking_check_in(
  p_license_plate text,
  p_recognized_name text,
  p_face_image_path text,
  p_plate_confidence numeric,
  p_face_confidence numeric
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_capacity integer;
  v_occupied integer;
  v_session public.parking_sessions%rowtype;
begin
  perform pg_advisory_xact_lock(981247);

  if nullif(trim(p_license_plate), '') is null
     or nullif(trim(p_face_image_path), '') is null then
    raise exception using errcode = '22023', message = 'Biển số và ảnh khuôn mặt là bắt buộc.';
  end if;

  select max_capacity into v_capacity
  from public.parking_settings
  where id = true;

  if v_capacity is null then
    raise exception using errcode = 'P0001', message = 'Chưa cấu hình sức chứa bãi đỗ.';
  end if;

  if exists (
    select 1 from public.parking_sessions
    where license_plate = trim(p_license_plate) and status = 'active'
  ) then
    raise exception using errcode = 'P0001', message = 'Biển số đã có phiên gửi xe đang mở.';
  end if;

  select count(*) into v_occupied
  from public.parking_sessions
  where status = 'active';

  if v_occupied >= v_capacity then
    raise exception using errcode = 'P0001', message = 'Bãi đỗ đã đạt sức chứa tối đa.';
  end if;

  insert into public.parking_sessions (
    license_plate, recognized_name, face_image_path,
    plate_confidence, entry_face_confidence
  )
  values (
    trim(p_license_plate), nullif(trim(p_recognized_name), ''), trim(p_face_image_path),
    p_plate_confidence, p_face_confidence
  )
  returning * into v_session;

  insert into public.parking_logs (
    session_id, direction, license_plate, recognized_name, face_match, face_confidence,
    plate_confidence, is_authorized, image_path, created_at
  )
  values (
    v_session.id, 'entry', v_session.license_plate, v_session.recognized_name, null,
    p_face_confidence, p_plate_confidence, true, v_session.face_image_path, v_session.time_in
  );

  return jsonb_build_object(
    'session_id', v_session.id,
    'license_plate', v_session.license_plate,
    'time_in', v_session.time_in,
    'occupied', v_occupied + 1,
    'available', greatest(v_capacity - v_occupied - 1, 0)
  );
end;
$$;

drop function if exists public.parking_check_out(text, numeric);

create or replace function public.parking_check_out(
  p_license_plate text,
  p_face_confidence numeric,
  p_exit_face_image_path text default null,
  p_plate_confidence numeric default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session public.parking_sessions%rowtype;
  v_clean_plate text;
  v_norm_plate text;
  v_face_conf numeric;
  v_plate_conf numeric;
  v_exit_image_path text;
  v_time_out timestamptz;
  v_duration bigint;
  v_occupied integer;
  v_capacity integer;
begin
  perform pg_advisory_xact_lock(981247);

  v_clean_plate := coalesce(trim(p_license_plate), '');
  v_norm_plate := regexp_replace(upper(v_clean_plate), '[^A-Z0-9]', '', 'g');

  select * into v_session
  from public.parking_sessions
  where status = 'active'
    and (
      license_plate = v_clean_plate
      or regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g') = v_norm_plate
    )
  order by time_in desc
  limit 1
  for update;

  if not found then
    raise exception using errcode = 'P0001', message = 'Không tìm thấy phiên gửi xe đang mở.';
  end if;

  select max_capacity
  into v_capacity
  from public.parking_settings
  where id = true;

  v_face_conf := case
    when p_face_confidence is null then null
    else greatest(0, least(100, p_face_confidence))
  end;

  v_plate_conf := case
    when p_plate_confidence is null then null
    else greatest(0, least(100, p_plate_confidence))
  end;

  v_exit_image_path := nullif(trim(p_exit_face_image_path), '');
  v_time_out := clock_timestamp();
  v_duration := greatest(floor(extract(epoch from (v_time_out - v_session.time_in)))::bigint, 0);

  update public.parking_sessions
  set time_out = v_time_out,
      status = 'completed',
      exit_face_confidence = v_face_conf,
      exit_face_image_path = v_exit_image_path,
      duration_seconds = v_duration
  where id = v_session.id
  returning * into v_session;

  insert into public.parking_logs (
    session_id, direction, license_plate, recognized_name, face_match, face_confidence,
    plate_confidence, is_authorized, image_path, created_at
  )
  values (
    v_session.id, 'exit', v_session.license_plate, v_session.recognized_name, true,
    v_face_conf, coalesce(v_plate_conf, v_session.plate_confidence), true, v_exit_image_path, v_time_out
  );

  select count(*) into v_occupied
  from public.parking_sessions
  where status = 'active';

  return jsonb_build_object(
    'session_id', v_session.id,
    'license_plate', v_session.license_plate,
    'time_in', v_session.time_in,
    'time_out', v_time_out,
    'duration_seconds', v_duration,
    'exit_face_image_path', v_exit_image_path,
    'occupied', v_occupied,
    'available', greatest(coalesce(v_capacity, 50) - v_occupied, 0)
  );
end;
$$;

revoke all on function public.parking_check_in(text, text, text, numeric, numeric) from public, anon, authenticated;
revoke all on function public.parking_check_out(text, numeric, text, numeric) from public, anon, authenticated;
grant execute on function public.parking_check_in(text, text, text, numeric, numeric) to service_role;
grant execute on function public.parking_check_out(text, numeric, text, numeric) to service_role;

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

alter table public.parking_logs enable row level security;
alter table public.system_logs enable row level security;
alter table public.parking_settings enable row level security;
alter table public.parking_sessions enable row level security;

drop policy if exists "Admins read parking settings" on public.parking_settings;
create policy "Admins read parking settings"
on public.parking_settings
for select
to authenticated
using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins read parking sessions" on public.parking_sessions;
create policy "Admins read parking sessions"
on public.parking_sessions
for select
to authenticated
using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins read parking logs" on public.parking_logs;
create policy "Admins read parking logs"
on public.parking_logs
for select
to authenticated
using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins read system logs" on public.system_logs;
create policy "Admins read system logs"
on public.system_logs
for select
to authenticated
using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

drop policy if exists "Admins insert system logs" on public.system_logs;
create policy "Admins insert system logs"
on public.system_logs
for insert
to authenticated
with check ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');

revoke all on public.current_parked_vehicles from anon, public;
grant select on public.current_parked_vehicles to authenticated, service_role;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'parking_logs'
     ) then
    alter publication supabase_realtime add table public.parking_logs;
  end if;
end;
$$;

do $$
declare
  table_name text;
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    foreach table_name in array array['parking_sessions'] loop
      if not exists (
        select 1
        from pg_publication_tables
        where pubname = 'supabase_realtime'
          and schemaname = 'public'
          and tablename = table_name
      ) then
        execute format('alter publication supabase_realtime add table public.%I', table_name);
      end if;
    end loop;
  end if;
end;
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime')
     and not exists (
       select 1
       from pg_publication_tables
       where pubname = 'supabase_realtime'
         and schemaname = 'public'
         and tablename = 'system_logs'
     ) then
    alter publication supabase_realtime add table public.system_logs;
  end if;
end;
$$;

notify pgrst, 'reload schema';