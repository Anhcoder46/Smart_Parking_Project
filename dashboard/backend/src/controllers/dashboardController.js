import { supabaseAdmin } from '../config/supabase.js';

function ensureNoError(queryName, error) {
  if (!error) return;
  const queryError = new Error(`Supabase query "${queryName}" failed: ${error.message}`);
  queryError.code = error.code;
  queryError.details = error.details;
  queryError.hint = error.hint;
  queryError.queryName = queryName;
  throw queryError;
}

function vietnameseDayStart() {
  const day = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Ho_Chi_Minh',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());

  return `${day}T00:00:00+07:00`;
}

export async function getDashboard(req, res, next) {
  try {
    const dayStart = vietnameseDayStart();

    const [
      settingsResult,
      occupiedResult,
      entriesResult,
      exitsResult,
      logsResult,
    ] =
      await Promise.all([
        supabaseAdmin
          .from('parking_settings')
          .select('max_capacity')
          .eq('id', true)
          .single(),
        supabaseAdmin
          .from('parking_sessions')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'active'),
        supabaseAdmin
          .from('parking_logs')
          .select('id', { count: 'exact', head: true })
          .eq('direction', 'entry')
          .gte('created_at', dayStart),
        supabaseAdmin
          .from('parking_logs')
          .select('id', { count: 'exact', head: true })
          .eq('direction', 'exit')
          .gte('created_at', dayStart),
        supabaseAdmin
          .from('parking_logs')
          .select(
            'id, session_id, direction, license_plate, face_match, face_confidence, plate_confidence, is_authorized, image_path, created_at',
          )
          .order('created_at', { ascending: false })
          .limit(30),
      ]);

    [
      ['parking_settings', settingsResult.error],
      ['parking_sessions', occupiedResult.error],
      ['parking_logs entries', entriesResult.error],
      ['parking_logs exits', exitsResult.error],
      ['parking_logs recent events', logsResult.error],
    ].forEach(([queryName, error]) => ensureNoError(queryName, error));

    const capacity = settingsResult.data?.max_capacity;
    if (!Number.isInteger(capacity) || capacity < 1) {
      throw new Error('Cấu hình sức chứa trong parking_settings không hợp lệ.');
    }

    const occupied = occupiedResult.count ?? 0;
    const logs = await Promise.all(
      (logsResult.data || []).map(async ({ image_path, ...log }) => {
        let faceImageUrl = null;
        if (image_path) {
          const { data: signedData, error: signedError } = await supabaseAdmin.storage
            .from('parking-images')
            .createSignedUrl(image_path, 60 * 60);
          if (!signedError) faceImageUrl = signedData?.signedUrl || null;
        }
        return {
          ...log,
          image_path,
          face_image_url: faceImageUrl,
          image_url: faceImageUrl,
        };
      }),
    );

    return res.json({
      stats: {
        totalSlots: capacity,
        occupied,
        available: Math.max(capacity - occupied, 0),
        todayEntries: entriesResult.count ?? 0,
        todayExits: exitsResult.count ?? 0,
      },
      logs,
    });
  } catch (error) {
    return next(error);
  }
}
