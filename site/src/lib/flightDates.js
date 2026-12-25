function shortDateFr(value) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value || ''));
  if (iso) return `${iso[3]}/${iso[2]}`;
  const fr = /^(\d{2})\/(\d{2})\/\d{4}$/.exec(String(value || '').trim());
  if (fr) return `${fr[1]}/${fr[2]}`;
  return String(value ?? '');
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
  const depDate = shortDateFr(hasFlightDates ? row.flightDepartureDate : row.departureDate);
  const retDate = shortDateFr(hasFlightDates ? row.flightReturnDate : row.returnDate);
  let days = hasFlightDates
    ? Math.round((isoToUtcMs(row.flightReturnDate) - isoToUtcMs(row.flightDepartureDate)) / 86400000)
    : NaN;
  if (!Number.isFinite(days)) days = parseDays(row.days);
  return { depDate, retDate, days };
}

