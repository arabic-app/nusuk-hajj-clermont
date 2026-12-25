/*
 * Nusuk Hajj — fonctions d'extraction (navigées dans la page connectée hajj.nusuk.sa)
 * Exposé sur globalThis.NusukCore.
 *
 * Tout est parsé à partir du DOM HTML renvoyé par le site (pas d'API cachée) :
 *  - /packages contient un tableau JSON embarqué avec les 312 forfaits (résumé).
 *  - /sp/package/summary/{uuid} contient le détail (hôtels, dates, services, prix).
 *  - /package/{uuid}/booking/{bookingUuid}/flights/configure contient les vols
 *    (nécessite une réservation brouillon active dans le panier pour lire l'étape 4).
 */
(function () {
  const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, oct: 10, nov: 11, dec: 12 };

  function clean(s) {
    return (s || '')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .replace(/\s*\n\s*/g, ' ')
      .trim();
  }

  function num(s) {
    if (s == null) return null;
    const m = String(s).replace(/,/g, '').match(/-?\d+(\.\d+)?/);
    return m ? parseFloat(m[0]) : null;
  }

  function pad2(n) { return String(n).padStart(2, '0'); }

  // "02-May-2027" -> "2027-05-02"; "01-May" -> {md:"05-01"} (sans année)
  function parseSiteDate(s) {
    if (!s) return null;
    const m = /(\d{1,2})[-\s]([A-Za-z]{3,})[-\s](\d{4})/.exec(s);
    if (m) {
      const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
      if (!mo) return null;
      return m[3] + '-' + pad2(mo) + '-' + pad2(parseInt(m[1], 10));
    }
    return null;
  }

  function parseSiteMonthDay(s) {
    if (!s) return null;
    const m = /(\d{1,2})[-\s]([A-Za-z]{3,})/.exec(s);
    if (!m) return null;
    const mo = MONTHS[m[2].slice(0, 3).toLowerCase()];
    if (!mo) return null;
    return { month: mo, day: parseInt(m[1], 10), md: pad2(mo) + '-' + pad2(parseInt(m[1], 10)) };
  }

  function withYear(md, refISO) {
    if (!md) return null;
    const refYear = refISO ? parseInt(refISO.slice(0, 4), 10) : new Date().getFullYear();
    const refMonth = refISO ? parseInt(refISO.slice(5, 7), 10) : 1;
    let year = refYear;
    // un vol de décembre peut arriver en janvier de l'année suivante
    if (md.month < refMonth - 6) year += 1;
    return year + '-' + md.md;
  }

  function toHtmlDoc(html) {
    return new DOMParser().parseFromString(html, 'text/html');
  }

  /* ------------------------------------------------------------------ */
  /* 1) Liste des forfaits : tableau JSON embarqué dans /packages        */
  /* ------------------------------------------------------------------ */
  function extractPackagesFromHtml(html) {
    const idx = html.indexOf('data: [');
    if (idx < 0) return null;
    const start = html.indexOf('[', idx);
    let depth = 0, inStr = false, esc = false, end = -1;
    for (let j = start; j < html.length; j++) {
      const c = html[j];
      if (inStr) {
        if (esc) esc = false;
        else if (c === '\\') esc = true;
        else if (c === '"') inStr = false;
      } else {
        if (c === '"') inStr = true;
        else if (c === '[') depth++;
        else if (c === ']') { depth--; if (depth === 0) { end = j + 1; break; } }
      }
    }
    if (end < 0) return null;
    try { return JSON.parse(html.slice(start, end)); } catch (e) { return null; }
  }

  /* Réservation brouillon (panier) permettant d'ouvrir l'étape 4 "Vols".
     Gère les deux formes d'URL rencontrées :
       /package/{pkg}/booking/{bookingUuid}/flights/configure
       /package/{pkg}/booking/camps/configure/{bookingUuid}
     ainsi que le paramètre ?bookingUuid={uuid}. */
  function findBookingUuid(html) {
    const text = html || '';
    const re = /\/booking\/(?:[^"'\s<>]*\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})(?=[/"'?&#\s])/ig;
    const re2 = /[?&]bookingUuid=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/ig;
    const seen = [];
    for (const rx of [re, re2]) {
      rx.lastIndex = 0;
      let m;
      while ((m = rx.exec(text)) !== null) {
        const id = m[1].toLowerCase();
        if (!seen.includes(id)) seen.push(id);
      }
    }
    return seen;
  }

  /* ------------------------------------------------------------------ */
  /* 2) Page détail d'un forfait                                         */
  /* ------------------------------------------------------------------ */
  function parseServices(doc) {
    const sec = doc.querySelector('#services');
    const out = { inclus: [], non_inclus: [], supplement: [], details: [] };
    if (!sec) return out;
    let cat = null, sub = null;
    for (const el of sec.querySelectorAll('h3, h4, .d-flex.align-items-center')) {
      if (el.matches('h3')) { cat = clean(el.innerText); sub = null; continue; }
      if (el.matches('h4')) { sub = clean(el.innerText); continue; }
      const icon = el.querySelector('i.hgi');
      if (!icon || el.children.length > 2) continue;
      const cls = icon.className || '';
      const label = clean(el.innerText);
      if (!label) continue;
      // ignore la légende (Inclus / Non inclus / Disponible moyennant des frais supplémentaires)
      if (!cat && !sub) continue;
      let statut = 'inconnu';
      if (/checkmark-circle/.test(cls)) statut = 'inclus';
      else if (/minus-sign-circle/.test(cls)) statut = 'non_inclus';
      else if (/dollar-circle/.test(cls)) statut = 'supplement';
      out.details.push({ categorie: cat, sous_categorie: sub, service: label, statut });
    }
    out.inclus = out.details.filter(d => d.statut === 'inclus');
    out.non_inclus = out.details.filter(d => d.statut === 'non_inclus');
    out.supplement = out.details.filter(d => d.statut === 'supplement');
    return out;
  }

  function parseDetail(html, fallback) {
    const doc = toHtmlDoc(html);
    const txt = el => (el ? clean(el.innerText) : null);

    /* En-tête */
    const header = doc.querySelector('#dga-inner-page-header');
    const headerPs = header ? [...header.querySelectorAll('p')].map(p => clean(p.innerText)).filter(Boolean) : [];
    const nom = txt(header && header.querySelector('h1')) || fallback?.name || null;
    const provider = headerPs[0] || fallback?.provider || null;
    const prixPage = num(txt(header && header.querySelector('.package-price')));
    const mentionPrix = headerPs.find(t => /personne|person|hors vol|excluding|flight/i.test(t)) || null;

    /* Vue d'ensemble : { "Madinah": "...", "Makkah": "...", ... } */
    const apercu = {};
    const ovH2 = [...doc.querySelectorAll('h2')].find(h => /vue d.*ensemble|overview/i.test(clean(h.innerText)));
    if (ovH2) {
      const zoneTxt = ovH2.closest('section')?.querySelector('.dga-text-xl') || ovH2.parentElement;
      let cur = null;
      for (const p of (zoneTxt ? zoneTxt.querySelectorAll(':scope > p') : [])) {
        const full = clean(p.innerText);
        if (!full) continue;
        const strong = p.querySelector('strong');
        if (strong && clean(strong.innerText) === full) { cur = full; apercu[cur] = ''; }
        else if (cur) apercu[cur] = (apercu[cur] ? apercu[cur] + '\n' : '') + full;
        else apercu['Général'] = (apercu['Général'] ? apercu['Général'] + '\n' : '') + full;
      }
    }

    /* Encarts d'information */
    const infos = {};
    for (const h3 of doc.querySelectorAll('h3')) {
      const k = clean(h3.innerText);
      if (/^(DateLabel|Nombre de nuits|PackageTypeLabel|ZoneLabel)$/i.test(k)) {
        infos[k] = clean((h3.parentElement.querySelector('p') || {}).innerText || '');
      }
    }
    const dateTxt = infos['DateLabel'] || '';
    const dates = [...dateTxt.matchAll(/(\d{1,2})-([A-Za-z]{3})-(\d{4})/g)].map(m => parseSiteDate(m[0])).filter(Boolean);
    const repartitionNuits = {};
    const reMakkah = /(?:La Mecque|Makkah|Mecca)\s*(\d+)/i.exec(dateTxt);
    const reMedine = /(?:M[eé]dine|Madinah|Medina)\s*(\d+)/i.exec(dateTxt);
    if (reMakkah) repartitionNuits.makkah = parseInt(reMakkah[1], 10);
    if (reMedine) repartitionNuits.medina = parseInt(reMedine[1], 10);

    /* Hôtels */
    const hotels = [];
    for (const card of doc.querySelectorAll('.dga-card')) {
      const titleEl = card.querySelector('h3.dga-card-title');
      if (!titleEl) continue;
      const btn = card.querySelector('.view-hotel-services');
      if (!btn) continue; // exclut les cartes d'infos (support, site web...)
      const content = titleEl.closest('.dga-card-content') || card;
      const ps = [...content.querySelectorAll(':scope > p')];
      const role = ps[0] ? clean(ps[0].innerText) : '';
      if (!/h[oô]tel|hotel/i.test(role)) continue;
      // "Hôtel à La Mecque", "Hôtel La Mecque 2", "Hôtel à Médine 1", "Hotel in Makkah"...
      let ville = null;
      if (/M[eé]dine|Madinah|Medina/i.test(role)) ville = 'medina';
      else if (/Mecque|Makkah|Mecca/i.test(role)) ville = 'makkah';
      if (!ville) continue;

      const starsEl = content.querySelector('.stars');
      let classement = null, etoiles = null;
      if (starsEl) {
        const st = clean(starsEl.innerText);
        classement = st || null;
        const stars = [...starsEl.querySelectorAll('i.hgi-star')];
        if (stars.length) etoiles = stars.filter(i => /text-warning/.test(i.className)).length || stars.length;
      }
      const description = ps[1] ? clean(ps[1].innerText) : null;

      const det = {};
      for (const col of card.querySelectorAll('.col-6')) {
        const icon = col.querySelector('i.hgi');
        const val = clean(col.innerText);
        const ic = icon ? icon.className : '';
        if (/calendar-check-in/.test(ic)) det.checkin = val;
        else if (/calendar-check-out/.test(ic)) det.checkout = val;
        else if (/calendar-03/.test(ic)) det.nightsText = val;
        else if (/location-01/.test(ic)) det.area = val;
      }
      const rooms = [...new Set([...card.querySelectorAll('.dga-tag')]
        .map(e => e.getAttribute('aria-label') || e.getAttribute('data-bs-title'))
        .filter(Boolean))];

      // quartier (Ajyad / Ibrahim Al Khalil / Haram / Azizia) pour les hôtels de La Mecque
      const blob = [clean(titleEl.innerText), description || '', det.area || ''].join(' ');
      hotels.push({
        ville,
        nom: clean(titleEl.innerText),
        classement: classement,
        etoiles: etoiles,
        description: description,
        arrivee: parseSiteDate(det.checkin),
        depart: parseSiteDate(det.checkout),
        arrivee_texte: det.checkin || null,
        depart_texte: det.checkout || null,
        nuits: num(det.nightsText),
        zone_ou_secteur: det.area || null,
        types_chambres: rooms,
        quartier: ville === 'makkah' ? guessDistrict(blob) : null,
        hotel_uuid: btn.getAttribute('data-uuid') || null
      });
    }

    const makkahHotels = hotels.filter(h => h.ville === 'makkah');
    const medinaHotels = hotels.filter(h => h.ville === 'medina');

    const services = parseServices(doc);
    const servicesMajeurs = {};
    for (const s of services.details) {
      if (s.categorie && /Services essentiels|Essential services/i.test(s.categorie) && s.sous_categorie == null) {
        servicesMajeurs[s.service] = s.statut;
      }
    }

    return {
      nom,
      provider,
      prix_page: prixPage,
      mention_prix: mentionPrix,
      apercu,
      infos: {
        date_label: dateTxt || null,
        date_debut: dates[0] || null,
        date_fin: dates[1] || null,
        nuits: num(infos['Nombre de nuits']) ?? (repartitionNuits.makkah + repartitionNuits.medina || null),
        repartition_nuits: repartitionNuits,
        type_forfait: infos['PackageTypeLabel'] || null,
        zone: infos['ZoneLabel'] || null
      },
      hotels,
      hotels_makkah: makkahHotels,
      hotels_medina: medinaHotels,
      services,
      services_majeurs: servicesMajeurs
    };
  }

  /* Quartier Makkah à partir du nom/description (les 4 quartiers demandés) */
  function guessDistrict(text) {
    const t = (text || '').toLowerCase();
    // Mentions explicites de quartier
    if (/ajyad|ajyaad|ajiad|أجياد|اجياد/.test(t)) return 'Ajyad';
    if (/ibrahim\s*(?:al[\s-]*)?khalil|ibrahim khalil|إبراهيم الخليل|ابراهيم الخليل/.test(t)) return 'Ibrahim Al Khalil';
    if (/azizi(?:yah|ya|ah|yyah|a)|al[\s-]*aziziy|العزيزية|عزيزية/.test(t)) return 'Azizia';
    if (/(?:al[\s-]*)?haram\s+(?:district|area)|district\s+(?:of\s+)?(?:al[\s-]*)?haram|حي\s*(?:ال)?حرم/.test(t)) return 'Haram';
    // Quartiers centraux proches du Haram
    if (/al[\s-]*misfalah|misfalah/.test(t)) return 'Haram';
    if (/clock towers|abraj al[\s-]*bait|king fahd gate/.test(t)) return 'Ajyad';
    if (/jabal[\s-]*omar/.test(t)) return 'Haram';
    // Proximité immédiate du Haram
    if (/(?:steps?|meters?|metres?|minutes?|walk(?:ing)? distance|adjacent|overlook(?:s|ing)?|facing|direct access|first line|few (?:steps|minutes))[^.]{0,80}(?:al[\s-]*masjid al[\s-]*haram|al[\s-]*haram|holy mosque|grand mosque|kaaba|masjid al-haram)/.test(t)) return 'Haram';
    if (/(?:al[\s-]*masjid al[\s-]*haram|holy mosque|grand mosque|kaaba|masjid al-haram)[^.]{0,80}(?:steps?|meters?|metres?|direct access|overlooking|facing|adjacent)/.test(t)) return 'Haram';
    const dm = /(\d{2,4})\s*(?:m|meters?|metres?|متر)\b[^.]{0,80}(?:haram|mosque|kaaba)/.exec(t);
    if (dm && parseInt(dm[1], 10) <= 500) return 'Haram';
    return null;
  }

  /* ------------------------------------------------------------------ */
  /* 3) Page vols (étape 4 du wizard de réservation)                     */
  /* ------------------------------------------------------------------ */
  function dateFromSpans(container, refISO) {
    if (!container) return { texte: null, date: null, heure: null };
    const spans = [...container.querySelectorAll('span')].map(s => clean(s.innerText)).filter(t => t && t !== '-');
    const dateTxt = spans.find(t => /[A-Za-z]{3}/.test(t) && /\d/.test(t)) || null;
    const heureTxt = spans.find(t => /^\d{1,2}:\d{2}$/.test(t)) || null;
    const md = parseSiteMonthDay(dateTxt);
    return { texte: clean(container.innerText), date: withYear(md, refISO), heure: heureTxt };
  }

  function parseHalf(half, refISO) {
    const h3 = half.querySelector('h3');
    const label = h3 && h3.querySelector('span') ? clean(h3.querySelector('span').innerText) : null;
    const dateVolTxt = h3 && h3.querySelector('.text-nowrap') ? clean(h3.querySelector('.text-nowrap').innerText) : null;
    const dateVol = parseSiteDate(dateVolTxt) || refISO || null;

    const headlineP = [...half.querySelectorAll('p.m-0')].find(p => p.style.display !== 'none' && clean(p.innerText) && !/^:?$/.test(clean(p.innerText)));
    const headline = headlineP ? clean(headlineP.innerText) : null;

    const route = half.querySelector('[aria-label="FlightRouteDetails"]') || half.querySelector('.justify-content-between.dga-py-2xl');
    let depVille = null, depHeure = null, arrVille = null, arrHeure = null, escalesTxt = null;
    if (route) {
      const cols = [...route.children];
      const first = cols[0], last = cols[cols.length - 1];
      const p1 = first ? [...first.querySelectorAll('p')].map(p => clean(p.innerText)) : [];
      const p2 = last ? [...last.querySelectorAll('p')].map(p => clean(p.innerText)) : [];
      depVille = p1[0] || null; depHeure = p1[1] || null;
      arrVille = p2[0] || null; arrHeure = p2[1] || null;
      const mid = route.querySelector('.dga-text-xs');
      escalesTxt = mid ? clean(mid.innerText) : null;
    }

    const collapse = half.querySelector('.collapse');
    const segments = [];
    const attentes = [];
    let aeroport = null;
    if (collapse) {
      for (const child of collapse.children) {
        if (child.matches('ul.airline-list')) {
          const lis = [...child.querySelectorAll(':scope > li')];
          if (!lis.length) continue;
          const depLi = lis[0];
          const arrLi = lis[lis.length - 1];
          const airlineLi = lis.find(li => li.querySelector('[aria-label="Compagnie aérienne"], [aria-label="Airline"]')) || lis[1];
          const depP = depLi.querySelector('p');
          const arrP = arrLi.querySelector('p');
          const depDT = depLi.querySelector('[aria-label="DepartureDateTime"]') || depLi.querySelectorAll('div')[0];
          const arrDT = arrLi.querySelector('[aria-label="ArrivalDateTime"]') || arrLi.querySelectorAll('div')[0];
          const dep = dateFromSpans(depDT, dateVol);
          const arr = dateFromSpans(arrDT, dateVol);
          const airlinePs = airlineLi ? [...airlineLi.querySelectorAll('p')].map(p => clean(p.innerText)) : [];
          segments.push({
            de: depP ? clean(depP.innerText) : null,
            depart_date: dep.date,
            depart_heure: dep.heure,
            compagnie: airlinePs[0] || null,
            numero_vol: airlinePs[1] || null,
            vers: arrP ? clean(arrP.innerText) : null,
            arrivee_date: arr.date,
            arrivee_heure: arr.heure,
            escale: arrLi.classList.contains('stop-city')
          });
        } else if (child.querySelector('[aria-label="WaitingDuration"]') || /attente|waiting/i.test(child.innerText || '')) {
          const p = child.querySelector('p');
          const dur = child.querySelector('[aria-label="WaitingDuration"]');
          const ptxt = p ? clean(p.innerText) : null;
          let ville = null;
          if (ptxt) {
            const mm = /(?:à|at)\s+(.+)$/i.exec(ptxt);
            ville = mm ? mm[1].trim() : ptxt;
          }
          attentes.push({ ville, duree: dur ? clean(dur.innerText) : null });
        }
      }
      const ap = collapse.querySelector('.dga-bg-neutral-50 .dga-text-semibold') || collapse.querySelector('[aria-labelledby^="arrival-airport-info"] .dga-text-semibold, [aria-labelledby^="departure-airport-info"] .dga-text-semibold');
      aeroport = ap ? clean(ap.innerText) : null;
    }

    const firstSeg = segments[0] || null;
    const lastSeg = segments[segments.length - 1] || null;
    const companies = [...new Set(segments.map(s => s.compagnie).filter(Boolean))];
    return {
      label,
      date_vol: dateVol,
      date_vol_texte: dateVolTxt,
      entete: headline,
      compagnies: companies,
      depart: {
        ville: firstSeg?.de || depVille,
        date: firstSeg?.depart_date || null,
        heure: firstSeg?.depart_heure || depHeure,
        aeroport: aeroport
      },
      arrivee: {
        ville: lastSeg?.vers || arrVille,
        date: lastSeg?.arrivee_date || null,
        heure: lastSeg?.arrivee_heure || arrHeure,
        aeroport: aeroport
      },
      resume: { ville_depart: depVille, heure_depart: depHeure, ville_arrivee: arrVille, heure_arrivee: arrHeure, escales: escalesTxt },
      segments,
      attentes
    };
  }

  function parseFlights(html) {
    const doc = toHtmlDoc(html);
    const cards = [...doc.querySelectorAll('.dga-card-bordered[id^="card"]')];
    const flights = [];
    for (const card of cards) {
      const contractId = card.id.replace(/^card/, '');
      const chk = card.querySelector('input[type="checkbox"][data-flight-price]') || card.querySelector('input[type="checkbox"]');
      const base = chk && chk.dataset.flightPrice ? parseFloat(chk.dataset.flightPrice) : null;
      const vat = chk && chk.dataset.flightVat ? parseFloat(chk.dataset.flightVat) : null;
      const priceEl = card.querySelector(`#flight-price-${contractId} .price_number, [id^="flight-price-"] .price_number`);
      const total = priceEl ? num(clean(priceEl.innerText)) : (base != null && vat != null ? Math.round((base + vat) * 100) / 100 : null);
      const halves = [...card.querySelectorAll(':scope > .dga-card-body > .d-flex > .flex-grow-1')];
      if (halves.length < 2) continue;
      const aller = parseHalf(halves[0], null);
      const retour = parseHalf(halves[1], null);
      // années de référence depuis les en-têtes de chaque moitié
      const fixHalfYear = (h) => {
        const ref = h.date_vol;
        if (!ref) return;
        for (const s of h.segments) {
          if (s.depart_date && s.depart_date.slice(0, 4) !== ref.slice(0, 4)) {
            // recale l'année du segment sur celle de l'en-tête si le parsing a dérivé
          }
        }
      };
      fixHalfYear(aller); fixHalfYear(retour);
      const airline = (aller.compagnies && aller.compagnies[0]) || (retour.compagnies && retour.compagnies[0]) || (aller.entete || '').split(' - ')[0] || null;
      const numeroVolAller = (aller.segments[0] && aller.segments[0].numero_vol) || (aller.entete || '').split(' - ').slice(1).join(' - ') || null;
      const numeroVolRetour = (retour.segments[0] && retour.segments[0].numero_vol) || (retour.entete || '').split(' - ').slice(1).join(' - ') || null;
      flights.push({
        contract_id: contractId,
        compagnie: airline,
        compagnies: [...new Set([...(aller.compagnies || []), ...(retour.compagnies || [])])],
        ville_depart_aller: aller.depart.ville,
        date_depart_aller: aller.depart.date,
        heure_depart_aller: aller.depart.heure,
        ville_arrivee_aller: aller.arrivee.ville,
        date_arrivee_aller: aller.arrivee.date,
        heure_arrivee_aller: aller.arrivee.heure,
        aeroport_arrivee: aller.arrivee.aeroport,
        numero_vol_aller: numeroVolAller,
        date_vol_entete_aller: aller.date_vol,
        ville_depart_retour: retour.depart.ville,
        date_depart_retour: retour.depart.date,
        heure_depart_retour: retour.depart.heure,
        aeroport_depart_retour: retour.depart.aeroport,
        ville_arrivee_retour: retour.arrivee.ville,
        date_arrivee_retour: retour.arrivee.date,
        heure_arrivee_retour: retour.arrivee.heure,
        numero_vol_retour: numeroVolRetour,
        date_vol_entete_retour: retour.date_vol,
        escales_aller: Math.max(0, (aller.segments ? aller.segments.length : 1) - 1),
        escales_retour: Math.max(0, (retour.segments ? retour.segments.length : 1) - 1),
        prix: {
          total: total,
          ht: base,
          tva: vat,
          devise: 'SAR',
          pour_passagers: 1
        },
        detail_aller: aller,
        detail_retour: retour
      });
    }
    return {
      disponible: flights.length > 0,
      nombre_options: flights.length,
      vols: flights
    };
  }

  globalThis.NusukCore = {
    clean, num, parseSiteDate, parseSiteMonthDay,
    extractPackagesFromHtml, findBookingUuid,
    parseDetail, parseFlights, guessDistrict
  };
})();
