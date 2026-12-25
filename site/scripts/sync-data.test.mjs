import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.join(__dirname, 'sync-data.mjs');

function makeVol(overrides = {}) {
  return {
    compagnie_aerienne: 'Air Cairo',
    compagnies: ['Air Cairo'],
    ville_depart_aller: 'MILANO',
    date_depart_aller: '2027-05-02',
    heure_depart_aller: '10:00',
    ville_arrivee_aller: 'Madina',
    date_arrivee_aller: '2027-05-03',
    heure_arrivee_aller: '15:00',
    ville_depart_retour: 'Jeddah',
    date_depart_retour: '2027-05-21',
    heure_depart_retour: '18:00',
    ville_arrivee_retour: 'MILANO',
    date_arrivee_retour: '2027-05-22',
    heure_arrivee_retour: '23:00',
    prix: 6622.54,
    ...overrides,
  };
}

function makePkg(uuid, nom, vols) {
  return { uuid, nom, provider: 'Provider', prix: 29000, date_debut: '2027-05-02', date_fin: '2027-05-22', vols };
}

function makeRow(overrides = {}) {
  return {
    sheet: 'Selection Bar_Milan',
    packageName: 'Dur Al Haram Standard',
    makkahHotel: 'Hotel',
    district: 'Ajyad',
    days: '20',
    departureCity: 'MILANO',
    departureDate: '02/05/2027',
    returnDate: '22/05/2027',
    airline: 'Air Cairo',
    totalPriceSar: '33 622,54',
    priceWithoutFlightSar: '27 000,00',
    flightPriceSar: '6 622,54',
    startCity: 'Madinah',
    provider: 'Provider',
    packageUrl: null,
    ...overrides,
  };
}

function runSync(selectionRows, fullPackages) {
  const dir = mkdtempSync(path.join(tmpdir(), 'sync-data-'));
  try {
    const selectionPath = path.join(dir, 'selection.json');
    const fullPath = path.join(dir, 'full.json');
    const outPath = path.join(dir, 'out.json');
    writeFileSync(selectionPath, JSON.stringify({ source: 'test', extractedAt: '2026-12-25', rows: selectionRows }));
    writeFileSync(fullPath, JSON.stringify({ meta: {}, packages: fullPackages }));
    execFileSync(process.execPath, [SCRIPT, '--selection', selectionPath, '--full', fullPath, '--out', outPath], {
      encoding: 'utf-8',
    });
    return JSON.parse(readFileSync(outPath, 'utf-8'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('sync writes the selected flight dates: outbound departure and return departure from Saudi Arabia', () => {
  const row = makeRow();
  const pkg = makePkg('uuid-1', 'Dur Al Haram Standard', [
    makeVol({ date_depart_aller: '2027-05-01', date_depart_retour: '2027-05-21', date_arrivee_retour: '2027-05-22' }),
    makeVol({ date_depart_aller: '2027-05-02', date_depart_retour: '2027-05-21', date_arrivee_retour: '2027-05-22' }),
  ]);

  const out = runSync([row], [pkg]);
  const synced = out.rows[0];

  assert.equal(synced.flightDepartureDate, '2027-05-02');
  assert.equal(synced.flightReturnDate, '2027-05-21');
  // original sheet dates stay untouched
  assert.equal(synced.departureDate, '02/05/2027');
  assert.equal(synced.returnDate, '22/05/2027');
});

test('sync picks the flight matching one of the departure cities of the row', () => {
  const row = makeRow({
    departureCity: 'BARCELONA / MILANO',
    departureDate: '02/05/2027',
    airline: 'Egyptair',
    flightPriceSar: '5 000,00',
  });
  const pkg = makePkg('uuid-2', 'Dur Al Haram Standard', [
    makeVol({
      compagnie_aerienne: 'Egyptair',
      ville_depart_aller: 'MILANO',
      date_depart_aller: '2027-05-01',
      date_depart_retour: '2027-05-20',
      prix: 5000,
    }),
    makeVol({
      compagnie_aerienne: 'Egyptair',
      ville_depart_aller: 'BARCELONA',
      date_depart_aller: '2027-05-02',
      date_depart_retour: '2027-05-25',
      prix: 5000,
    }),
  ]);

  const synced = runSync([row], [pkg]).rows[0];

  assert.equal(synced.flightDepartureDate, '2027-05-02');
  assert.equal(synced.flightReturnDate, '2027-05-25');
});

test('sync leaves flight dates null when no flight option matches price and city', () => {
  const row = makeRow({ flightPriceSar: '9 999,99' });
  const pkg = makePkg('uuid-3', 'Dur Al Haram Standard', [makeVol()]);

  const synced = runSync([row], [pkg]).rows[0];

  assert.equal(synced.flightDepartureDate, null);
  assert.equal(synced.flightReturnDate, null);
});

test('sync computes transportPrice as total minus (package without flight + flight)', () => {
  const row = makeRow({
    totalPriceSar: '34 902,97',
    priceWithoutFlightSar: '29 000,00',
    flightPriceSar: '5 738,80',
  });
  const pkg = makePkg('uuid-4', 'Dur Al Haram Standard', [makeVol()]);

  const synced = runSync([row], [pkg]).rows[0];

  assert.equal(synced.transportPrice, 164.17);
});

test('sync sets transportPrice to 0 when total equals package plus flight', () => {
  const row = makeRow({
    totalPriceSar: '32 738,80',
    priceWithoutFlightSar: '27 000,00',
    flightPriceSar: '5 738,80',
  });
  const pkg = makePkg('uuid-5', 'Dur Al Haram Standard', [makeVol()]);

  const synced = runSync([row], [pkg]).rows[0];

  assert.equal(synced.transportPrice, 0);
});
