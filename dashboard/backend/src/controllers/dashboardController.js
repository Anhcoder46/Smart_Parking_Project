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

const SIGNED_URL_EXPIRY_SECONDS = 60 * 60;

function resolveControlStatus(log) {
  if (log.is_authorized) return 'valid';
  if (log.face_match === false) return 'face_mismatch';
  return 'denied';
}

async function createBatchSignedUrls(paths) {
  const uniquePaths = [...new Set(paths.filter((p) => typeof p === 'string' && p.trim()))];
  const urlMap = new Map();
  if (!uniquePaths.length) return urlMap;

  try {
    const { data, error } = await supabaseAdmin.storage
      .from('parking-images')
      .createSignedUrls(uniquePaths, SIGNED_URL_EXPIRY_SECONDS);

    if (error || !Array.isArray(data)) {
      if (error) {
        console.warn('[STORAGE WARNING] createSignedUrls failed:', error.message);
      }
      return urlMap;
    }

    for (const item of data) {
      if (item?.path && item?.signedUrl && !item.error) {
        urlMap.set(item.path, item.signedUrl);
      }
    }
  } catch (error) {
    console.warn('[STORAGE WARNING] Batch signed URL generation failed:', error.message);
  }

  return urlMap;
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
    const rawLogs = Array.isArray(logsResult.data) ? logsResult.data : [];

    const sessionIds = [...new Set(rawLogs.map((row) => row.session_id).filter(Boolean))];
    const sessionMap = new Map();
    if (sessionIds.length) {
      const { data: sessionsData, error: sessionsError } = await supabaseAdmin
        .from('parking_sessions')
        .select(
          'id, license_plate, face_image_path, exit_face_image_path, time_in, time_out, status, plate_confidence, entry_face_confidence, exit_face_confidence, duration_seconds',
        )
        .in('id', sessionIds);
      ensureNoError('parking_sessions batch', sessionsError);
      for (const session of sessionsData || []) {
        sessionMap.set(session.id, session);
      }
    }

    const pathsToSign = [];
    for (const row of rawLogs) {
      if (row.image_path) pathsToSign.push(row.image_path);
      const session = row.session_id ? sessionMap.get(row.session_id) : null;
      if (session?.face_image_path) pathsToSign.push(session.face_image_path);
    }
    const signedUrlMap = await createBatchSignedUrls(pathsToSign);

    const logs = rawLogs.map((row) => {
      const session = row.session_id ? sessionMap.get(row.session_id) || null : null;
      const faceImageUrl = row.image_path ? signedUrlMap.get(row.image_path) || null : null;
      const entryImagePath = session?.face_image_path || null;
      const entryFaceImageUrl = entryImagePath ? signedUrlMap.get(entryImagePath) || null : null;
      const isLegacyReusedImage = Boolean(
        row.direction === 'exit' &&
          row.image_path &&
          entryImagePath &&
          row.image_path === entryImagePath,
      );

      return {
        ...row,
        face_image_url: faceImageUrl,
        image_url: faceImageUrl,
        entry_image_path: entryImagePath,
        entry_face_image_url: entryFaceImageUrl,
        is_legacy_reused_image: isLegacyReusedImage,
        session,
        control_status: resolveControlStatus(row),
      };
    });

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
