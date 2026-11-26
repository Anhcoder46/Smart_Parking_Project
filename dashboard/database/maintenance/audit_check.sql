-- =============================================================================
-- SUPABASE READ-ONLY DATA & SCHEMA AUDIT SCRIPT (CHỈ GỒM LỆNH SELECT)
-- Hệ thống: Smart Parking AI (Không còn phân hệ Quản lý thành viên / Thu phí)
-- Hướng dẫn: Dán toàn bộ hoặc chạy từng mục trên Supabase SQL Editor.
-- Script này KHÔNG thay đổi bất kỳ cấu trúc hay dữ liệu nào.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. KIỂM TRA TÀN DƯ BẢNG, CỘT, KHÓA NGOẠI, RLS POLICY & BUCKET STORAGE CŨ
-- -----------------------------------------------------------------------------

-- 1A. Kiểm tra bảng cũ (registered_users, parking_invoices) còn tồn tại không
SELECT
  table_schema,
  table_name,
  table_type
FROM information_schema.tables
WHERE table_schema = 'public'
  AND (
    table_name IN ('registered_users', 'parking_invoices', 'members', 'users')
    OR table_name ILIKE '%member%'
    OR table_name ILIKE '%invoice%'
  )
ORDER BY table_name;

-- 1B. Kiểm tra danh sách cột hiện có và cột thừa trên các bảng chính
SELECT
  table_name,
  column_name,
  data_type,
  is_nullable,
  column_default,
  CASE
    WHEN column_name IN (
      'face_match_user_id', 'is_member', 'member_id', 'user_id',
      'billed_hours', 'hourly_rate_vnd', 'amount_vnd'
    ) THEN 'CAN_XOA_COT_THUA'
    WHEN column_name = 'recognized_name' THEN 'COT_CU_CO_THE_GIU_HOAC_DE_NULL'
    WHEN table_name = 'parking_logs' AND column_name = 'face_match' AND is_nullable = 'NO'
      THEN 'CAN_CHO_PHEP_NULL'
    ELSE 'OK'
  END AS audit_status
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('parking_sessions', 'parking_logs', 'system_logs', 'parking_settings')
ORDER BY table_name, ordinal_position;

-- 1C. Kiểm tra khóa ngoại còn trỏ tới bảng đã xóa (registered_users)
SELECT
  tc.table_name AS source_table,
  kcu.column_name AS source_column,
  tc.constraint_name,
  ccu.table_name AS referenced_table,
  ccu.column_name AS referenced_column
FROM information_schema.table_constraints AS tc
JOIN information_schema.key_column_usage AS kcu
  ON tc.constraint_name = kcu.constraint_name
  AND tc.table_schema = kcu.table_schema
JOIN information_schema.constraint_column_usage AS ccu
  ON ccu.constraint_name = tc.constraint_name
  AND ccu.table_schema = tc.table_schema
WHERE tc.constraint_type = 'FOREIGN KEY'
  AND tc.table_schema = 'public'
  AND (
    ccu.table_name = 'registered_users'
    OR tc.table_name IN ('parking_sessions', 'parking_logs', 'system_logs', 'parking_settings')
  )
ORDER BY tc.table_name, tc.constraint_name;

-- 1D. Kiểm tra RLS Policy trên public và storage.objects còn tham chiếu bảng/bucket cũ
SELECT
  schemaname,
  tablename,
  policyname,
  cmd,
  roles,
  qual,
  with_check
FROM pg_policies
WHERE schemaname IN ('public', 'storage')
  AND (
    tablename IN ('parking_sessions', 'parking_logs', 'system_logs', 'parking_settings', 'registered_users', 'objects')
    AND (
      policyname ILIKE '%face id%'
      OR policyname ILIKE '%member%'
      OR policyname ILIKE '%registered%'
      OR coalesce(qual, '') ILIKE '%face-id-images%'
      OR coalesce(qual, '') ILIKE '%registered_users%'
      OR coalesce(with_check, '') ILIKE '%face-id-images%'
      OR coalesce(with_check, '') ILIKE '%registered_users%'
      OR tablename IN ('parking_sessions', 'parking_logs', 'system_logs', 'parking_settings')
    )
  )
ORDER BY schemaname, tablename, policyname;

-- 1E. Kiểm tra Storage Buckets và số lượng file trong từng bucket
SELECT
  b.id AS bucket_id,
  b.name,
  b.public,
  b.created_at,
  count(o.id) AS total_objects,
  CASE
    WHEN b.id = 'face-id-images' THEN 'BUCKET_CU_CAN_DON_VA_XOA'
    WHEN b.id = 'parking-images' AND b.public = true THEN 'CAN_CHUYEN_PRIVATE_PUBLIC_FALSE'
    WHEN b.id = 'parking-images' THEN 'OK_PRIVATE_BUCKET'
    ELSE 'KHAC'
  END AS audit_status
FROM storage.buckets b
LEFT JOIN storage.objects o ON o.bucket_id = b.id
GROUP BY b.id, b.name, b.public, b.created_at
ORDER BY b.id;

-- -----------------------------------------------------------------------------
-- 2. KIỂM TRA ĐỊNH NGHĨA THỰC TẾ CỦA RPC & VIEW TRÊN DATABASE LIVE
-- -----------------------------------------------------------------------------

-- 2A. Kiểm tra hàm parking_check_in và parking_check_out đang chạy trên DB
SELECT
  n.nspname AS schema_name,
  p.proname AS function_name,
  pg_get_function_identity_arguments(p.oid) AS arguments,
  p.prosecdef AS is_security_definer,
  pg_get_functiondef(p.oid) ILIKE '%registered_users%' AS mentions_registered_users,
  pg_get_functiondef(p.oid) ILIKE '%face_match_user_id%' AS mentions_face_match_user_id,
  pg_get_functiondef(p.oid) AS function_definition
FROM pg_proc p
JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname = 'public'
  AND p.proname IN ('parking_check_in', 'parking_check_out', 'set_updated_at')
ORDER BY p.proname;

-- 2B. Kiểm tra định nghĩa View current_parked_vehicles
SELECT
  schemaname,
  viewname,
  definition
FROM pg_views
WHERE schemaname = 'public'
  AND viewname = 'current_parked_vehicles';

-- 2C. Đối chiếu số xe đang đỗ giữa View và bảng parking_sessions
SELECT
  (SELECT count(*) FROM public.current_parked_vehicles) AS view_total_rows,
  (SELECT count(*) FROM public.current_parked_vehicles WHERE direction = 'entry') AS view_entry_rows,
  (SELECT count(*) FROM public.parking_sessions WHERE status = 'active') AS active_sessions_count;

-- -----------------------------------------------------------------------------
-- 3. KIỂM TRA PHIÊN ĐANG MỞ (ACTIVE) BẤT THƯỜNG: TREO LÂU, TRÙNG BIỂN SỐ, THIẾU ẢNH
-- -----------------------------------------------------------------------------

-- 3A. Thống kê tổng quan phiên active bị kẹt > 24h hoặc thiếu ảnh
SELECT
  count(*) FILTER (WHERE status = 'active') AS total_active_sessions,
  count(*) FILTER (WHERE status = 'active' AND time_in < now() - interval '24 hours') AS stale_over_24h,
  count(*) FILTER (WHERE status = 'active' AND (face_image_path IS NULL OR btrim(face_image_path) = '')) AS active_missing_face_image,
  count(*) FILTER (WHERE status = 'completed') AS total_completed_sessions
FROM public.parking_sessions;

-- 3B. Chi tiết các phiên active bị treo quá 24 giờ
SELECT
  id,
  license_plate,
  time_in,
  round(extract(epoch FROM (now() - time_in)) / 3600.0, 1) AS hours_open,
  face_image_path,
  plate_confidence,
  entry_face_confidence
FROM public.parking_sessions
WHERE status = 'active'
  AND time_in < now() - interval '24 hours'
ORDER BY time_in ASC;

-- 3C. Tìm biển số đang có nhiều hơn 1 phiên active (kể cả khác dấu gạch/chấm)
SELECT
  regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g') AS normalized_plate,
  count(*) AS active_count,
  array_agg(id ORDER BY time_in DESC) AS session_ids,
  array_agg(license_plate ORDER BY time_in DESC) AS raw_plates,
  min(time_in) AS oldest_time_in,
  max(time_in) AS newest_time_in
FROM public.parking_sessions
WHERE status = 'active'
GROUP BY regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g')
HAVING count(*) > 1
ORDER BY active_count DESC, newest_time_in DESC;

-- -----------------------------------------------------------------------------
-- 4. KIỂM TRA BIỂN SỐ RÁC & ĐỘ TIN CẬY OCR BẤT THƯỜNG TỪ CÁC ĐỢT TEST CŨ
-- -----------------------------------------------------------------------------

-- 4A. Tổng hợp bất thường trên parking_logs
SELECT
  count(*) AS total_logs,
  count(*) FILTER (WHERE license_plate IS NULL OR btrim(license_plate) = '') AS null_or_empty_plate,
  count(*) FILTER (
    WHERE license_plate ~ '^\d{2}'
      AND (
        substring(license_plate FROM 1 FOR 2)::int < 11
        OR substring(license_plate FROM 1 FOR 2)::int IN (13, 42, 44, 45, 46, 87, 91, 96)
      )
  ) AS invalid_province_code,
  count(*) FILTER (
    WHERE license_plate IS NOT NULL
      AND btrim(license_plate) <> ''
      AND upper(btrim(license_plate)) !~ '^\d{2}[A-Z]{1,2}\d?\s?-\s?(?:\d{3}\.\d{2,3}|\d{4,6})$'
  ) AS invalid_plate_format,
  count(*) FILTER (WHERE plate_confidence IS NULL) AS null_ocr_confidence,
  count(*) FILTER (WHERE plate_confidence > 0 AND plate_confidence <= 1) AS legacy_fraction_scale_ocr,
  count(*) FILTER (WHERE plate_confidence > 1 AND plate_confidence < 60) AS low_ocr_confidence_under_60
FROM public.parking_logs;

-- 4B. Xem mẫu tối đa 50 dòng parking_logs bị nghi ngờ là dữ liệu rác / test cũ
SELECT
  id,
  session_id,
  direction,
  license_plate,
  plate_confidence,
  face_confidence,
  is_authorized,
  image_path,
  created_at
FROM public.parking_logs
WHERE license_plate IS NULL
   OR btrim(license_plate) = ''
   OR upper(btrim(license_plate)) !~ '^\d{2}[A-Z]{1,2}\d?\s?-\s?(?:\d{3}\.\d{2,3}|\d{4,6})$'
   OR (
     license_plate ~ '^\d{2}'
     AND (
       substring(license_plate FROM 1 FOR 2)::int < 11
       OR substring(license_plate FROM 1 FOR 2)::int IN (13, 42, 44, 45, 46, 87, 91, 96)
     )
   )
   OR plate_confidence IS NULL
   OR plate_confidence < 60
ORDER BY created_at DESC
LIMIT 50;

-- -----------------------------------------------------------------------------
-- 5. KIỂM TRA ĐƯỜNG DẪN ẢNH HỎNG / TRỎ SAI BUCKET
-- -----------------------------------------------------------------------------

-- 5A. Thống kê bất thường image_path trên parking_logs
SELECT
  count(*) FILTER (WHERE image_path IS NULL OR btrim(image_path) = '') AS logs_missing_image_path,
  count(*) FILTER (WHERE image_path ILIKE '%face-id-images%') AS logs_pointing_old_bucket,
  count(*) FILTER (WHERE image_path ~* '^https?://') AS logs_storing_full_url,
  count(*) FILTER (WHERE session_id IS NULL) AS logs_without_session_id
FROM public.parking_logs;

-- 5B. Thống kê bất thường face_image_path trên parking_sessions
SELECT
  count(*) FILTER (WHERE face_image_path IS NULL OR btrim(face_image_path) = '') AS sessions_missing_image,
  count(*) FILTER (WHERE face_image_path ILIKE '%face-id-images%') AS sessions_pointing_old_bucket,
  count(*) FILTER (WHERE face_image_path ~* '^https?://') AS sessions_storing_full_url
FROM public.parking_sessions;

-- -----------------------------------------------------------------------------
-- 6. KIỂM TRA INDEX, TRIGGER, RLS & SUPABASE REALTIME PUBLICATION
-- -----------------------------------------------------------------------------

-- 6A. Danh sách Index trên các bảng chính
SELECT
  tablename,
  indexname,
  indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('parking_logs', 'parking_sessions', 'system_logs', 'parking_settings')
ORDER BY tablename, indexname;

-- 6B. Kiểm tra Trigger (đặc biệt trigger updated_at trên parking_settings)
SELECT
  event_object_table AS table_name,
  trigger_name,
  action_timing,
  event_manipulation,
  action_statement
FROM information_schema.triggers
WHERE event_object_schema = 'public'
  AND event_object_table IN ('parking_logs', 'parking_sessions', 'system_logs', 'parking_settings')
ORDER BY event_object_table, trigger_name;

-- 6C. Kiểm tra trạng thái bật RLS (rowsecurity) và Supabase Realtime Publication
SELECT
  t.tablename,
  t.rowsecurity AS rls_enabled,
  EXISTS (
    SELECT 1
    FROM pg_publication_tables pt
    WHERE pt.pubname = 'supabase_realtime'
      AND pt.schemaname = 'public'
      AND pt.tablename = t.tablename
  ) AS in_supabase_realtime
FROM pg_tables t
WHERE t.schemaname = 'public'
  AND t.tablename IN ('parking_logs', 'parking_sessions', 'system_logs', 'parking_settings')
ORDER BY t.tablename;
