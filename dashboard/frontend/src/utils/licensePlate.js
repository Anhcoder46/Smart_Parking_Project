export function formatLicensePlate(licensePlate) {
  const normalized = String(licensePlate || '').trim().toUpperCase();
  const match = normalized.match(/^(\d{2}[A-Z]{1,2}\d?)\s*-?\s*(\d{3}\.\d{2,3}|\d{4})$/);

  return match ? `${match[1]} - ${match[2]}` : normalized;
}
