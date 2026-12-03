-- Migration: Separate exit face evidence for authorized exits and FACE_MISMATCH alerts.
-- Safe to run multiple times on an existing Supabase PostgreSQL database.

alter table public.parking_sessions
  add column if not exists exit_face_image_path text;

-- Drop legacy 2-arg overload so PostgREST resolves RPC calls unambiguously.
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

  -- Never fall back to v_session.face_image_path for exit logs.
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

revoke all on function public.parking_check_out(text, numeric, text, numeric) from public, anon, authenticated;
grant execute on function public.parking_check_out(text, numeric, text, numeric) to service_role;

notify pgrst, 'reload schema';
