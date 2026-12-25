# Mise à jour des forfaits Hajj Nusuk

Ce dossier contient le mécanisme réutilisable pour extraire (et mettre à jour) tous les forfaits
Hajj de <https://hajj.nusuk.sa/packages> vers le fichier `../nusuk_packages_full.json`.

## Fichiers

| Fichier | Rôle |
|---|---|
| `update.py` | **Orchestrateur de mise à jour** : pilote le navigateur connecté (`browse`), récupère forfaits + détails + vols, les envoie au serveur d'ingestion local, puis reconstruit le JSON final. |
| `build_json.py` | Assemble `nusuk_packages_full.json` à partir des caches `cache/*.ndjson` (utilisable seul, sans navigateur). |
| `nusuk_core.js` | Parseurs exécutés dans la page `hajj.nusuk.sa` : liste `/packages`, détail `/sp/package/summary/{uuid}`, vols `/package/{uuid}/booking/{bookingUuid}/flights/configure`. |
| `ingest_server.py` | Serveur local (`127.0.0.1:8791`) qui reçoit les lots JSON et les enregistre en NDJSON dans `cache/` (upsert par `uuid`, sans doublons). |
| `quartiers_makkah.json` | Référentiel des quartiers Makkah (`Ajyad`, `Ibrahim Al Khalil`, `Haram`, `Azizia`) pour les hôtels, avec la base de la déduction. |
| `cache/` | Données extraites (`packages.ndjson`, `details.ndjson`, `flights.ndjson`, `lists.ndjson`). |

## Prérequis

1. **Chrome connecté à l'extension `browse`** avec un onglet ouvert sur `https://hajj.nusuk.sa`
   (session Hajj active).
2. **Une réservation brouillon active dans le panier** : l'étape « Vols » du site n'est accessible
   que depuis une réservation commencée. Dans le navigateur : ouvrir
   `https://hajj.nusuk.sa/packages`, cliquer sur un forfait → **Réserver**, avancer jusqu'à
   l'étape Vols (sans valider de paiement). L'UUID de cette réservation est détecté
   automatiquement dans `/packages` (lien du panier) ; il n'y a rien à saisir.
   Le script ne modifie ni ne supprime jamais le panier ou la réservation (requêtes GET uniquement).
3. `browse` disponible dans le `PATH` ou dans `~/.local/bin/browse` ; `python3` (3.9+).
   Le serveur d'ingestion est démarré automatiquement s'il ne tourne pas déjà.

## Mise à jour complète

```bash
cd "/Users/mistralhab/Documents/Projet par défaut"
python3 updater/update.py
```

Le script :

1. vérifie l'onglet `hajj.nusuk.sa` et installe `nusuk_core.js` dans la page ;
2. lit `/packages` (tableau JSON embarqué) et détecte la réservation brouillon active ;
3. récupère les détails et les vols par lots successifs (pause de 200 ms entre requêtes) ;
4. envoie chaque lot au serveur local, qui remplace les enregistrements par `uuid` ;
5. lance `build_json.py` et écrit `nusuk_packages_full.json` à la racine du projet.

Options utiles :

```bash
python3 updater/update.py --tab 595900970     # forcer l'onglet browse
python3 updater/update.py --sans-vols         # liste + détails seulement (vols du cache conservés)
python3 updater/update.py --limite 3          # test rapide : détails/vols sur 3 forfaits, build complet
python3 updater/update.py --delai-ms 150      # pause entre requêtes dans la page
python3 updater/update.py --out ../autre.json # autre fichier de sortie
```

Reconstruire le JSON sans accéder au site :

```bash
python3 updater/build_json.py
python3 updater/build_json.py --out nusuk_packages_full.json
```

## Structure du JSON produit

```
{
  "meta": { source, genere_le, nombre_packages, nombre_packages_avec_vols, ..., methodologie, notes },
  "packages": [
    {
      "uuid", "nom", "nom_ar", "provider", "categorie", "type_forfait",
      "duree_jours", "nuits", "date_debut", "date_fin",
      "prix", "prix_ht", "tva", "devise", "mention_prix",
      "zone_proximite", "zone_proximite_libelle", "zones_proximite",
      "repartition_nuits",
      "hotel_makkah": { ville, nom, quartier, quartier_source, zone_ou_secteur, etoiles,
                        classement, nuits, arrivee, depart, hotel_uuid, types_chambres } | null,
      "hotel_medina": { ... } | null,
      "hotels_makkah": [ ... ], "hotels_medina": [ ... ], "hotels": [ ... ],
      "vols_disponibles", "nombre_vols",
      "vols": [
        {
          "compagnie_aerienne", "compagnies",
          "ville_depart_aller", "date_depart_aller", "heure_depart_aller",
          "ville_arrivee_aller", "date_arrivee_aller", "heure_arrivee_aller",
          "aeroport_arrivee_aller", "numero_vol_aller", "escales_aller", "escales_detail_aller",
          "ville_depart_retour", "date_depart_retour", "heure_depart_retour",
          "aeroport_depart_retour", "ville_arrivee_retour", "date_arrivee_retour",
          "heure_arrivee_retour", "numero_vol_retour", "escales_retour", "escales_detail_retour",
          "prix", "prix_ht", "tva", "devise", "contract_id"
        }
      ]
    }
  ]
}
```

Notes :

- **Prix** : TTC en SAR (`prix`), hors taxes (`prix_ht`), TVA (`tva`). Les vols sont tarifés
  pour 1 passager (`prix` TTC).
- **Dates** : ISO `AAAA-MM-JJ`. Chaque hôtel porte ses propres dates (`arrivee`, `depart`,
  `nuits`) ; `date_debut`/`date_fin` sont celles du forfait.
- **Hôtels Makkah** : 6 forfaits « Saudia Madina » n'ont pas d'hôtel à La Mecque
  (`hotel_makkah = null`, `hotels_makkah = []`). Les forfaits « shifting » ont 2 hôtels à
  La Mecque : `hotel_makkah` est le premier séjour, `hotels_makkah` donne les deux avec
  leurs dates respectives.
- **Quartier Makkah** : le site n'expose pas de champ quartier structuré. La valeur
  (`Ajyad`, `Ibrahim Al Khalil`, `Haram`, `Azizia`) provient de `quartiers_makkah.json`
  (déduite des noms/descriptions du site, champ `base` pour la justification). Pour un
  nouvel hôtel absent du référentiel, `build_json.py` tente une heuristique sur la
  description ; `quartier_source` indique l'origine (`table_correspondance`, `description`,
  `description_forfait`) et `quartier` vaut `null` si indéterminé.
- **Vols** : `vols = []` et `vols_disponibles = false` pour les forfaits sans vol proposé
  (le site affiche « Désolé, il n'y a pas de vols disponibles dans ce forfait »).

## Dépannage

| Message | Cause / solution |
|---|---|
| `Session hajj.nusuk.sa expirée` / `session_expiree` | Se reconnecter dans l'onglet Chrome sur `hajj.nusuk.sa`, puis relancer `update.py`. |
| `Aucune réservation brouillon active détectée` | Le panier est vide ou la réservation a expiré : refaire forfait → Réserver → étape Vols dans le navigateur, puis relancer. |
| `Étape Vols inaccessible` / `redirection_inattendue` | La réservation brouillon n'est plus valide pour l'étape Vols : en recréer une et relancer. |
| `Réponse inattendue ... tronquée` | Le lot renvoyé par `browse eval` dépasse la limite (~100 Ko) : réduire `CHUNK_FLIGHTS` / `CHUNK_DETAILS` dans `update.py`. |
| Le serveur local ne démarre pas | Consulter `updater/cache/server.log` ; le port 8791 est peut-être occupé (`--port 8792`). |

Le script est **idempotent** : chaque exécution remplace les enregistrements par `uuid`
(aucun doublon dans `cache/*.ndjson`), et les lots déjà récupérés sont conservés si l'on
relance après une interruption.
