create or replace view public.current_parked_vehicles
with (security_invoker = true)
as
  select distinct on (license_plate)
    license_plate,
    direction,
    created_at
  from public.parking_logs
  where license_plate is not null
    and is_authorized = true
  order by license_plate, created_at desc, id desc;