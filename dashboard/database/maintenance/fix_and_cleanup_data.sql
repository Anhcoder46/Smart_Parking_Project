-- =============================================================================
-- SUPABASE SCHEMA FIX & SAFE DATA CLEANUP SCRIPT
-- Hệ thống: Smart Parking AI (Phiên bản kiểm soát theo phiên gửi xe)
-- Khuyến nghị: Chạy `supabase/audit_check.sql` trước để xem hiện trạng DB,
-- sau đó chạy KHỐI A, rồi cân nhắc mở comment từng phần ở KHỐI B nếu cần.
-- =============================================================================


-- =============================================================================
-- KHỐI A (BẮT BUỘC): SỬA SCHEMA, VIEW, RPC, TRIGGER, INDEX & REALTIME
-- Đặc tính: An toàn, dùng IF EXISTS / CREATE OR REPLACE, KHÔNG làm mất dữ liệu.
-- =============================================================================

-- A1. Gỡ bỏ hoàn toàn tàn dư bảng/cột/policy của phân hệ Quản lý thành viên & Thu phí cũ
ALTER TABLE public.parking_logs
  DROP COLUMN IF EXISTS face_match_user_id,
  DROP COLUMN IF EXISTS is_member,
  DROP COLUMN IF EXISTS member_id,
  DROP COLUMN IF EXISTS user_id;

DROP TABLE IF EXISTS public.registered_users CASCADE;
DROP TABLE IF EXISTS public.parking_invoices CASCADE;
DROP POLICY IF EXISTS "Admins manage face ID images" ON storage.objects;

-- A2. Bảo đảm bảng parking_logs tương thích hoàn toàn luồng check-in (face_match có thể NULL)
ALTER TABLE public.parking_logs
  ALTER COLUMN face_match DROP NOT NULL;

ALTER TABLE public.parking_logs
  ADD COLUMN IF NOT EXISTS session_id uuid REFERENCES public.parking_sessions(id) ON DELETE SET NULL;

ALTER TABLE public.parking_sessions
  ADD COLUMN IF NOT EXISTS exit_face_image_path text;

-- A3. Gắn Trigger tự động cập nhật cột updated_at cho parking_settings
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  new.updated_at = now();
  RETURN new;
END;
$$;

DROP TRIGGER IF EXISTS set_parking_settings_updated_at ON public.parking_settings;
CREATE TRIGGER set_parking_settings_updated_at
BEFORE UPDATE ON public.parking_settings
FOR EACH ROW
EXECUTE FUNCTION public.set_updated_at();

-- A4. Chuẩn hóa View current_parked_vehicles dựa trên phiên active thực tế
-- Giữ nguyên 3 cột (license_plate, direction, created_at) để tương thích mọi truy vấn hiện có.
-- Trước đây View lấy distinct trên parking_logs nên bao gồm cả dòng direction = 'exit'.
-- View mới chỉ lấy các xe đang có phiên 'active' thực sự trong parking_sessions.
CREATE OR REPLACE VIEW public.current_parked_vehicles
WITH (security_invoker = true)
AS
  SELECT
    license_plate,
    'entry'::text AS direction,
    time_in AS created_at
  FROM public.parking_sessions
  WHERE status = 'active'
  ORDER BY time_in DESC;

REVOKE ALL ON public.current_parked_vehicles FROM anon, public;
GRANT SELECT ON public.current_parked_vehicles TO authenticated, service_role;

-- A5. Chuẩn hóa RPC parking_check_in (khớp 1-1 tham số gọi từ dual_camera.py)
CREATE OR REPLACE FUNCTION public.parking_check_in(
  p_license_plate text,
  p_recognized_name text DEFAULT NULL,
  p_face_image_path text DEFAULT NULL,
  p_plate_confidence numeric DEFAULT NULL,
  p_face_confidence numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_capacity integer;
  v_occupied integer;
  v_clean_plate text;
  v_norm_plate text;
  v_plate_conf numeric;
  v_face_conf numeric;
  v_session public.parking_sessions%rowtype;
BEGIN
  PERFORM pg_advisory_xact_lock(981247);

  v_clean_plate := nullif(trim(p_license_plate), '');
  IF v_clean_plate IS NULL OR nullif(trim(p_face_image_path), '') IS NULL THEN
    RAISE EXCEPTION USING errcode = '22023', message = 'Biển số và ảnh khuôn mặt là bắt buộc.';
  END IF;

  v_norm_plate := regexp_replace(upper(v_clean_plate), '[^A-Z0-9]', '', 'g');

  SELECT max_capacity INTO v_capacity
  FROM public.parking_settings
  WHERE id = true;

  IF v_capacity IS NULL THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'Chưa cấu hình sức chứa bãi đỗ.';
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.parking_sessions
    WHERE status = 'active'
      AND (
        license_plate = v_clean_plate
        OR regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g') = v_norm_plate
      )
  ) THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'Biển số đã có phiên gửi xe đang mở.';
  END IF;

  SELECT count(*) INTO v_occupied
  FROM public.parking_sessions
  WHERE status = 'active';

  IF v_occupied >= v_capacity THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'Bãi đỗ đã đạt sức chứa tối đa.';
  END IF;

  v_plate_conf := CASE
    WHEN p_plate_confidence IS NULL THEN NULL
    ELSE greatest(0, least(100, p_plate_confidence))
  END;
  v_face_conf := CASE
    WHEN p_face_confidence IS NULL THEN NULL
    ELSE greatest(0, least(100, p_face_confidence))
  END;

  INSERT INTO public.parking_sessions (
    license_plate, recognized_name, face_image_path,
    plate_confidence, entry_face_confidence
  )
  VALUES (
    v_clean_plate, nullif(trim(p_recognized_name), ''), trim(p_face_image_path),
    v_plate_conf, v_face_conf
  )
  RETURNING * INTO v_session;

  INSERT INTO public.parking_logs (
    session_id, direction, license_plate, recognized_name, face_match, face_confidence,
    plate_confidence, is_authorized, image_path, created_at
  )
  VALUES (
    v_session.id, 'entry', v_session.license_plate, v_session.recognized_name, NULL,
    v_face_conf, v_plate_conf, true, v_session.face_image_path, v_session.time_in
  );

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'license_plate', v_session.license_plate,
    'time_in', v_session.time_in,
    'occupied', v_occupied + 1,
    'available', greatest(v_capacity - v_occupied - 1, 0)
  );
END;
$$;

-- A6. Chuẩn hóa RPC parking_check_out (hỗ trợ tìm phiên theo cả biển số gốc và biển số chuẩn hóa)
DROP FUNCTION IF EXISTS public.parking_check_out(text, numeric);

CREATE OR REPLACE FUNCTION public.parking_check_out(
  p_license_plate text,
  p_face_confidence numeric,
  p_exit_face_image_path text DEFAULT NULL,
  p_plate_confidence numeric DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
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
BEGIN
  PERFORM pg_advisory_xact_lock(981247);

  v_clean_plate := coalesce(trim(p_license_plate), '');
  v_norm_plate := regexp_replace(upper(v_clean_plate), '[^A-Z0-9]', '', 'g');

  SELECT * INTO v_session
  FROM public.parking_sessions
  WHERE status = 'active'
    AND (
      license_plate = v_clean_plate
      OR regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g') = v_norm_plate
    )
  ORDER BY time_in DESC
  LIMIT 1
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION USING errcode = 'P0001', message = 'Không tìm thấy phiên gửi xe đang mở.';
  END IF;

  SELECT max_capacity INTO v_capacity
  FROM public.parking_settings
  WHERE id = true;

  v_face_conf := CASE
    WHEN p_face_confidence IS NULL THEN NULL
    ELSE greatest(0, least(100, p_face_confidence))
  END;

  v_plate_conf := CASE
    WHEN p_plate_confidence IS NULL THEN NULL
    ELSE greatest(0, least(100, p_plate_confidence))
  END;

  v_exit_image_path := nullif(trim(p_exit_face_image_path), '');
  v_time_out := clock_timestamp();
  v_duration := greatest(floor(extract(epoch FROM (v_time_out - v_session.time_in)))::bigint, 0);

  UPDATE public.parking_sessions
  SET time_out = v_time_out,
      status = 'completed',
      exit_face_confidence = v_face_conf,
      exit_face_image_path = v_exit_image_path,
      duration_seconds = v_duration
  WHERE id = v_session.id
  RETURNING * INTO v_session;

  INSERT INTO public.parking_logs (
    session_id, direction, license_plate, recognized_name, face_match, face_confidence,
    plate_confidence, is_authorized, image_path, created_at
  )
  VALUES (
    v_session.id, 'exit', v_session.license_plate, v_session.recognized_name, true,
    v_face_conf, coalesce(v_plate_conf, v_session.plate_confidence), true, v_exit_image_path, v_time_out
  );

  SELECT count(*) INTO v_occupied
  FROM public.parking_sessions
  WHERE status = 'active';

  RETURN jsonb_build_object(
    'session_id', v_session.id,
    'license_plate', v_session.license_plate,
    'time_in', v_session.time_in,
    'time_out', v_time_out,
    'duration_seconds', v_duration,
    'exit_face_image_path', v_exit_image_path,
    'occupied', v_occupied,
    'available', greatest(coalesce(v_capacity, 50) - v_occupied, 0)
  );
END;
$$;

REVOKE ALL ON FUNCTION public.parking_check_in(text, text, text, numeric, numeric) FROM public, anon, authenticated;
REVOKE ALL ON FUNCTION public.parking_check_out(text, numeric, text, numeric) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.parking_check_in(text, text, text, numeric, numeric) TO service_role;
GRANT EXECUTE ON FUNCTION public.parking_check_out(text, numeric, text, numeric) TO service_role;

-- A7. Bổ sung Index phục vụ lọc nhanh trên trang Nhật ký hoạt động & Trạm kiểm soát
CREATE INDEX IF NOT EXISTS parking_logs_direction_created_at_idx
  ON public.parking_logs (direction, created_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS parking_logs_authorized_created_at_idx
  ON public.parking_logs (is_authorized, created_at DESC, id DESC);

-- A8. Bảo đảm Supabase Realtime bật đầy đủ trên parking_logs, parking_sessions, system_logs
DO $$
DECLARE
  tbl text;
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    FOREACH tbl IN ARRAY ARRAY['parking_logs', 'parking_sessions', 'system_logs'] LOOP
      IF NOT EXISTS (
        SELECT 1
        FROM pg_publication_tables
        WHERE pubname = 'supabase_realtime'
          AND schemaname = 'public'
          AND tablename = tbl
      ) THEN
        EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', tbl);
      END IF;
    END LOOP;
  END IF;
END;
$$;

NOTIFY pgrst, 'reload schema';


-- =============================================================================
-- KHỐI B (TÙY CHỌN): DỌN DỮ LIỆU RÁC & PHIÊN TREO TỪ CÁC ĐỢT TEST CŨ
-- Hướng dẫn: Chạy từng lệnh SELECT xem trước. Khi chắc chắn đúng bản ghi cần xử lý,
-- bỏ dấu `--` ở lệnh UPDATE / DELETE tương ứng rồi chạy từng mục.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- B1. Đóng các phiên active bị treo quá 24 giờ (làm sai lệch số xe trong bãi)
-- -----------------------------------------------------------------------------
-- Xem trước:
SELECT id, license_plate, time_in, now() - time_in AS age
FROM public.parking_sessions
WHERE status = 'active'
  AND time_in < now() - interval '24 hours';

-- Thực thi (bỏ comment để chạy):
-- UPDATE public.parking_sessions
-- SET status = 'completed',
--     time_out = now(),
--     duration_seconds = greatest(floor(extract(epoch FROM (now() - time_in)))::bigint, 0)
-- WHERE status = 'active'
--   AND time_in < now() - interval '24 hours';

-- -----------------------------------------------------------------------------
-- B2. Đóng các phiên active bị trùng biển số chuẩn hóa (chỉ giữ phiên mới nhất)
-- -----------------------------------------------------------------------------
-- Xem trước:
WITH ranked AS (
  SELECT
    id,
    license_plate,
    time_in,
    row_number() OVER (
      PARTITION BY regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g')
      ORDER BY time_in DESC, created_at DESC
    ) AS rn
  FROM public.parking_sessions
  WHERE status = 'active'
)
SELECT id, license_plate, time_in
FROM ranked
WHERE rn > 1;

-- Thực thi (bỏ comment để chạy):
-- WITH ranked AS (
--   SELECT
--     id,
--     time_in,
--     row_number() OVER (
--       PARTITION BY regexp_replace(upper(license_plate), '[^A-Z0-9]', '', 'g')
--       ORDER BY time_in DESC, created_at DESC
--     ) AS rn
--   FROM public.parking_sessions
--   WHERE status = 'active'
-- )
-- UPDATE public.parking_sessions s
-- SET status = 'completed',
--     time_out = now(),
--     duration_seconds = greatest(floor(extract(epoch FROM (now() - s.time_in)))::bigint, 0)
-- FROM ranked r
-- WHERE s.id = r.id
--   AND r.rn > 1;

-- -----------------------------------------------------------------------------
-- B3. Sửa đường dẫn ảnh trỏ bucket cũ & chuẩn hóa thang điểm OCR cũ (0..1 -> 0..100)
-- -----------------------------------------------------------------------------
-- Xem trước:
SELECT id, license_plate, plate_confidence, image_path
FROM public.parking_logs
WHERE image_path ILIKE '%face-id-images%'
   OR (plate_confidence > 0 AND plate_confidence <= 1);

-- Thực thi (bỏ comment để chạy):
-- UPDATE public.parking_logs
-- SET image_path = NULL
-- WHERE image_path ILIKE '%face-id-images%';
--
-- UPDATE public.parking_logs
-- SET plate_confidence = round(plate_confidence * 100, 2)
-- WHERE plate_confidence > 0 AND plate_confidence <= 1;

-- -----------------------------------------------------------------------------
-- B4. Xóa các dòng log biển số rác từ các đợt test cũ
-- -----------------------------------------------------------------------------
-- Xem trước:
SELECT id, direction, license_plate, plate_confidence, created_at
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
   OR plate_confidence < 60
ORDER BY created_at DESC;

-- Thực thi xóa (chỉ bỏ comment sau khi đã kiểm tra danh sách SELECT ở trên):
-- DELETE FROM public.parking_logs
-- WHERE license_plate IS NULL
--    OR btrim(license_plate) = ''
--    OR upper(btrim(license_plate)) !~ '^\d{2}[A-Z]{1,2}\d?\s?-\s?(?:\d{3}\.\d{2,3}|\d{4,6})$'
--    OR (
--      license_plate ~ '^\d{2}'
--      AND (
--        substring(license_plate FROM 1 FOR 2)::int < 11
--        OR substring(license_plate FROM 1 FOR 2)::int IN (13, 42, 44, 45, 46, 87, 91, 96)
--      )
--    )
--    OR plate_confidence < 60;

-- -----------------------------------------------------------------------------
-- B5. Xóa bucket Storage cũ (face-id-images) nếu còn tồn tại
-- -----------------------------------------------------------------------------
-- Lưu ý: Supabase chặn xóa trực tiếp trong storage.buckets nếu còn file bên trong.
-- Nếu câu 1E trong audit_check.sql vẫn hiện bucket `face-id-images`, hãy vào:
--   Supabase Dashboard -> Storage -> face-id-images -> Empty bucket -> Delete bucket.
