import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const siteRoot = path.resolve(__dirname, '..');
const workspaceRoot = path.resolve(siteRoot, '..');

const args = process.argv.slice(2);
const getArg = (name, fallback) => {
  const i = args.indexOf(name);
  if (i !== -1 && args[i + 1]) return args[i + 1];
  return fallback;
};

const selectionPath = path.resolve(getArg('--selection', path.join(workspaceRoot, 'hajj_2027_selection.json')));
const fullPath = path.resolve(getArg('--full', path.join(workspaceRoot, 'nusuk_packages_full.json')));
const outPath = path.resolve(getArg('--out', path.join(siteRoot, 'src/data/packages.json')));

function readJson(p) {
  return JSON.parse(fs.readFileSync(p, 'utf-8'));
}

function parsePrice(value) {
  if (value === null || value === undefined || value === '') return NaN;
  const n = Number(String(value).replace(/[\s\u00A0\u202F]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : NaN;
}

function frDateToIso(value) {
  const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(String(value || '').trim());
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
}

// Retrouve le vol sélectionné dans le forfait complet : même prix que flightPriceSar,
// ville de départ (un des tokens de departureCity) et compagnie identiques.
// À égalité, on préfère le vol dont la date de départ de l'aller correspond,
// puis celui dont le retour correspond (départ d'Arabie Saoudite, sinon arrivée).
function findSelectedVol(row, pkg) {
  const price = parsePrice(row.flightPriceSar);
  const vols = Array.isArray(pkg?.vols) ? pkg.vols : [];
  if (!Number.isFinite(price) || !vols.length) return null;

  const cityTokens = String(row.departureCity || '')
    .toUpperCase()
    .split('/')
    .map((s) => s.trim())
    .filter(Boolean);
  const airline = String(row.airline || '').trim().toLowerCase();
  const depIso = frDateToIso(row.departureDate);
  const retIso = frDateToIso(row.returnDate);

  const candidates = vols.filter((v) => {
    const volPrice = Number(v?.prix);
    if (!Number.isFinite(volPrice) || Math.abs(volPrice - price) > 0.01) return false;
    const volCity = String(v?.ville_depart_aller || '').toUpperCase();
    if (cityTokens.length && !cityTokens.some((t) => volCity.includes(t))) return false;
    const volAirline = String(v?.compagnie_aerienne || '').trim().toLowerCase();
    if (airline && !volAirline.includes(airline)) return false;
    return true;
  });
  if (!candidates.length) return null;

  const score = (v) => [
    v?.date_depart_aller === depIso ? 0 : 1,
    v?.date_depart_retour === retIso || v?.date_arrivee_retour === retIso ? 0 : 1,
    v?.date_depart_retour === retIso ? 0 : 1,
  ];
  candidates.sort((a, b) => {
    const sa = score(a);
    const sb = score(b);
    for (let i = 0; i < sa.length; i++) {
      if (sa[i] !== sb[i]) return sa[i] - sb[i];
    }
    return 0;
  });
  return candidates[0];
}

function main() {
  if (!fs.existsSync(selectionPath)) {
    console.error(`[sync-data] Fichier sélection introuvable: ${selectionPath}`);
    process.exit(1);
  }
  if (!fs.existsSync(fullPath)) {
    console.error(`[sync-data] Fichier full introuvable: ${fullPath}`);
    process.exit(1);
  }

  const selection = readJson(selectionPath);
  const full = readJson(fullPath);
  const packages = Array.isArray(full.packages) ? full.packages : [];

  // Index by normalized name for resilient matching
  const byName = new Map();
  for (const p of packages) {
    const name = String(p.nom || '').trim();
    if (!name) continue;
    if (!byName.has(name)) byName.set(name, p);
  }

  const rows = Array.isArray(selection.rows) ? selection.rows : [];
  let matched = 0;
  let missing = 0;
  let withFlightDates = 0;
  const missingNames = [];

  const syncedRows = rows.map((row) => {
    const name = String(row.packageName || '').trim();
    const pkg = byName.get(name);
    const next = { ...row };
    next.flightDepartureDate = null;
    next.flightReturnDate = null;

    const total = parsePrice(row.totalPriceSar);
    const noFlight = parsePrice(row.priceWithoutFlightSar);
    const flight = parsePrice(row.flightPriceSar);
    const transportDiff =
      Number.isFinite(total) && Number.isFinite(noFlight) && Number.isFinite(flight)
        ? Math.round((total - noFlight - flight) * 100) / 100
        : 0;
    next.transportPrice = Object.is(transportDiff, -0) ? 0 : transportDiff;

    if (pkg) {
      matched += 1;
      next.packageUuid = pkg.uuid;
      next.packageUrl = `https://hajj.nusuk.sa/sp/package/summary/${pkg.uuid}`;
      // Refresh provider display name from source if missing
      if (!next.provider && pkg.provider) next.provider = pkg.provider;
      const vol = findSelectedVol(row, pkg);
      if (vol) {
        next.flightDepartureDate = vol.date_depart_aller || null;
        next.flightReturnDate = vol.date_depart_retour || null;
        if (next.flightDepartureDate && next.flightReturnDate) withFlightDates += 1;
      }
    } else {
      missing += 1;
      missingNames.push(name);
      if (!('packageUrl' in next)) next.packageUrl = null;
      if (!('packageUuid' in next)) next.packageUuid = null;
    }
    return next;
  });

  const out = {
    ...selection,
    source: selection.source || null,
    extractedAt: selection.extractedAt || null,
    syncedAt: new Date().toISOString(),
    rows: syncedRows,
  };

  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  fs.writeFileSync(outPath, JSON.stringify(out, null, 2) + '\n', 'utf-8');

  console.log(`[sync-data] Sélection: ${selectionPath}`);
  console.log(`[sync-data] Source full: ${fullPath}`);
  console.log(`[sync-data] Sortie:     ${outPath}`);
  console.log(`[sync-data] Lignes: ${syncedRows.length} | matchées: ${matched} | sans correspondance: ${missing} | dates de vol: ${withFlightDates}`);
  const noFlight = syncedRows.length ? rows
    .map((row, i) => ({ name: String(row.packageName || '').trim(), synced: syncedRows[i] }))
    .filter(({ synced }) => !synced.flightDepartureDate || !synced.flightReturnDate)
    .map(({ name }) => name) : [];
  if (noFlight.length) {
    console.log(`[sync-data] Dates de vol introuvables pour: ${[...new Set(noFlight)].join(', ')}`);
  }
  if (missingNames.length) {
    const uniq = [...new Set(missingNames)];
    console.log(`[sync-data] Sans correspondance: ${uniq.join(', ')}`);
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
