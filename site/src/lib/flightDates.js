export function formatDateFr(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return String(iso ?? '');
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function isoToUtcMs(iso) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
  if (!m) return NaN;
  return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

function parseDays(value) {
  const n = parseInt(String(value ?? '').replace(/[^\d-]/g, ''), 10);
  return Number.isFinite(n) ? n : 0;
}

export function pickDisplayDates(row) {
  const hasFlightDates = Boolean(row.flightDepartureDate && row.flightReturnDate);
  const depDate = hasFlightDates ? formatDateFr(row.flightDepartureDate) : row.departureDate;
  const retDate = hasFlightDates ? formatDateFr(row.flightReturnDate) : row.returnDate;
  let days = hasFlightDates
    ? Math.round((isoToUtcMs(row.flightReturnDate) - isoToUtcMs(row.flightDepartureDate)) / 86400000)
    : NaN;
  if (!Number.isFinite(days)) days = parseDays(row.days);
  return { depDate, retDate, days };
}
