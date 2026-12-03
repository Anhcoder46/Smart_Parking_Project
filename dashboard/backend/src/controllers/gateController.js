import { supabaseAdmin } from '../config/supabase.js';
import {
  EDGE_TUNNEL_SYNC_ACTION,
  getBarrierBridgeStatus,
  resolveActiveBridgeUrl,
  sendBarrierBridgeCommand,
} from '../services/barrierBridgeService.js';

const SIGNED_URL_EXPIRY_SECONDS = 60 * 60;
const SIGNED_URL_REFRESH_BUFFER_MS = 50 * 60 * 1000;
const ALERT_MATCH_WINDOW_MS = 15 * 1000;
const DEFAULT_MAX_CAPACITY = 50;

const PARKING_LOG_COLUMNS =
  'id, session_id, direction, license_plate, face_match, face_confidence, plate_confidence, is_authorized, image_path, created_at';

export function normalizePlate(value) {
  return String(value || '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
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
    if (Number.isNaN(diff) || diff > ALERT_MATCH_WINDOW_MS) continue;

    const descClean = normalizePlate(sysLog.description);
    const plateMatches = Boolean(cleanLogPlate && descClean.includes(cleanLogPlate));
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

function enrichParkingLog(row, sessionMap, signedUrlMap, systemLogs) {
  if (!row) return null;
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
}

function isStandaloneSecurityAlert(sysLog, parkingRows) {
  const actionType = String(sysLog.action_type || '').toUpperCase();
  if (actionType.startsWith('MANUAL_BARRIER_')) return false;
  if (!/(MISMATCH|ALARM|ALERT|DENIED)/.test(actionType)) return false;

  const sysTime = Date.parse(sysLog.created_at);
  if (Number.isNaN(sysTime)) return false;

  const descClean = normalizePlate(sysLog.description);
  return !parkingRows.some((row) => {
    if (row.is_authorized) return false;
    const rowTime = Date.parse(row.created_at);
    if (Number.isNaN(rowTime) || Math.abs(rowTime - sysTime) > ALERT_MATCH_WINDOW_MS) {
      return false;
    }
    const cleanPlate = normalizePlate(row.license_plate);
    return !cleanPlate || descClean.includes(cleanPlate);
  });
}

export async function getLiveGateState(_req, res) {
  try {
    const [
      parkedViewResult,
      settingsResult,
      latestEntryResult,
      latestExitResult,
      recentLogsResult,
      systemLogsResult,
      bridgeInfo,
    ] = await Promise.all([
      supabaseAdmin
        .from('current_parked_vehicles')
        .select('license_plate', { count: 'exact', head: true })
        .eq('direction', 'entry'),
      supabaseAdmin
        .from('parking_settings')
        .select('max_capacity')
        .eq('id', true)
        .maybeSingle(),
      supabaseAdmin
        .from('parking_logs')
        .select(PARKING_LOG_COLUMNS)
        .eq('direction', 'entry')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1),
      supabaseAdmin
        .from('parking_logs')
        .select(PARKING_LOG_COLUMNS)
        .eq('direction', 'exit')
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(1),
      supabaseAdmin
        .from('parking_logs')
        .select(PARKING_LOG_COLUMNS)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(5),
      supabaseAdmin
        .from('system_logs')
        .select('id, action_type, description, created_at')
        .neq('action_type', EDGE_TUNNEL_SYNC_ACTION)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(10),
      resolveActiveBridgeUrl(),
    ]);

    if (latestEntryResult.error) throw latestEntryResult.error;
    if (latestExitResult.error) throw latestExitResult.error;
    if (recentLogsResult.error) throw recentLogsResult.error;

    let parkedCount = parkedViewResult.count ?? 0;
    let parkedSource = 'current_parked_vehicles';
    if (parkedViewResult.error) {
      console.warn('[GATE LIVE STATE WARNING] current_parked_vehicles query failed:', parkedViewResult.error.message);
      const { count: fallbackCount, error: fallbackError } = await supabaseAdmin
        .from('parking_sessions')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'active');
      if (!fallbackError) {
        parkedCount = fallbackCount ?? 0;
        parkedSource = 'parking_sessions_fallback';
      }
    }

    const configuredCapacity = settingsResult.data?.max_capacity;
    const maxCapacity =
      Number.isInteger(configuredCapacity) && configuredCapacity > 0
        ? configuredCapacity
        : DEFAULT_MAX_CAPACITY;

    const latestEntryRow = latestEntryResult.data?.[0] || null;
    const latestExitRow = latestExitResult.data?.[0] || null;
    const recentRows = Array.isArray(recentLogsResult.data) ? recentLogsResult.data : [];
    const systemLogs = !systemLogsResult.error && Array.isArray(systemLogsResult.data)
      ? systemLogsResult.data
      : [];

    const allParkingRows = [latestEntryRow, latestExitRow, ...recentRows].filter(Boolean);
    const sessionIds = [...new Set(allParkingRows.map((row) => row.session_id).filter(Boolean))];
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

    const pathsToSign = [];
    for (const row of allParkingRows) {
      if (row.image_path) pathsToSign.push(row.image_path);
      const session = row.session_id ? sessionMap.get(row.session_id) : null;
      if (session?.face_image_path) pathsToSign.push(session.face_image_path);
    }
    const signedUrlMap = await createBatchSignedUrls(pathsToSign);

    const latestEntry = enrichParkingLog(latestEntryRow, sessionMap, signedUrlMap, systemLogs);
    const latestExit = enrichParkingLog(latestExitRow, sessionMap, signedUrlMap, systemLogs);
    const recentEnriched = recentRows.map((row) =>
      enrichParkingLog(row, sessionMap, signedUrlMap, systemLogs),
    );

    const parkingFeedItems = recentEnriched.map((item) => ({
      ...item,
      feed_type: 'parking',
      feed_key: `log-${item.id}`,
    }));

    const standaloneAlerts = systemLogs
      .filter((sysLog) => isStandaloneSecurityAlert(sysLog, recentRows))
      .map((sysLog) => ({
        id: sysLog.id,
        feed_type: 'system_alert',
        feed_key: `sys-${sysLog.id}`,
        action_type: sysLog.action_type,
        description: sysLog.description,
        created_at: sysLog.created_at,
        is_authorized: false,
        control_status: String(sysLog.action_type || '').toUpperCase().includes('MISMATCH')
          ? 'face_mismatch'
          : 'denied',
      }));

    const recentFeed = [...parkingFeedItems, ...standaloneAlerts]
      .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
      .slice(0, 5);

    const latestOverall = recentEnriched[0] || latestEntry || latestExit || null;

    return res.json({
      parkedCount,
      maxCapacity,
      aiStreamUrl: bridgeInfo?.url || null,
      aiStreamUpdatedAt: bridgeInfo?.updatedAt || null,
      latestOverall,
      latestByDirection: {
        entry: latestEntry,
        exit: latestExit,
      },
      recentFeed,
      meta: {
        serverTime: new Date().toISOString(),
        signedUrlExpiresAt: new Date(Date.now() + SIGNED_URL_REFRESH_BUFFER_MS).toISOString(),
        parkedSource,
      },
    });
  } catch (error) {
    console.error('[GATE LIVE STATE ERROR]', {
      message: error.message,
      code: error.code,
      details: error.details,
      hint: error.hint,
    });
    return res.status(500).json({
      error: {
        code: 'GATE_LIVE_STATE_FAILED',
        message: 'Không thể tải trạng thái trạm kiểm soát từ cơ sở dữ liệu.',
      },
    });
  }
}

const BARRIER_ACTION_META = {
  open: {
    actionType: 'MANUAL_BARRIER_OPEN',
    label: 'Mở thử barie 5 giây',
  },
  close: {
    actionType: 'MANUAL_BARRIER_CLOSE',
    label: 'Đóng barie & tắt còi',
  },
  alert: {
    actionType: 'MANUAL_BARRIER_ALERT',
    label: 'Thử còi cảnh báo 5 giây',
  },
};

export async function getBarrierStatus(_req, res) {
  const status = await getBarrierBridgeStatus();
  return res.json(status);
}

export async function controlBarrier(req, res) {
  const action = String(req.body?.action || '').trim().toLowerCase();
  const meta = BARRIER_ACTION_META[action];
  if (!meta) {
    return res.status(400).json({
      error: {
        code: 'INVALID_BARRIER_ACTION',
        message: "Hành động không hợp lệ. Chỉ hỗ trợ 'open', 'close' hoặc 'alert'.",
      },
    });
  }

  const result = await sendBarrierBridgeCommand(action);
  const operator = req.user?.email || 'admin';
  const statusDetail = result.ok
    ? `Arduino ${result.hardware?.port || 'COM'}`
    : 'chưa kết nối phần cứng - mô phỏng UI';

  try {
    const { error: logError } = await supabaseAdmin.from('system_logs').insert({
      action_type: meta.actionType,
      description: `Quản trị viên ${operator} gửi lệnh ${meta.label} (${statusDetail}).`,
    });
    if (logError) {
      console.warn('[BARRIER AUDIT LOG WARNING]', logError.message);
    }
  } catch (logErr) {
    console.warn('[BARRIER AUDIT LOG WARNING]', logErr?.message || logErr);
  }

  return res.json({
    ok: result.ok,
    action,
    hardware: result.hardware,
  });
}
