const VN_TIME_ZONE = 'Asia/Ho_Chi_Minh';

const vnDateFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VN_TIME_ZONE,
  day: '2-digit',
  month: '2-digit',
  year: 'numeric',
});

const vnTimeFormatter = new Intl.DateTimeFormat('vi-VN', {
  timeZone: VN_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

const vnPartsFormatter = new Intl.DateTimeFormat('en-CA', {
  timeZone: VN_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
});

function toValidDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatVnDate(value) {
  const date = toValidDate(value);
  return date ? vnDateFormatter.format(date) : '—';
}

export function formatVnTime(value) {
  const date = toValidDate(value);
  return date ? vnTimeFormatter.format(date) : '—';
}

export function formatVnDateTimeFull(value) {
  const date = toValidDate(value);
  if (!date) return '—';
  return `${vnDateFormatter.format(date)} ${vnTimeFormatter.format(date)}`;
}

export function formatDuration(seconds) {
  if (seconds === null || seconds === undefined || Number.isNaN(Number(seconds))) return '—';
  const total = Math.max(0, Math.floor(Number(seconds)));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;

  const parts = [];
  if (hours > 0) parts.push(`${hours} giờ`);
  if (minutes > 0 || hours > 0) parts.push(`${String(minutes).padStart(hours > 0 ? 2 : 1, '0')} phút`);
  parts.push(`${String(secs).padStart(2, '0')} giây`);
  return parts.join(' ');
}

export function toVnDateTimeInput(value = new Date()) {
  const date = toValidDate(value);
  if (!date) return '';
  const parts = Object.fromEntries(
    vnPartsFormatter
      .formatToParts(date)
      .filter((part) => part.type !== 'literal')
      .map((part) => [part.type, part.value]),
  );
  const hour = parts.hour === '24' ? '00' : parts.hour;
  return `${parts.year}-${parts.month}-${parts.day}T${hour}:${parts.minute}`;
}

export function vnDateTimeInputToIso(value) {
  const text = String(value || '').trim();
  if (!text) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(text)) {
    return `${text}:00+07:00`;
  }
  const parsed = Date.parse(text);
  return Number.isNaN(parsed) ? '' : new Date(parsed).toISOString();
}

export function getTimePresetRange(preset) {
  const now = new Date();
  const to = toVnDateTimeInput(now);
  if (preset === 'today') {
    const todayDate = to.slice(0, 10);
    return { from: `${todayDate}T00:00`, to };
  }
  if (preset === '24h') {
    const fromDate = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    return { from: toVnDateTimeInput(fromDate), to };
  }
  if (preset === '7d') {
    const fromDate = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
    return { from: toVnDateTimeInput(fromDate), to };
  }
  return { from: '', to: '' };
}
