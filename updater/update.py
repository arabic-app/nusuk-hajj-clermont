#!/usr/bin/env python3
"""Mise à jour complète de nusuk_packages_full.json depuis hajj.nusuk.sa.

Principe
--------
1. S'assure que le serveur d'ingestion local (updater/ingest_server.py) tourne.
2. Pilote le vrai navigateur Chrome connecté via la CLI `browse` (extension browse)
   sur un onglet déjà connecté à https://hajj.nusuk.sa. Toutes les requêtes HTTP
   sont faites same-origin DANS la page (fetch), donc avec la session et les cookies
   de l'utilisateur ; aucun mot de passe n'est manipulé.
3. Récupère :
   - la liste des forfaits (/packages, tableau JSON embarqué) ;
   - le détail de chaque forfait (/sp/package/summary/{uuid}) ;
   - les vols de chaque forfait (/package/{uuid}/booking/{booking}/flights/configure)
     en réutilisant la réservation brouillon active détectée dans /packages.
4. Envoie les lots au serveur local (upsert par uuid, sans doublons).
5. Reconstruit le JSON final via updater/build_json.py.

Prérequis
---------
- Chrome (ou navigateur Chromium) connecté à l'extension `browse`, avec un onglet
  ouvert et connecté sur https://hajj.nusuk.sa (session Hajj active).
- Une réservation brouillon active dans le panier (l'étape Vols du site n'est
  accessible que depuis une réservation commencée : choisir un forfait -> Réserver
  -> avancer jusqu'à l'étape Vols, sans valider de paiement).
- `browse` disponible dans le PATH ou dans ~/.local/bin/browse.

Usage
-----
    python3 updater/update.py
    python3 updater/update.py --tab 595900970
    python3 updater/update.py --sans-vols          # liste + détails seulement
    python3 updater/update.py --limite 3           # test rapide sur 3 forfaits
    python3 updater/update.py --out ../nusuk_packages_full.json
"""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent
CACHE = ROOT / "cache"
CACHE.mkdir(exist_ok=True)
CORE_JS = ROOT / "nusuk_core.js"
BUILD_SCRIPT = ROOT / "build_json.py"
INGEST_SCRIPT = ROOT / "ingest_server.py"
SITE = "https://hajj.nusuk.sa"
DEFAULT_OUT = ROOT.parent / "nusuk_packages_full.json"

CHUNK_PACKAGES = 40   # ~45 Ko par lot
CHUNK_DETAILS = 12    # ~45 Ko par lot
CHUNK_FLIGHTS = 3     # ~75 Ko par lot (limite browse eval : 100 Ko)


class UpdateError(RuntimeError):
    pass


# --------------------------------------------------------------------------- #
# Serveur d'ingestion local
# --------------------------------------------------------------------------- #
def http_ping(port: int) -> bool:
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/ping", timeout=2) as r:
            return r.read().strip() == b"pong"
    except Exception:
        return False


def ensure_server(port: int) -> None:
    if http_ping(port):
        return
    log = (CACHE / "server.log").open("a", encoding="utf-8")
    proc = subprocess.Popen(
        [sys.executable, str(INGEST_SCRIPT), str(port)],
        cwd=str(ROOT),
        stdout=log,
        stderr=subprocess.STDOUT,
        start_new_session=True,
    )
    for _ in range(50):
        if http_ping(port):
            print(f"[serveur] serveur d'ingestion démarré (pid {proc.pid}, port {port})")
            return
        if proc.poll() is not None:
            break
        time.sleep(0.1)
    raise UpdateError(f"Impossible de démarrer le serveur d'ingestion sur le port {port} (voir {CACHE / 'server.log'}).")


def post_items(port: int, kind: str, items: list) -> str:
    if not items:
        return ""
    body = json.dumps(items, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        f"http://127.0.0.1:{port}/{kind}",
        data=body,
        headers={"Content-Type": "application/json; charset=utf-8"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as r:
            return r.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        raise UpdateError(f"POST /{kind} refusé ({exc.code}) : {exc.read().decode('utf-8', 'replace')[:300]}")


# --------------------------------------------------------------------------- #
# Pilotage du navigateur via `browse`
# --------------------------------------------------------------------------- #
def find_browse() -> str:
    exe = shutil.which("browse")
    if exe:
        return exe
    candidate = Path.home() / ".local" / "bin" / "browse"
    if candidate.is_file() and os.access(candidate, os.X_OK):
        return str(candidate)
    raise UpdateError("CLI `browse` introuvable (PATH ou ~/.local/bin/browse). Installer l'extension browse puis réessayer.")


def run_browse(browse: str, args: list[str], timeout: float = 60):
    try:
        proc = subprocess.run([browse, *args], capture_output=True, text=True, timeout=timeout)
    except subprocess.TimeoutExpired as exc:
        raise UpdateError(f"Commande browse expirée après {timeout:.0f}s ({' '.join(args[:2])}).") from exc
    if proc.returncode != 0:
        msg = (proc.stderr or proc.stdout or "").strip()
        raise UpdateError(f"browse {' '.join(args[:2])} a échoué : {msg[:600]}")
    out = (proc.stdout or "").strip()
    if not out:
        return None
    try:
        return json.loads(out)
    except json.JSONDecodeError:
        # browse peut préfixer/suffixer par des lignes non JSON : tenter la dernière ligne JSON
        for line in reversed(out.splitlines()):
            line = line.strip()
            if line.startswith(("{", "[", '"')) or line in ("null", "true", "false"):
                try:
                    return json.loads(line)
                except json.JSONDecodeError:
                    continue
        raise UpdateError(f"Sortie browse non JSON : {out[:300]}")


def list_tabs(browse: str) -> list[dict]:
    data = run_browse(browse, ["tabs"], timeout=30)
    if isinstance(data, dict):
        return data.get("tabs", [])
    return data if isinstance(data, list) else []


def choose_tab(browse: str, tab_arg: str | None) -> str:
    if tab_arg:
        return str(tab_arg)
    tabs = list_tabs(browse)
    candidates = []
    for t in tabs:
        if not isinstance(t, dict):
            continue
        url = str(t.get("url") or "")
        if "hajj.nusuk.sa" in url:
            score = 2 if "/packages" in url else 1
            candidates.append((score, t))
    if not candidates:
        raise UpdateError(
            "Aucun onglet hajj.nusuk.sa trouvé dans le navigateur connecté à browse. "
            "Ouvrez https://hajj.nusuk.sa/packages dans votre Chrome connecté, connectez-vous, "
            "puis relancez (ou indiquez --tab <id>)."
        )
    candidates.sort(key=lambda x: -x[0])
    t = candidates[0][1]
    tab = t.get("tab") or t.get("id")
    print(f"[navigateur] onglet {tab} : {t.get('title') or ''} ({t.get('url')})")
    return str(tab)


def eval_js(browse: str, tab: str, expression: str, timeout_s: float = 120):
    data = run_browse(
        browse,
        ["eval", str(tab), expression, "--timeout", str(int(timeout_s * 1000))],
        timeout=timeout_s + 30,
    )
    return data


def install_core(browse: str, tab: str) -> None:
    core = CORE_JS.read_text(encoding="utf-8")
    expr = core + '\n; (typeof globalThis.NusukCore === "object" && typeof globalThis.NusukCore.parseDetail === "function") ? "core:ok" : "core:manquant";'
    res = eval_js(browse, tab, expr, timeout_s=20)
    if res != "core:ok":
        raise UpdateError(f"Installation de NusukCore dans la page impossible (réponse : {res!r}).")


# --------------------------------------------------------------------------- #
# Expressions JS exécutées dans la page connectée
# --------------------------------------------------------------------------- #
JS_PACKAGES = r"""
(async () => {
  const C = globalThis.NusukCore;
  if (!C) return { error: 'core_non_installe' };
  let resp = null, html = '', arr = null, bookings = [];
  // Le panier (et donc le lien de réservation) peut mettre un instant à apparaître selon la session : 3 essais.
  for (let i = 0; i < 3; i++) {
    if (i > 0) {
      try { await fetch('https://hajj.nusuk.sa/applicants/booking/all', { cache: 'no-store', credentials: 'include' }); } catch (e) {}
      await new Promise(res => setTimeout(res, 800));
    }
    resp = await fetch('https://hajj.nusuk.sa/packages', { cache: 'no-store', credentials: 'include' });
    html = await resp.text();
    arr = C.extractPackagesFromHtml(html);
    bookings = C.findBookingUuid(html);
    if (arr && arr.length && bookings.length) break;
  }
  const url = (resp && resp.url) || '';
  const looksLogin = /login|connexion|signin|auth/i.test(url) || (!arr && /mot de passe|password|se connecter|sign in/i.test(html));
  if (!arr || !arr.length) {
    const m = html.match(/<title[^>]*>([^<]*)<\/title>/i);
    return { error: looksLogin ? 'session_expiree' : 'packages_non_parses', url, status: resp ? resp.status : null, title: m ? m[1].trim() : null, len: html.length };
  }
  // On ne conserve que les champs utiles (les enregistrements bruts contiennent de longues descriptions HTML).
  const pick = p => ({
    availabilityStatus: p.availabilityStatus, campId: p.campId, endDate: p.endDate,
    housingZoneId: p.housingZoneId, housingZoneNameAr: p.housingZoneNameAr, housingZoneNameEn: p.housingZoneNameEn,
    id: p.id, isPreferred: p.isPreferred, madinahGroundCenterId: p.madinahGroundCenterId,
    makkahGroundCenterId: p.makkahGroundCenterId, makkahRating: p.makkahRating,
    nameAr: p.nameAr, nameEn: p.nameEn, packageCategoryId: p.packageCategoryId,
    packageCategoryName: p.packageCategoryName, packageDurationDays: p.packageDurationDays,
    packageType: p.packageType, price: p.price, serviceProviderId: p.serviceProviderId,
    serviceProviderNameAr: p.serviceProviderNameAr, serviceProviderNameEn: p.serviceProviderNameEn,
    startDate: p.startDate, totalPrice: p.totalPrice, uuid: p.uuid, vat: p.vat,
    zoneNameAr: p.zoneNameAr, zoneNameEn: p.zoneNameEn
  });
  const compactPackages = arr.map(pick);
  globalThis.__nusukUpdate = { packages: compactPackages, bookingUuid: bookings[0] || null, bookings: bookings };
  return { count: compactPackages.length, bookingUuid: bookings[0] || null, bookings: bookings.slice(0, 5) };
})()
"""

JS_PACKAGE_SLICE = r"""
(() => {
  const P = globalThis.__nusukUpdate && globalThis.__nusukUpdate.packages;
  if (!P) return { error: 'etat_perdu' };
  return P.slice(__START__, __END__);
})()
"""

JS_DETAILS = r"""
(async () => {
  const C = globalThis.NusukCore;
  const uuids = __UUIDS__;
  const delay = __DELAY__;
  const out = [];
  for (const uuid of uuids) {
    try {
      const r = await fetch('https://hajj.nusuk.sa/sp/package/summary/' + encodeURIComponent(uuid), { cache: 'no-store', credentials: 'include' });
      const html = await r.text();
      const finalUrl = r.url || '';
      if (!r.ok) { out.push({ uuid, error: 'http_' + r.status, url: finalUrl }); }
      else if (/login|connexion|signin/i.test(finalUrl)) { out.push({ uuid, error: 'session_expiree', url: finalUrl }); }
      else {
        const d = C.parseDetail(html, null);
        if (!d || !Array.isArray(d.hotels) || !d.hotels.length) {
          out.push({ uuid, error: 'detail_non_parse', len: html.length, url: finalUrl });
        } else {
          out.push({
            uuid,
            nom: d.nom,
            provider: d.provider,
            prix_page: d.prix_page,
            mention_prix: d.mention_prix,
            infos: d.infos,
            hotels: d.hotels,
            services_essentiels: d.services_majeurs
          });
        }
      }
    } catch (e) { out.push({ uuid, error: String(e) }); }
    await new Promise(res => setTimeout(res, delay));
  }
  return out;
})()
"""

JS_FLIGHTS = r"""
(async () => {
  const C = globalThis.NusukCore;
  const uuids = __UUIDS__;
  const booking = __BOOKING__;
  const delay = __DELAY__;
  const out = [];
  const compact = (list) => (list || []).map(x => ({ ville: x && x.ville != null ? x.ville : null, duree: x && x.duree != null ? x.duree : null }));
  for (const uuid of uuids) {
    try {
      const url = 'https://hajj.nusuk.sa/package/' + encodeURIComponent(uuid) + '/booking/' + encodeURIComponent(booking) + '/flights/configure';
      const r = await fetch(url, { cache: 'no-store', credentials: 'include' });
      const html = await r.text();
      const finalUrl = r.url || '';
      if (/login|connexion|signin/i.test(finalUrl)) {
        out.push({ uuid, error: 'session_expiree', url: finalUrl });
      } else if (!/\/flights\/configure/.test(finalUrl)) {
        out.push({ uuid, error: 'redirection_inattendue', url: finalUrl });
      } else if (!r.ok) {
        out.push({ uuid, error: 'http_' + r.status, url: finalUrl });
      } else {
        const res = C.parseFlights(html);
        const noFlights = /pas de vols disponibles|no flights available|there are no flights/i.test(html);
        if ((!res || !res.vols || res.vols.length === 0) && !noFlights) {
          out.push({ uuid, error: 'page_vols_inattendue', url: finalUrl, len: html.length });
        } else {
          const vols = (res.vols || []).map(v => {
            const a = v.detail_aller || {};
            const b = v.detail_retour || {};
            return {
              contract_id: v.contract_id,
              compagnie: v.compagnie,
              compagnies: v.compagnies,
              ville_depart_aller: v.ville_depart_aller,
              date_depart_aller: v.date_depart_aller,
              heure_depart_aller: v.heure_depart_aller,
              ville_arrivee_aller: v.ville_arrivee_aller,
              date_arrivee_aller: v.date_arrivee_aller,
              heure_arrivee_aller: v.heure_arrivee_aller,
              aeroport_arrivee_aller: v.aeroport_arrivee || v.aeroport_arrivee_aller || null,
              numero_vol_aller: v.numero_vol_aller,
              escales_aller: v.escales_aller,
              escales_detail_aller: compact(a.attentes),
              ville_depart_retour: v.ville_depart_retour,
              date_depart_retour: v.date_depart_retour,
              heure_depart_retour: v.heure_depart_retour,
              aeroport_depart_retour: v.aeroport_depart_retour,
              ville_arrivee_retour: v.ville_arrivee_retour,
              date_arrivee_retour: v.date_arrivee_retour,
              heure_arrivee_retour: v.heure_arrivee_retour,
              numero_vol_retour: v.numero_vol_retour,
              escales_retour: v.escales_retour,
              escales_detail_retour: compact(b.attentes),
              prix: v.prix
            };
          });
          const payload = { uuid, disponible: vols.length > 0, nombre_options: vols.length, vols };
          if (!vols.length && noFlights) payload.message = "Désolé, il n'y a pas de vols disponibles dans ce forfait";
          out.push(payload);
        }
      }
    } catch (e) { out.push({ uuid, error: String(e) }); }
    await new Promise(res => setTimeout(res, delay));
  }
  return out;
})()
"""


# --------------------------------------------------------------------------- #
# Phases de récupération
# --------------------------------------------------------------------------- #
def phase_packages(browse: str, tab: str, port: int) -> tuple[list[str], str]:
    res = eval_js(browse, tab, JS_PACKAGES, timeout_s=60)
    if not isinstance(res, dict) or res.get("error") or not res.get("count"):
        url = (res or {}).get("url") if isinstance(res, dict) else None
        if isinstance(res, dict) and res.get("error") == "session_expiree":
            raise UpdateError("Session hajj.nusuk.sa expirée. Reconnectez-vous dans l'onglet Chrome puis relancez update.py.")
        raise UpdateError(f"Lecture de /packages impossible : {res!r} (url finale : {url}). Vérifiez la connexion dans l'onglet.")
    total = int(res["count"])
    booking = res.get("bookingUuid")
    print(f"[packages] {total} forfaits lus ; réservation brouillon détectée : {booking or 'AUCUNE'}")
    if not booking:
        raise UpdateError(
            "Aucune réservation brouillon active détectée dans /packages : l'étape Vols du site exige une réservation commencée. "
            "Dans le navigateur, ouvrez https://hajj.nusuk.sa/packages, cliquez sur un forfait -> Réserver, avancez jusqu'à l'étape Vols "
            "(sans payer), puis relancez update.py."
        )
    uuids: list[str] = []
    for start in range(0, total, CHUNK_PACKAGES):
        end = min(start + CHUNK_PACKAGES, total)
        expr = JS_PACKAGE_SLICE.replace("__START__", str(start)).replace("__END__", str(end))
        batch = eval_js(browse, tab, expr, timeout_s=30)
        if not isinstance(batch, list) or len(batch) != end - start:
            raise UpdateError(f"Lot de forfaits {start}-{end} invalide ou tronqué (réponse : {str(batch)[:120]}).")
        post_items(port, "packages", batch)
        uuids.extend(p["uuid"] for p in batch if isinstance(p, dict) and p.get("uuid"))
    print(f"[packages] {len(uuids)} uuid envoyés au serveur local")
    return uuids, booking


def run_chunked_phase(name: str, browse: str, tab: str, port: int, endpoint: str, uuids: list[str],
                     template: str, replacements: dict, chunk_size: int, timeout_s: float, delay_ms: int) -> int:
    total = len(uuids)
    if not total:
        return 0
    t0 = time.time()
    for start in range(0, total, chunk_size):
        chunk = uuids[start:start + chunk_size]
        batch_len = len(chunk)
        attempt = 0
        while True:
            expr = template
            for key, val in replacements.items():
                expr = expr.replace(key, val)
            expr = expr.replace("__UUIDS__", json.dumps(chunk)).replace("__DELAY__", str(delay_ms))
            res = eval_js(browse, tab, expr, timeout_s=timeout_s)
            if not isinstance(res, list):
                raise UpdateError(f"[{name}] Réponse inattendue pour le lot {start + 1}-{start + len(chunk)} : {str(res)[:200]}")
            errors = [x for x in res if isinstance(x, dict) and x.get("error")]
            oks = [x for x in res if isinstance(x, dict) and not x.get("error")]
            if oks:
                post_items(port, endpoint, oks)
            if not errors:
                break
            sample = "; ".join(f"{e.get('uuid', '?')[:8]}={e.get('error')}" for e in errors[:3])
            if attempt < 1 and all(e.get("error") not in ("session_expiree", "redirection_inattendue") for e in errors):
                attempt += 1
                time.sleep(2)
                chunk = [e["uuid"] for e in errors]
                continue
            if any(e.get("error") == "session_expiree" for e in errors):
                raise UpdateError(
                    f"[{name}] Session expirée pendant la récupération ({sample}). Reconnectez-vous dans l'onglet Chrome puis relancez update.py."
                )
            if any(e.get("error") in ("redirection_inattendue", "page_vols_inattendue") for e in errors):
                raise UpdateError(
                    f"[{name}] Étape Vols inaccessible ({sample}). La réservation brouillon n'est probablement plus valide : "
                    "recréez-en une (forfait -> Réserver -> étape Vols) puis relancez update.py."
                )
            raise UpdateError(f"[{name}] Échec sur {len(errors)} forfait(s) : {sample}")
        done = start + batch_len
        elapsed = time.time() - t0
        print(f"[{name}] {done}/{total} (+{batch_len}) en {elapsed:.0f}s", flush=True)
    return total


def phase_details(browse: str, tab: str, port: int, uuids: list[str], delay_ms: int) -> None:
    run_chunked_phase("détails", browse, tab, port, "details", uuids, JS_DETAILS, {}, CHUNK_DETAILS, 120, delay_ms)


def phase_flights(browse: str, tab: str, port: int, uuids: list[str], booking: str, delay_ms: int) -> None:
    run_chunked_phase("vols", browse, tab, port, "flights", uuids, JS_FLIGHTS, {"__BOOKING__": json.dumps(booking)}, CHUNK_FLIGHTS, 150, delay_ms)


# --------------------------------------------------------------------------- #
# Point d'entrée
# --------------------------------------------------------------------------- #
def main() -> int:
    ap = argparse.ArgumentParser(description="Mise à jour Nusuk Hajj via le navigateur connecté (browse) + serveur d'ingestion local.")
    ap.add_argument("--tab", help="id de l'onglet browse à utiliser (défaut : détection automatique d'un onglet hajj.nusuk.sa)")
    ap.add_argument("--port", type=int, default=8791, help="port du serveur d'ingestion local (défaut : 8791)")
    ap.add_argument("--delai-ms", type=int, default=200, help="pause entre deux requêtes dans la page (ms, défaut : 200)")
    ap.add_argument("--out", default=str(DEFAULT_OUT), help="fichier JSON final à produire")
    ap.add_argument("--sans-vols", action="store_true", help="ne pas récupérer les vols (liste + détails seulement)")
    ap.add_argument("--sans-build", action="store_true", help="ne pas reconstruire le JSON final")
    ap.add_argument("--limite", type=int, default=0, help="ne traiter que les N premiers forfaits pour détails/vols (test ; le build utilise tout le cache)")
    args = ap.parse_args()

    try:
        browse = find_browse()
        ensure_server(args.port)
        tab = choose_tab(browse, args.tab)
        install_core(browse, tab)

        uuids, booking = phase_packages(browse, tab, args.port)
        target_uuids = uuids[: args.limite] if args.limite and args.limite > 0 else uuids
        if args.limite:
            print(f"[mode test] détails/vols limités aux {len(target_uuids)} premiers forfaits")

        phase_details(browse, tab, args.port, target_uuids, args.delai_ms)
        if not args.sans_vols:
            phase_flights(browse, tab, args.port, target_uuids, booking, args.delai_ms)
        else:
            print("[vols] ignorés (--sans-vols) : les vols déjà en cache sont conservés")

        if not args.sans_build:
            print("[build] assemblage du JSON final…")
            proc = subprocess.run([sys.executable, str(BUILD_SCRIPT), "--out", args.out], check=False)
            if proc.returncode != 0:
                raise UpdateError("La construction du JSON final a échoué (voir ci-dessus).")
            print(f"[build] terminé : {args.out}")
        return 0
    except UpdateError as exc:
        print(f"ERREUR : {exc}", file=sys.stderr)
        return 1
    except KeyboardInterrupt:
        print("\nInterrompu.", file=sys.stderr)
        return 130


if __name__ == "__main__":
    sys.exit(main())
