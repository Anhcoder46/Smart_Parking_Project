import { supabaseAdmin } from '../config/supabase.js';

const MAX_LIMIT = 100;
const DEFAULT_LIMIT = 20;
const PLATE_SEARCH_CANDIDATE_LIMIT = 2000;
const SIGNED_URL_EXPIRY_SECONDS = 60 * 60;
const ALERT_MATCH_WINDOW_MS = 15 * 1000;

function sendError(res, status, code, message) {
  return res.status(status).json({
    error: { code, message },
  });
}

export function normalizePlate(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
}

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const text = String(raw).trim();
  if (!/^\d+$/.test(text)) return null;
  const parsed = Number.parseInt(text, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return null;
  return parsed;
}

function parseIsoTimestamp(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const text = String(raw).trim();
  if (!text) return null;
  const timestamp = Date.parse(text);
  if (Number.isNaN(timestamp)) return false;
  return new Date(timestamp).toISOString();
}

function resolveControlStatus(log) {
  if (log.is_authorized) return 'valid';
  if (log.face_match === false) return 'face_mismatch';
  return 'denied';
}

function matchAlertNote(log, systemLogs) {
  if (log.is_authorized) return null;
  if (!systemLogs.length) {
    return log.face_match === false
      ? 'Khuôn mặt không khớp với dữ liệu phiên gửi xe.'
      : 'Từ chối mở barie do không đạt điều kiện kiểm soát.';
  }

  const logTime = Date.parse(log.created_at);
  const cleanLogPlate = normalizePlate(log.license_plate);

  let bestLog = null;
  let bestDiff = Infinity;

  for (const sysLog of systemLogs) {
    const sysTime = Date.parse(sysLog.created_at);
    const diff = Math.abs(sysTime - logTime);
    if (diff > ALERT_MATCH_WINDOW_MS) continue;

    const descClean = normalizePlate(sysLog.description);
    const plateMatches = cleanLogPlate && descClean.includes(cleanLogPlate);
    if (plateMatches && diff < bestDiff) {
      bestDiff = diff;
      bestLog = sysLog;
    } else if (!bestLog && diff < bestDiff) {
      bestDiff = diff;
      bestLog = sysLog;
    }
  }

  if (bestLog?.description) return bestLog.description;
  return log.face_match === false
    ? 'Cảnh báo: Khuôn mặt không khớp với ảnh phiên gửi xe.'
    : 'Từ chối mở barie do vi phạm điều kiện kiểm soát.';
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

export async function getActivityLogs(req, res) {
  try {
    const rawPlate = req.query.plate;
    if (rawPlate !== undefined && typeof rawPlate !== 'string') {
      return sendError(res, 400, 'INVALID_PLATE', 'Tham số biển số không hợp lệ.');
    }
    const trimmedPlate = typeof rawPlate === 'string' ? rawPlate.trim() : '';
    if (trimmedPlate.length > 30) {
      return sendError(res, 400, 'INVALID_PLATE', 'Từ khóa biển số không được vượt quá 30 ký tự.');
    }
    const cleanPlate = normalizePlate(trimmedPlate);

    const fromIso = parseIsoTimestamp(req.query.from);
    if (fromIso === false) {
      return sendError(res, 400, 'INVALID_DATE_RANGE', 'Tham số thời gian bắt đầu (from) không hợp lệ.');
    }
    const toIso = parseIsoTimestamp(req.query.to);
    if (toIso === false) {
      return sendError(res, 400, 'INVALID_DATE_RANGE', 'Tham số thời gian kết thúc (to) không hợp lệ.');
    }
    if (fromIso && toIso && Date.parse(fromIso) > Date.parse(toIso)) {
      return sendError(
        res,
        400,
        'INVALID_DATE_RANGE',
        'Thời gian bắt đầu không được lớn hơn thời gian kết thúc.',
      );
    }

    const rawDirection = String(req.query.direction ?? 'all').trim().toLowerCase();
    const directionMap = {
      all: null,
      in: 'entry',
      entry: 'entry',
      out: 'exit',
      exit: 'exit',
    };
    if (!(rawDirection in directionMap)) {
      return sendError(
        res,
        400,
        'INVALID_DIRECTION',
        'Giá trị direction chỉ hỗ trợ: all, in, out.',
      );
    }
    const dbDirection = directionMap[rawDirection];

    const rawStatus = String(req.query.status ?? 'all').trim().toLowerCase();
    if (!['all', 'valid', 'alert'].includes(rawStatus)) {
      return sendError(
        res,
        400,
        'INVALID_STATUS',
        'Giá trị status chỉ hỗ trợ: all, valid, alert.',
      );
    }

    const page = parsePositiveInt(req.query.page, 1);
    if (page === null) {
      return sendError(res, 400, 'INVALID_PAGINATION', 'Tham số page phải là số nguyên dương.');
    }

    const rawLimit = parsePositiveInt(req.query.limit, DEFAULT_LIMIT);
    if (rawLimit === null) {
      return sendError(res, 400, 'INVALID_PAGINATION', 'Tham số limit phải là số nguyên dương.');
    }
    const limit = Math.min(rawLimit, MAX_LIMIT);
    const offset = (page - 1) * limit;

    if (trimmedPlate && !cleanPlate) {
      return res.json({
        items: [],
        pagination: { page, limit, total: 0, totalPages: 0 },
        meta: { serverTime: new Date().toISOString() },
      });
    }

    const buildBaseQuery = (withCount = false) => {
      let query = supabaseAdmin
        .from('parking_logs')
        .select(
          'id, session_id, direction, license_plate, face_match, face_confidence, plate_confidence, is_authorized, image_path, created_at',
          withCount ? { count: 'exact' } : undefined,
        )
        .order('created_at', { ascending: false })
        .order('id', { ascending: false });

      if (fromIso) query = query.gte('created_at', fromIso);
      if (toIso) query = query.lte('created_at', toIso);
      if (dbDirection) query = query.eq('direction', dbDirection);
      if (rawStatus === 'valid') query = query.eq('is_authorized', true);
      if (rawStatus === 'alert') query = query.eq('is_authorized', false);
      return query;
    };

    let pageRows = [];
    let total = 0;

    if (!trimmedPlate) {
      const { data, count, error } = await buildBaseQuery(true).range(offset, offset + limit - 1);
      if (error) throw error;
      pageRows = data || [];
      total = count ?? 0;
    } else {
      const wildcardPattern = `%${cleanPlate.split('').join('%')}%`;
      const { data, error } = await buildBaseQuery(false)
        .ilike('license_plate', wildcardPattern)
        .limit(PLATE_SEARCH_CANDIDATE_LIMIT);
      if (error) throw error;

      const matched = (data || []).filter((row) =>
        normalizePlate(row.license_plate).includes(cleanPlate),
      );
      total = matched.length;
      pageRows = matched.slice(offset, offset + limit);
    }

    const totalPages = total === 0 ? 0 : Math.ceil(total / limit);

    // Batch fetch related sessions
    const sessionIds = [...new Set(pageRows.map((row) => row.session_id).filter(Boolean))];
    const sessionMap = new Map();
    if (sessionIds.length) {
      const { data: sessionsData, error: sessionsError } = await supabaseAdmin
        .from('parking_sessions')
        .select(
          'id, license_plate, face_image_path, exit_face_image_path, time_in, time_out, status, plate_confidence, entry_face_confidence, exit_face_confidence, duration_seconds',
        )
        .in('id', sessionIds);
      if (sessionsError) throw sessionsError;
      for (const session of sessionsData || []) {
        sessionMap.set(session.id, session);
      }
    }

    // Batch fetch system alert notes if current page has unauthorized events
    const alertRows = pageRows.filter((row) => !row.is_authorized);
    let systemLogs = [];
    if (alertRows.length) {
      const timestamps = alertRows.map((row) => Date.parse(row.created_at)).filter((t) => !Number.isNaN(t));
      if (timestamps.length) {
        const minTime = new Date(Math.min(...timestamps) - ALERT_MATCH_WINDOW_MS).toISOString();
        const maxTime = new Date(Math.max(...timestamps) + ALERT_MATCH_WINDOW_MS).toISOString();
        const { data: sysData, error: sysError } = await supabaseAdmin
          .from('system_logs')
          .select('id, action_type, description, created_at')
          .neq('action_type', 'EDGE_TUNNEL_SYNC')
          .gte('created_at', minTime)
          .lte('created_at', maxTime)
          .order('created_at', { ascending: false })
          .limit(30);
        if (!sysError && Array.isArray(sysData)) {
          systemLogs = sysData;
        }
      }
    }

    // Batch generate signed URLs for all unique image paths
    const pathsToSign = [];
    for (const row of pageRows) {
      if (row.image_path) pathsToSign.push(row.image_path);
      const session = row.session_id ? sessionMap.get(row.session_id) : null;
      if (session?.face_image_path) pathsToSign.push(session.face_image_path);
    }
    const signedUrlMap = await createBatchSignedUrls(pathsToSign);

    const items = pageRows.map((row) => {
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
        id: row.id,
        session_id: row.session_id,
        direction: row.direction,
        license_plate: row.license_plate,
        plate_confidence: row.plate_confidence,
        face_match: row.face_match,
        face_confidence: row.face_confidence,
        is_authorized: row.is_authorized,
        image_path: row.image_path,
        created_at: row.created_at,
        face_image_url: faceImageUrl,
        image_url: faceImageUrl,
        entry_image_path: entryImagePath,
        entry_face_image_url: entryFaceImageUrl,
        is_legacy_reused_image: isLegacyReusedImage,
        session,
        control_status: resolveControlStatus(row),
        barrier_status: row.is_authorized ? 'OPEN' : 'CLOSED',
        alarm_triggered: !row.is_authorized,
        alert_note: matchAlertNote(row, systemLogs),
      };
    });

    return res.json({
      items,
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
      meta: {
        serverTime: new Date().toISOString(),
      },
    });
  } catch (error) {
    console.error('[ACTIVITY LOGS ERROR]', {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    return sendError(
      res,
      500,
      'ACTIVITY_LOGS_FETCH_FAILED',
      'Không thể tải nhật ký hoạt động từ cơ sở dữ liệu.',
    );
  }
}
