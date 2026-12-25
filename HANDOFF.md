# Handoff — Nusuk Hajj Clermont Ferrand

## Contexte
Ce workspace contient :
- une sélection de forfaits Hajj 2027 extraite depuis un Google Sheet (3 onglets),
- les données Nusuk complètes (`nusuk_packages_full.json`),
- un site statique Vite (FR) pour consulter/filtrer cette sélection.

## Fichiers importants
- `hajj_2027_selection.json`  
  Sélection “source” (55 lignes) au format JSON, clés en anglais camelCase, structure plate :
  - `source`, `extractedAt`, `rows[]`
  - champs ligne : `sheet`, `packageName`, `makkahHotel`, `district`, `days`, `departureCity`, `departureDate`, `returnDate`, `airline`, `totalPriceSar`, `priceWithoutFlightSar`, `flightPriceSar`, `startCity`, `provider`, `packageUrl` (+ `packageUuid`, `flightDepartureDate`, `flightReturnDate` après sync).
  - Dates affichées sur les cards = dates du vol sélectionné : `flightDepartureDate` (départ de l'aller) → `flightReturnDate` (départ du retour depuis l'Arabie Saoudite), au format `JJ/MM/AAAA` ; repli sur `departureDate`/`returnDate` si le vol n'est pas retrouvé.
  - Nombre de jours affiché (et utilisé par les filtres jours min/max et le tri durée) = différence en jours entre `flightReturnDate` et `flightDepartureDate` (ex. 06/05 → 26/05 = 20 jours) ; repli sur `days` si le vol n'est pas retrouvé.

- `nusuk_packages_full.json`  
  Export complet Nusuk (source de vérité pour les UUID/packages). Utilisé pour retrouver l’UUID du package et construire `packageUrl`.

- `site/`  
  Application Vite statique.
  - `site/src/data/packages.json` : données consommées par le site (copie/synchro de la sélection).
  - `site/src/main.js` : logique UI (filtres, tri, rendu cards, copie lien/nom, tooltip prix).
  - `site/src/style.css` : styles (palette inspirée Nusuk, layout header/filtres inspiré Makhtouta).
  - `site/scripts/sync-data.mjs` : script de mise à jour des données du site depuis `nusuk_packages_full.json`.
  - `site/dist/` : build statique (généré).

## Site (ce qui est implémenté)
- Langue : français, responsive.
- Header : “Nusuk Hajj Clermont Ferrand”.
- Filtres par défaut : recherche (avec clear), district, ville de départ, jours min/max.
- Filtres repliables (bouton +/-) : début (Makkah/Madinah), compagnie aérienne, budget max (SAR).
- Recherche texte sur : `packageName`, `provider`, `makkahHotel`, `district`.
- Tri : prix croissant (défaut), prix décroissant, nom A→Z, durée croissante/décroissante, provider A→Z.
- Cards : nom package (gras), provider (3 premiers mots), infos avec icônes (district, hôtel, durée, dates, départ+début, compagnie), prix total SAR + tooltip détail prix (hover desktop / tap mobile, fermeture au clic extérieur), actions `Copier nom` / `Copier lien` / `Consulter`.

## Commandes
Depuis `site/` :
```bash
pnpm install
pnpm dev          # dev server
pnpm run build    # build statique dans site/dist
pnpm run sync-data # resynchronise les données du site
```

Build vérifié (vite). `base: './'` est configuré pour un hébergement statique.

## Mise à jour des données (quand `nusuk_packages_full.json` change)
Le script `site/scripts/sync-data.mjs` :
1. lit `../hajj_2027_selection.json`
2. lit `../nusuk_packages_full.json`
3. matche chaque ligne par `packageName` (sélection) = `nom` (full)
4. met à jour `packageUuid` et `packageUrl`
5. retrouve le vol sélectionné dans `pkg.vols` (même prix que `flightPriceSar`, même ville de départ et même compagnie ; départage par dates) et écrit `flightDepartureDate` / `flightReturnDate`
6. écrit `site/src/data/packages.json` (ajoute `syncedAt`)

Tests : `cd site && npm test` (ou `node --test`).

Commande :
```bash
cd site
pnpm run sync-data
```

Options :
```bash
node scripts/sync-data.mjs --selection ../hajj_2027_selection.json --full ../nusuk_packages_full.json --out src/data/packages.json
```

> Remarque : le script met à jour le lien/UUID (matching par nom). Il ne reconstruit pas les lignes de sélection à partir du Google Sheet.

## Notes / décisions
- `packageUrl` format : `https://hajj.nusuk.sa/sp/package/summary/{uuid}` (endpoint summary Nusuk ; nécessite une session Nusuk pour l’ouvrir).
- Le matching nom → UUID est actuellement **55/55** sans ambiguïté.
- Les prix dans la sélection sont des chaînes formatées FR (espaces fines, virgule décimale). Le front parse ces valeurs pour le tri/filtre budget.
- `transportPrice` (dans `site/src/data/packages.json`, calculé par `sync-data`) = `totalPriceSar - (priceWithoutFlightSar + flightPriceSar)`. Si > 0, le transport bus est inclus dans le total (affiché comme « Transport bus inclus (montant) ») ; si = 0, affiché comme « Transport bus non inclus ». Actuellement seule `Premium Supreme 200` a un écart (164,17 SAR).
- Certaines lignes partagent le même `packageName` sur des villes/dates différentes (même packageUuid, options de vol différentes) — c’est attendu.

## Prix du transport (`transportationPrice`) — état au 25/12/2026
- Le full JSON ne contient pas de prix transport : `prix` = prix TTC du forfait seul (hôtels + services), hors vols (options séparées) et hors transport.
- Sur Nusuk, le transport est chiffré **par réservation**, à l'étape 5 (`/package/{pkg}/booking/{booking}/transportations/configure`) : somme des contrats bus par défaut `arrivalPort` (ex. Jeddah→Makkah 50,58 HT) + `departurePort` (ex. Madinah→Jeddah 166,03 HT) ; `betweenCities` et `mashaer` sont marqués inclus dans le forfait (non facturés).
- Aucune API publique ni champ liste/détail ne l'expose ; le handler `BusAvailableContract` dépend de la réservation/package courant et ne révèle pas les autres itinéraires (Jeddah→Madinah, Makkah→Jeddah, Taif, packages avec train).
- Récupération automatisée sur 320 packages impossible en l'état : le panier Nusuk ne contient qu'une réservation à la fois, chaque package exige de créer une réservation brouillon via `?handler=ConfigureBooking` (POST JSON `{campId, token}`), et cette étape impose un captcha Cloudflare Turnstile (`captchaMode = true`, sitekey `0x4AAAAAAB8PakvF7pQFgSnB`) qui requiert une résolution humaine.
- Pistes si le besoin se confirme : réservations manuelles sur un échantillon (captcha résolu par un humain) pour établir une matrice tarifaire par couple ville d'arrivée/départ, ou ajout d'une colonne transport optionnelle renseignée manuellement.

## Si besoin d’aller plus loin
- Re-extraire la sélection depuis le Google Sheet source (3 onglets : `Selection`, `Selection Bar_Milan`, `Selection Azizia`) puis relancer `pnpm run sync-data`.
- Ajouter une export CSV/JSON côté UI.
- Ajouter des filtres supplémentaires (provider, plage de prix) ou un badge “départ de Clermont-Ferrand” si la donnée existe.
