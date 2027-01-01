import './style.css';
import data from './data/packages.json';
import { pickDisplayDates } from './lib/flightDates.js';
import { cardPriceTemplate } from './lib/cardPrice.js';

const packages = data.rows || [];

/* -------------------- Utilities -------------------- */
function parsePrice(value) {
  if (value === null || value === undefined) return NaN;
  // Remove spaces (including narrow no-break spaces), keep digits, comma, dot, minus
  const cleaned = String(value)
    .replace(/[\s\u00A0\u202F]/g, '')
    .replace(',', '.');
  const n = Number(cleaned);
  return Number.isFinite(n) ? n : NaN;
}

function formatPrice(value) {
  const n = parsePrice(value);
  if (!Number.isFinite(n)) return String(value ?? '');
  return new Intl.NumberFormat('fr-FR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

function normalize(str) {
  return String(str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();
}

function providerShort(provider) {
  const words = String(provider || '').trim().split(/\s+/).filter(Boolean);
  return words.slice(0, 3).join(' ');
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function uniqueSorted(values) {
  return [...new Set(values.filter(v => String(v).trim() !== ''))]
    .sort((a, b) => String(a).localeCompare(String(b), 'fr', { sensitivity: 'base' }));
}

/* -------------------- State -------------------- */
const state = {
  search: '',
  district: '',
  departureCity: '',
  minDays: '',
  maxDays: '',
  startCity: '',
  airline: '',
  budget: '',
  bestOnly: false,
  finalOnly: false,
  favOnly: false,
  taybaOnly: false,
  sort: 'personalized',
  extraOpen: false,
};

const FAV_KEY = 'nusuk_favorites_v1';
function loadFavs() {
  try {
    const raw = localStorage.getItem(FAV_KEY);
    const arr = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr : []);
  } catch {
    return new Set();
  }
}
function saveFavs(set) {
  localStorage.setItem(FAV_KEY, JSON.stringify([...set]));
}
function favKey(p) {
  return [p.packageUuid || p.packageUrl || p.packageName, p.departureCity, p.departureDate, p.airline, p.sheet].join('|');
}
const favs = loadFavs();
let pendingFav = null;

/* -------------------- Elements -------------------- */
const els = {
  search: document.getElementById('search-input'),
  clearSearch: document.getElementById('clear-search'),
  district: document.getElementById('district-filter'),
  departureCity: document.getElementById('departure-filter'),
  minDays: document.getElementById('min-days'),
  maxDays: document.getElementById('max-days'),
  startCity: document.getElementById('start-filter'),
  airline: document.getElementById('airline-filter'),
  budget: document.getElementById('budget-filter'),
  bestOnly: document.getElementById('best-only'),
  finalOnly: document.getElementById('final-only'),
  favOnly: document.getElementById('fav-only'),
  taybaOnly: document.getElementById('tayba-only'),
  sort: document.getElementById('sort-select'),
  toggleBtn: document.getElementById('toggle-filters-btn'),
  extra: document.getElementById('extra-filters'),
  resetBtn: document.getElementById('reset-btn'),
  emptyResetBtn: document.getElementById('empty-reset-btn'),
  grid: document.getElementById('cards-grid'),
  empty: document.getElementById('empty-state'),
  resultsCount: document.getElementById('results-count'),
  resultsLabel: document.getElementById('results-label'),
  activeFiltersHint: document.getElementById('active-filters-hint'),
  favModal: document.getElementById('fav-modal'),
  favModalTitle: document.getElementById('fav-modal-title'),
  favModalText: document.getElementById('fav-modal-text'),
  favModalCancel: document.getElementById('fav-modal-cancel'),
  favModalConfirm: document.getElementById('fav-modal-confirm'),
};

/* -------------------- Icons (inline SVG) -------------------- */
const icons = {
  location: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 21s-7-6.2-7-11a7 7 0 1 1 14 0c0 4.8-7 11-7 11Z" stroke="currentColor" stroke-width="1.7"/><circle cx="12" cy="10" r="2.7" stroke="currentColor" stroke-width="1.7"/></svg>`,
  hotel: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M3 20V7l9-4 9 4v13" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/><path d="M9 20v-6h6v6M9 10h.01M15 10h.01M9 7h.01M15 7h.01M12 10h.01M12 7h.01" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  calendar: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M7 3v3M17 3v3M4.5 9h15M6 5h12a2 2 0 0 1 2 2v11a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2Z" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  plane: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M22 2 11 13M22 2l-7 20-4-9-9-4 20-7Z" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  route: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="7" cy="7" r="2" stroke="currentColor" stroke-width="1.7"/><circle cx="17" cy="17" r="2" stroke="currentColor" stroke-width="1.7"/><path d="M9 7h5a3 3 0 0 1 0 6h-4a3 3 0 0 0 0 6h5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  airline: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M21 16v-2l-8-5V3.5a1.5 1.5 0 1 0-3 0V9l-8 5v2l8-2.5V19l-2 1.5V22l3.5-1 3.5 1v-1.5L13 19v-5.5l8 2.5Z" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  start: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M5 4v16M5 4h10l-2 4 2 4H5" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  info: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><circle cx="12" cy="12" r="9" stroke="currentColor" stroke-width="1.7"/><path d="M12 7h.01M11 11h1v5h1" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  copy: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2" stroke="currentColor" stroke-width="1.7"/><path d="M7 15H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h7a2 2 0 0 1 2 2v1" stroke="currentColor" stroke-width="1.7"/></svg>`,
  link: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M10 13a5 5 0 0 0 7.07 0l3.54-3.54a5 5 0 0 0-7.07-7.07l-2.03 2.02" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/><path d="M14 11a5 5 0 0 0-7.07 0l-3.54 3.54a5 5 0 1 0 7.07 7.07l2.02-2.02" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"/></svg>`,
  external: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M14 5h5v5M19 5l-9 9M10 5H7a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2v-3" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  check: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="m5 12 4 4 10-9" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  heart: `<svg viewBox="0 0 24 24" fill="none" aria-hidden="true"><path d="M12 21s-6.7-4.35-9.33-7.02C.52 11.83.86 8.2 2.9 5.96 4.2 4.53 5.98 3.75 7.86 3.9c1.57.13 3.02.88 4.14 2.1 1.12-1.22 2.57-1.97 4.14-2.1 1.88-.15 3.66.63 4.96 2.06 2.04 2.24 2.38 5.87.23 8.02C18.7 16.65 12 21 12 21Z" stroke="currentColor" stroke-width="1.7" stroke-linejoin="round"/></svg>`,
  heartFilled: `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 21s-6.7-4.35-9.33-7.02C.52 11.83.86 8.2 2.9 5.96 4.2 4.53 5.98 3.75 7.86 3.9c1.57.13 3.02.88 4.14 2.1 1.12-1.22 2.57-1.97 4.14-2.1 1.88-.15 3.66.63 4.96 2.06 2.04 2.24 2.38 5.87.23 8.02C18.7 16.65 12 21 12 21Z"/></svg>`,
};

/* -------------------- Populate filters -------------------- */
function populateSelect(select, values, placeholder) {
  // keep first option
  select.innerHTML = '';
  const opt0 = document.createElement('option');
  opt0.value = '';
  opt0.textContent = placeholder;
  select.appendChild(opt0);
  for (const v of values) {
    const opt = document.createElement('option');
    opt.value = v;
    opt.textContent = v;
    select.appendChild(opt);
  }
}

function initFilters() {
  const districts = uniqueSorted(packages.map(p => p.district));
  const cities = uniqueSorted(packages.map(p => p.departureCity));
  const airlines = uniqueSorted(packages.map(p => p.airline));

  populateSelect(els.district, districts, 'Tous les quartiers');
  const combinedDistrict = document.createElement('option');
  combinedDistrict.value = '__AJYAD_IBRAHIM__';
  combinedDistrict.textContent = 'Ajyad + Ibrahim';
  els.district.insertBefore(combinedDistrict, els.district.options[1] || null);

  populateSelect(els.departureCity, cities, 'Toutes les villes');
  populateSelect(els.airline, airlines, 'Toutes les compagnies');

  // set day bounds as placeholders
  const days = packages.map(p => pickDisplayDates(p).days).filter(n => n > 0);
  if (days.length) {
    const min = Math.min(...days);
    const max = Math.max(...days);
    els.minDays.placeholder = String(min);
    els.maxDays.placeholder = String(max);
  }
}

/* -------------------- Filtering & Sorting -------------------- */
function getFiltered() {
  const q = normalize(state.search);
  const budget = parsePrice(state.budget);
  const minDays = state.minDays !== '' ? parseInt(state.minDays, 10) : NaN;
  const maxDays = state.maxDays !== '' ? parseInt(state.maxDays, 10) : NaN;

  let list = packages.filter(p => {
    if (q) {
      const hay = [
        p.packageName,
        p.provider,
        p.makkahHotel,
        p.district,
      ].map(normalize).join(' ');
      if (!hay.includes(q)) return false;
    }
    if (state.district) {
      if (state.district === '__AJYAD_IBRAHIM__') {
        const district = String(p.district || '');
        if (!district.startsWith('Ajyad') && !district.startsWith('Ibrahim')) return false;
      } else if (p.district !== state.district) {
        return false;
      }
    }
    if (state.departureCity && p.departureCity !== state.departureCity) return false;
    if (state.startCity && p.startCity !== state.startCity) return false;
    if (state.airline && p.airline !== state.airline) return false;
    if (state.bestOnly && !p.bestSelection) return false;
    if (state.finalOnly && !p.finalSelection) return false;
    if (state.favOnly && !favs.has(favKey(p))) return false;
    if (state.taybaOnly && !p.taybaPackage) return false;

    const days = pickDisplayDates(p).days;
    if (Number.isFinite(minDays) && days < minDays) return false;
    if (Number.isFinite(maxDays) && days > maxDays) return false;

    if (Number.isFinite(budget) && state.budget !== '') {
      const price = parsePrice(p.totalPriceSar);
      if (Number.isFinite(price) && price > budget) return false;
    }
    return true;
  });

  list.sort((a, b) => {
    switch (state.sort) {
      case 'personalized': {
        const ra = Number.isFinite(Number(a.finalSelectionRank)) ? Number(a.finalSelectionRank) : Infinity;
        const rb = Number.isFinite(Number(b.finalSelectionRank)) ? Number(b.finalSelectionRank) : Infinity;
        if (ra !== rb) return ra - rb;
        return (parsePrice(a.totalPriceSar) - parsePrice(b.totalPriceSar)) || a.packageName.localeCompare(b.packageName, 'fr');
      }
      case 'price-asc':
        return (parsePrice(a.totalPriceSar) - parsePrice(b.totalPriceSar)) || a.packageName.localeCompare(b.packageName, 'fr');
      case 'price-desc':
        return (parsePrice(b.totalPriceSar) - parsePrice(a.totalPriceSar)) || a.packageName.localeCompare(b.packageName, 'fr');
      case 'name-asc':
        return a.packageName.localeCompare(b.packageName, 'fr', { sensitivity: 'base' });
      case 'duration-asc':
        return (pickDisplayDates(a).days - pickDisplayDates(b).days) || (parsePrice(a.totalPriceSar) - parsePrice(b.totalPriceSar));
      case 'duration-desc':
        return (pickDisplayDates(b).days - pickDisplayDates(a).days) || (parsePrice(a.totalPriceSar) - parsePrice(b.totalPriceSar));
      case 'provider-asc':
        return a.provider.localeCompare(b.provider, 'fr', { sensitivity: 'base' }) || a.packageName.localeCompare(b.packageName, 'fr', { sensitivity: 'base' });
      default:
        return 0;
    }
  });

  return list;
}

/* -------------------- Rendering -------------------- */
function cardTemplate(p, index) {
  const name = escapeHtml(p.packageName);
  const provider = escapeHtml(providerShort(p.provider));
  const providerFull = escapeHtml(p.provider);
  const district = escapeHtml(p.district);
  const hotel = escapeHtml(p.makkahHotel);
  const { depDate: depDateRaw, retDate: retDateRaw, days: daysRaw } = pickDisplayDates(p);
  const days = escapeHtml(daysRaw);
  const depDate = escapeHtml(depDateRaw);
  const retDate = escapeHtml(retDateRaw);
  const depCity = escapeHtml(p.departureCity);
  const startCity = escapeHtml(p.startCity);
  const airline = escapeHtml(p.airline);
  const total = escapeHtml(formatPrice(p.totalPriceSar));
  const noFlight = escapeHtml(formatPrice(p.priceWithoutFlightSar));
  const flight = escapeHtml(formatPrice(p.flightPriceSar));
  const transportNum = Number(p.transportPrice);
  const hasTransportAmount = Number.isFinite(transportNum) && transportNum > 0;
  const transportIncluded = p.transportIncluded === true || hasTransportAmount;
  const transport = escapeHtml(formatPrice(hasTransportAmount ? transportNum : 0));
  const url = escapeHtml(p.packageUrl || '#');
  const id = `pkg-${index}`;

  const key = favKey(p);
  const isFav = favs.has(key);

  return `
  <article class="package-card" data-url="${url}">
    <div class="card-top">
      <div class="card-title-wrap">
        <h3 class="card-title">${name}</h3>
        <p class="card-provider" title="${providerFull}">${provider}</p>
      </div>
      <button class="fav-btn ${isFav ? 'is-fav' : ''}" type="button" data-action="toggle-fav" data-fav-key="${escapeHtml(key)}" data-fav-name="${name}" aria-label="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}" aria-pressed="${isFav ? 'true' : 'false'}" title="${isFav ? 'Retirer des favoris' : 'Ajouter aux favoris'}">
        ${isFav ? icons.heartFilled : icons.heart}
      </button>
    </div>

    <div class="card-body">
      <div class="info-row info-row-split">
        <span class="info-inline">
          <span class="info-icon" title="Quartier">${icons.location}</span>
          <span class="info-text"><strong>${district}</strong></span>
        </span>
        <span class="info-inline">
          <span class="info-icon" title="Hôtel à Makkah">${icons.hotel}</span>
          <span class="info-text">${hotel}</span>
        </span>
      </div>
      <div class="info-row info-row-split">
        <span class="info-inline">
          <span class="info-icon" title="Durée">${icons.calendar}</span>
          <span class="info-text">${days} jours</span>
        </span>
        <span class="info-inline">
          <span class="info-icon" title="Dates du vol">${icons.route}</span>
          <span class="info-text">${depDate} → ${retDate}</span>
        </span>
      </div>
      <div class="info-row info-row-split">
        <span class="info-inline">
          <span class="info-icon" title="Ville de départ (compagnie)">${icons.plane}</span>
          <span class="info-text">${depCity} (${airline})</span>
        </span>
        <span class="info-inline">
          <span class="info-icon" title="Ville de début">${icons.start}</span>
          <span class="info-text">${startCity}</span>
        </span>
      </div>
    </div>

    <div class="card-price-row">
      ${cardPriceTemplate({ id, total, noFlight, flight, transport, transportIncluded, infoIcon: icons.info })}
    </div>

    <div class="card-footer">
      <button class="card-btn" type="button" data-action="copy-name" data-name="${name}">
        <span class="btn-icon">${icons.copy}</span>
        <span class="btn-text">Copier nom</span>
      </button>
      <button class="card-btn" type="button" data-action="copy-link" data-url="${url}">
        <span class="btn-icon">${icons.link}</span>
        <span class="btn-text">Copier lien</span>
      </button>
      <a class="card-btn card-btn-primary" href="${url}" target="_blank" rel="noopener noreferrer" data-action="consult">
        <span class="btn-icon">${icons.external}</span>
        <span class="btn-text">Consulter</span>
      </a>
    </div>
  </article>`;
}

function render() {
  const list = getFiltered();
  const count = list.length;
  const total = packages.length;

  els.resultsCount.textContent = String(count);
  els.resultsLabel.textContent = count > 1 ? 'forfaits trouvés' : 'forfait trouvé';

  // active filters hint
  const active = countActiveFilters();
  els.activeFiltersHint.textContent = active > 0
    ? `${active} filtre${active > 1 ? 's' : ''} actif${active > 1 ? 's' : ''} sur ${total} forfaits`
    : `${total} forfaits au total`;

  if (count === 0) {
    els.grid.innerHTML = '';
    els.empty.hidden = false;
    return;
  }

  els.empty.hidden = true;
  els.grid.innerHTML = list.map((p, i) => cardTemplate(p, i)).join('');
}

/* -------------------- Helpers -------------------- */
function countActiveFilters() {
  let n = 0;
  if (state.search) n++;
  if (state.district) n++;
  if (state.departureCity) n++;
  if (state.minDays !== '') n++;
  if (state.maxDays !== '') n++;
  if (state.startCity) n++;
  if (state.airline) n++;
  if (state.budget !== '') n++;
  if (state.bestOnly) n++;
  if (state.finalOnly) n++;
  if (state.favOnly) n++;
  if (state.taybaOnly) n++;
  return n;
}

function syncClearButton() {
  els.clearSearch.classList.toggle('is-visible', state.search.length > 0);
}

function updateStateFromInputs() {
  state.search = els.search.value.trim();
  state.district = els.district.value;
  state.departureCity = els.departureCity.value;
  state.minDays = els.minDays.value;
  state.maxDays = els.maxDays.value;
  state.startCity = els.startCity.value;
  state.airline = els.airline.value;
  state.budget = els.budget.value;
  state.bestOnly = Boolean(els.bestOnly && els.bestOnly.checked);
  state.finalOnly = Boolean(els.finalOnly && els.finalOnly.checked);
  state.favOnly = Boolean(els.favOnly && els.favOnly.checked);
  state.taybaOnly = Boolean(els.taybaOnly && els.taybaOnly.checked);
  state.sort = els.sort.value;
}

function resetFilters() {
  els.search.value = '';
  els.district.value = '';
  els.departureCity.value = '';
  els.minDays.value = '';
  els.maxDays.value = '';
  els.startCity.value = '';
  els.airline.value = '';
  els.budget.value = '';
  if (els.bestOnly) els.bestOnly.checked = false;
  if (els.finalOnly) els.finalOnly.checked = false;
  if (els.favOnly) els.favOnly.checked = false;
  if (els.taybaOnly) els.taybaOnly.checked = false;
  els.sort.value = 'personalized';
  updateStateFromInputs();
  syncClearButton();
  render();
}

async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // fallback
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    try {
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      document.body.removeChild(ta);
      return false;
    }
  }
}

function showCopied(btn) {
  if (!btn) return;
  const textEl = btn.querySelector('.btn-text');
  const iconEl = btn.querySelector('.btn-icon');
  const originalText = textEl ? textEl.textContent : '';
  const originalIcon = iconEl ? iconEl.innerHTML : '';
  btn.classList.add('copied');
  if (textEl) textEl.textContent = 'Copié !';
  if (iconEl) iconEl.innerHTML = icons.check;
  setTimeout(() => {
    btn.classList.remove('copied');
    if (textEl) textEl.textContent = originalText;
    if (iconEl) iconEl.innerHTML = originalIcon;
  }, 1400);
}

function closeAllTooltips(exceptId = null) {
  document.querySelectorAll('.price-tooltip.is-open').forEach(tip => {
    if (exceptId && tip.id === exceptId) return;
    tip.classList.remove('is-open');
    const btn = document.querySelector(`[data-tooltip-btn="${tip.id.replace('-tooltip', '')}"]`);
    if (btn) btn.setAttribute('aria-expanded', 'false');
  });
}

function openFavModal({ name, nextFav }) {
  if (!els.favModal) return;
  els.favModalTitle.textContent = nextFav ? 'Ajouter aux favoris ?' : 'Retirer des favoris ?';
  els.favModalText.textContent = nextFav
    ? `« ${name} » sera enregistré dans vos favoris sur cet appareil.`
    : `« ${name} » sera retiré de vos favoris sur cet appareil.`;
  els.favModalConfirm.textContent = nextFav ? 'Ajouter' : 'Retirer';
  els.favModal.hidden = false;
}
function closeFavModal() {
  if (els.favModal) els.favModal.hidden = true;
  pendingFav = null;
}

/* -------------------- Events -------------------- */
function bindEvents() {
  // Search
  els.search.addEventListener('input', () => {
    state.search = els.search.value.trim();
    syncClearButton();
    render();
  });

  els.clearSearch.addEventListener('click', () => {
    els.search.value = '';
    state.search = '';
    syncClearButton();
    els.search.focus();
    render();
  });

  // Selects & numbers
  const onChange = () => {
    updateStateFromInputs();
    render();
  };
  [els.district, els.departureCity, els.minDays, els.maxDays, els.startCity, els.airline, els.budget, els.sort]
    .forEach(el => {
      el.addEventListener('change', onChange);
      el.addEventListener('input', onChange);
    });
  if (els.bestOnly) {
    els.bestOnly.addEventListener('change', onChange);
  }
  if (els.finalOnly) {
    els.finalOnly.addEventListener('change', onChange);
  }
  if (els.favOnly) {
    els.favOnly.addEventListener('change', onChange);
  }
  if (els.taybaOnly) {
    els.taybaOnly.addEventListener('change', onChange);
  }

  // Toggle extra filters
  els.toggleBtn.addEventListener('click', () => {
    state.extraOpen = !state.extraOpen;
    els.extra.classList.toggle('is-open', state.extraOpen);
    els.toggleBtn.setAttribute('aria-expanded', String(state.extraOpen));
    els.toggleBtn.classList.toggle('is-open', state.extraOpen);
    els.toggleBtn.title = state.extraOpen ? 'Masquer les filtres' : 'Afficher plus de filtres';
    els.toggleBtn.setAttribute('aria-label', state.extraOpen ? 'Masquer les filtres' : 'Afficher plus de filtres');
  });

  // Reset
  els.resetBtn.addEventListener('click', resetFilters);
  els.emptyResetBtn.addEventListener('click', resetFilters);

  // Favorites modal
  if (els.favModalCancel) {
    els.favModalCancel.addEventListener('click', closeFavModal);
  }
  if (els.favModalConfirm) {
    els.favModalConfirm.addEventListener('click', () => {
      if (!pendingFav) return closeFavModal();
      if (pendingFav.nextFav) favs.add(pendingFav.key);
      else favs.delete(pendingFav.key);
      saveFavs(favs);
      closeFavModal();
      render();
    });
  }
  if (els.favModal) {
    els.favModal.addEventListener('click', (e) => {
      if (e.target === els.favModal) closeFavModal();
    });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.favModal && !els.favModal.hidden) closeFavModal();
  });

  // Card actions (delegation)
  els.grid.addEventListener('click', async (e) => {
    const favBtn = e.target.closest('[data-action="toggle-fav"]');
    if (favBtn) {
      e.preventDefault();
      e.stopPropagation();
      const key = favBtn.getAttribute('data-fav-key') || '';
      const name = favBtn.getAttribute('data-fav-name') || 'Ce forfait';
      const isFav = favs.has(key);
      pendingFav = { key, name, nextFav: !isFav };
      openFavModal(pendingFav);
      return;
    }

    const tooltipBtn = e.target.closest('[data-tooltip-btn]');
    if (tooltipBtn) {
      e.preventDefault();
      e.stopPropagation();
      const id = tooltipBtn.getAttribute('data-tooltip-btn');
      const tooltip = document.getElementById(`${id}-tooltip`);
      if (!tooltip) return;
      const isOpen = tooltip.classList.contains('is-open');
      closeAllTooltips();
      if (!isOpen) {
        tooltip.classList.add('is-open');
        tooltipBtn.setAttribute('aria-expanded', 'true');
      } else {
        tooltipBtn.setAttribute('aria-expanded', 'false');
      }
      return;
    }

    const copyNameBtn = e.target.closest('[data-action="copy-name"]');
    if (copyNameBtn) {
      e.preventDefault();
      const name = copyNameBtn.getAttribute('data-name') || '';
      const ok = await copyToClipboard(name);
      if (ok) showCopied(copyNameBtn);
      return;
    }

    const copyLinkBtn = e.target.closest('[data-action="copy-link"]');
    if (copyLinkBtn) {
      e.preventDefault();
      const url = copyLinkBtn.getAttribute('data-url') || '';
      const ok = await copyToClipboard(url);
      if (ok) showCopied(copyLinkBtn);
      return;
    }
  });

  // Close tooltip on outside click
  document.addEventListener('click', (e) => {
    if (e.target.closest('.price-info-wrap')) return;
    closeAllTooltips();
  });

  // Close on Escape
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeAllTooltips();
  });
}

/* -------------------- Init -------------------- */
initFilters();
bindEvents();
syncClearButton();
render();
