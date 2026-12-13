# Compagnon de voyage — validation locale

## Compagnon Philippines · utilisation locale

Dans la variante publique construite localement, ouvrir **l’espace local**. À la première visite, choisir entre un carnet vide et l’import des deux fichiers. Avant un transfert, terminer les brouillons dans l’ancienne version, fermer les autres onglets après enregistrement et conserver les deux originaux en lieu sûr. Les écritures dans un ancien onglet ne sont ni interdites ni automatiquement synchronisées. Une copie divergente peut être gardée séparément.

1. Préparation familiale → Notre carnet → Carte : choisir J1 à J21. Les bases indicatives ne sont ni des hôtels réservés ni de nouvelles étapes. Le plan B et la note suivent la date choisie. « Aujourd’hui » utilise Manille pour ce voyage.
2. Sauvegardes et hors connexion → Télécharger. Attendre la confirmation avant de fermer. Le programme, les souvenirs et les repères des cinq bases se consultent sans réseau, pas le fond de carte. L’effacement des données du navigateur peut supprimer le carnet : conserver le ZIP et le JSON hors de cet appareil.
3. Raconter cette journée → Garder ce souvenir → Carnet → Composer mon livre PDF. Le PDF illustre le récit ; il ne remplace pas la sauvegarde. Les photos sont lues dans la copie locale ouverte pour le livre.

### Données du guide

[Extrait Philippines Geofabrik](https://download.geofabrik.de/asia/philippines/philippines-261212.osm.pbf), état OSM du 12 décembre 2026 à 21:21:21 UTC. SHA-256 du PBF : `9ceabfc3606bbb5fccac6fa0cda982744e7408490d79c4456a5a0e661b14904a`. Depuis la racine : `uv run --with osmium==4.4.0 scripts/visayas-guide.py /chemin/philippines-261212.osm.pbf`. Le JSON servi et téléchargeable dans le guide est une base dérivée, © [contributeurs OpenStreetMap](https://www.openstreetmap.org/copyright), sous [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/). Le script extrait les nœuds et chemins nommés (restaurants, attractions et points de vue), centre les chemins sur leur emprise et conserve les éléments dans les limites régionales. Pas de tuiles téléchargées en masse.

1 868 identifiants OSM distincts. Rayon indicatif de 2,5 km, au plus 60 résultats par catégorie. Ni horaires, ni accès routier, ni classement de qualité. La recherche par nom passe par Nominatim ; dans la région les repères sont filtrés localement. Hors région, le clic d’exploration utilise Overpass : parcours couvert par simulation uniquement. La panne antérieure d’Overpass n’est pas déclarée résolue.

### Contrôles complémentaires

- Deux géocodages réels sur le build normal : Cebu City (62 repères dans l’extrait), Panglao (8). Tuiles OSM réelles contrôlées séparément. Pas de requête Overpass pour ces deux recherches.
- `tests/transactional-proof/origin-boundary.check.ts` : création protégée contre un autre onglet, réouverture hors ligne, 21 dates, cinq bases, envie gardée, récit libre avec photo, livre PDF et restauration des deux fichiers dans un navigateur vierge. Cas séparé : à 17:10 UTC le 17 février, la journée affichée est le 18 à Manille, avec le plan B et la note après rechargement. Photo de test : [Basdako Beach Moalboal](https://commons.wikimedia.org/?curid=25531772), George Parrilla, [CC BY 2.0](https://creativecommons.org/licenses/by/2.0/), miniature réencodée.
- Contrôles Chrome sur ordinateur avec fenêtres mobiles, pas une validation physique en mode avion. Pas de remplacement de l’origine historique ni de synchronisation.

## Jalon précédent · `64f4aad` · 13 décembre 2026

La partie ci-dessous intitulée « Preuve locale » est un historique de développement. Le candidat actuel fait coexister la consultation du programme précédent et un espace de travail local IndexedDB (`/espace-local/` dans la variante publique). L’utilisateur choisit sa paire ZIP + JSON et confirme le transfert. Une modification ultérieure dans un ancien onglet ne suit pas automatiquement. Une copie divergente peut être conservée séparément ; ce n’est ni une synchronisation ni une sauvegarde dans le cloud. Les brouillons non enregistrés ne font pas partie du transfert.

- Si le carnet principal et son miroir ont des contenus distincts pour le même identifiant, l’enregistrement dans ce carnet est refusé plutôt que de déplacer la cible d’un lien. Une écriture dans un autre carnet en consultation ne publie pas la fusion de lecture. L’export vérifie les signatures et décode chaque image distincte avec le même lecteur que l’import, sans remplacer ses octets.
- `npm run lint`, `npm run build`, `npm run test:acceptance -- --workers=2` : 239 réussites, 6 cas conditionnels hors variante normale, aucun échec ni résultat instable. Les contrôles publics voix et Google Photos ont été exécutés séparément avec et sans identifiant de test, sans authentification réelle. Backend : 26 réussites.
- Suites du contrôle `bash tests/transactional-proof/run-integrated-gate.sh <nouveau-répertoire-absolu>` exercées séparément : frontière 9, durcissement 6, consultation 22, repli 18, espace local 44. Depuis une reconstruction de `23eb079`, exports synthétiques, import volontaire, fermeture, carte J1 et saisie photo hors ligne, nouvelle fermeture puis relecture du chapitre à 390 et 320 px avec comparaison d’empreinte photo.
- Vérification réseau distincte : carte OSM affichée, centre de Cebu trouvé ; les deux essais de proximité ont atteint le délai applicatif de 15 s avant réponse Overpass. Aucun résultat n’a été inventé. Panglao non atteint. Aucun fond de carte hors connexion garanti.
- Ce jalon n’autorise pas un remplacement de la production. Essai sur téléphone physique, hébergement réel et transition des anciens clients restent à valider. Les anciens onglets peuvent encore écrire hors du verrou de la nouvelle version.

## Preuve locale : propositions transactionnelles

Base : `2c43414c8a8653ba60114229cf4dcbe24bda46fe`, branche `fix/transactional-trip-save`, modifications locales non commitées. `src/components/ProposalForm.tsx` est extrait du véritable `TripPlanner` et utilisé par celui-ci avec sa sauvegarde existante. La page React sous `tests/transactional-proof/` monte **le même composant**, mais avec un adaptateur IndexedDB isolé ; elle ne monte pas le planificateur complet et ne modifie aucune route ni activation produit. Voyage de test sélectionné : `trip-1`.

Le stockage de preuve accepte v1 historique et v2 `{version: 2, trips, journals}`. V2 valide les collections avec les validateurs applicatifs, refuse les champs inconnus et les carnets avec photos (aucune propriété ou migration de blobs dans ce lot), et conserve sans mutation les plans, carnets, métadonnées et liens de chapitre lors de l'ajout d'une proposition. L'import est une API de test explicite, sans lecture de localStorage, et refuse tout remplacement ou rejeu ; il ne constitue pas une migration réelle. Les identités et liens sont conservés tels quels, pas réconciliés avec les octets de médias. Le planificateur normal utilise toujours son stockage localStorage/Web Locks : ne pas présenter cette preuve comme le correctif de production.

## RED conservé

Les preuves préexistantes sont dans `/home/smora/.local/share/unsoirlabas-release-evidence/1573072245700431956/race/DIAGNOSTIC.md`, `race-load.log` et les traces ; test source `tests/trip-planner.spec.ts` autour de la ligne 211. Sur la base inchangée, Chrome : 3 échecs sur 30 sous charge ; la trace instrumentée montre deux acquisitions du Web Lock mais la deuxième lecture localStorage obsolète, puis une troisième page ne voit qu'une option. L'instrumentation modifie le timing ; elle ne prouve pas la cause de chaque échec initial. Les preuves originales ne sont pas modifiées.

## Régressions et exécution sur cette version

Avant extraction, le nouveau test « formulaire partagé » échouait : URL avec identifiants renvoyait « URL invalide » au lieu du message de confidentialité du vrai formulaire. Avant extension, le test enveloppe v2 échouait à l'import. Après modifications :

```sh
PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npx playwright test -c tests/transactional-proof/playwright.config.ts --workers=1
# 7/7
PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npx playwright test -c tests/transactional-proof/playwright.config.ts -g 'deux formulaires' --repeat-each=10 --workers=2 --reporter=line
# 10/10
npx tsc --ignoreConfig --noEmit --target ES2023 --lib DOM,ES2023 --module ESNext --moduleResolution bundler --skipLibCheck --strict tests/transactional-proof/store.ts
npm run lint
npm run build
PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npx playwright test tests/trip-planner.spec.ts --project=production-preview --workers=1
# 11/11 sur le planificateur normal
```

Vite de preuve écoute uniquement `127.0.0.1:16839` ; le fichier `.check.ts` n'est pas découvert par la configuration Playwright habituelle. Une transaction IndexedDB réelle A est maintenue active après `put`, B est soumis et doit attendre avant libération ; un troisième onglet et une réouverture voient les deux propositions en v2. Voyages et carnets adjacents restent intacts. La lecture et l'écriture sont dans une seule transaction `readwrite` sans `await` entre les deux ; la promesse ne réussit qu'à `oncomplete`. Abort réel après `put` et exception quota **simulée** conservent la saisie et ne montrent aucun succès. La suite vérifie import explicite, refus de rejeu, données privées/format inconnu, photos refusées, corruption, conflit, absence IndexedDB et non-modification d'une clé localStorage témoin. Un test v2 conserve également un chapitre avec lien d'étape et les champs du plan. Le stress 30/30 de la version antérieure ne concernait que la fixture v1 et ne prouve pas la présente version.

## Limites avant intégration

Le résultat ne corrige pas l'application déployée : aucune migration des données réelles ni gestion de coexistence des anciens onglets/offline n'est implémentée. Les autres opérations, export/restauration, journal avec photos, quota natif/éviction et tests multi-navigateurs/appareils restent à traiter. Le quota testé est une exception injectée, pas un stockage saturé. Ne pas activer ce stockage dans le produit avant une migration et une autorité de données uniques vérifiées ; aucune publication ni modification de données privées n'a été effectuée.

## Portage local du vrai TripPlanner — état de reprise

Les sections précédentes décrivent la preuve antérieure ; elles ne constituent pas la totalité de la preuve actuelle. `tests/transactional-proof/planner.html` monte maintenant **`src/components/TripPlanner.tsx` lui-même**, avec une autorité injectée issue de `src/transactional-plan-store.ts` et des données synthétiques seulement. La configuration Vite de test fixe explicitement sa racine au dépôt et écoute exclusivement `127.0.0.1:16839`. L'entrée reste hors `dist` ; l'application normale ne fournit aucune autorité et conserve le chemin historique. En mode qualification, navigation, carte, séjour, envies, notes, suppression/réordonnancement et recherche réseau sont masqués ; les opérations exposées sont proposition, conversion en étape, ajout d'étape datée, nom et coordonnées. Aucune migration de données privées n'est exécutée. Le test instrumente `Storage.getItem` et observe zéro lecture au montage ; la sentinelle localStorage est inchangée après concurrence.

L'autorité valide les voyages et carnets v2, refuse les photos, applique l'opération à une copie du dernier plan lu dans la même transaction IndexedDB `readwrite`, puis attend `oncomplete` ; une notification sert seulement au rafraîchissement et son échec ne révoque pas un commit. L'import prend une copie détachée et refuse le rejeu. Après `onblocked`, un succès tardif ferme la connexion. Le passage proposition → étape vérifie que la proposition affichée existe encore et est identique. Ces garanties ne signifient pas que l'API générique d'opérations arbitraires est prête à devenir l'autorité globale de production.

### Commandes sur les fichiers locaux actuels

```sh
npm run lint # OK
npm run build # OK ; tests/transactional-proof/planner.html absent de dist
PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npx playwright test -c tests/transactional-proof/playwright.config.ts --workers=1 # 13/13
PLAYWRIGHT_EXECUTABLE_PATH=/usr/bin/google-chrome npx playwright test tests/trip-planner.spec.ts --project=production-preview --workers=1 # 11/11 avant la dernière modification, limitée au module IDB non importé par le build normal
```

Les six nouveaux tests montent le composant réel : deux onglets concurrents, premier `put` effectivement maintenu et second soumis avant libération, deux propositions visibles dans un troisième onglet ; conversion atomique ; refus d'une conversion périmée alors que les notifications sont neutralisées ; abort après `put` conserve la saisie ; étape datée, changement de lieu et coordonnées persistés ; chapitre lié, autre voyage et notes intacts ; zéro lecture de stockage historique au montage. Les sept tests antérieurs exercent encore la fixture `ProposalForm` séparée et son propre store : ne pas les confondre avec la qualification du planificateur complet. Le quota reste une exception simulée dans cette ancienne fixture.

### Lacunes bloquantes et portée exacte

- **Pas un cutover produit**, aucune fusion ou publication effectuée ici : anciens onglets/offline continuent d'écrire localStorage sans coopérer ; migration réelle, coexistence interversions, export/restauration ZIP, photos/blobs, nettoyage et tous les autres écrivains restent non qualifiés. Le code ne corrige pas la production actuellement déployée.
- La preuve masque les actions non portées ; elle ne reproduit pas encore l'appel effectif d'une action historique non portée pour prouver son refus. Il faut un test négatif explicite de cette frontière, pas interpréter l'absence de boutons comme ce test.
- Il manque notamment les tests concurrents de modification d'une même étape et de champs distincts, l'alignement carte/liste, le blocage natif d'ouverture suivi d'un succès tardif, les invariants d'identité/liens et l'examen indépendant du contrat (dont dates si les métadonnées du voyage changent concurremment, captures détachées et ordre des rafraîchissements). Les notifications neutralisées sont un test synthétique de vue périmée, pas une preuve d'échec natif de BroadcastChannel.
- La preuve abort est réelle mais le quota natif et l'éviction restent non testés. Validation de l'enveloppe seule ne prouve pas la migration ni tous les invariants inter-collections. L'autorité expose encore un callback générique et des crochets de test ; elle doit être durcie et revue avant usage hors qualification. `StopDetails` conserve ses comportements normaux en mode historique.

## Paire de transfert — format et portée (lot 18b)

`Sauvegardes → Préparer un transfert` capture les données déjà enregistrées, sous le verrou de durabilité jusqu'à la fin des lectures de photos. Les deux téléchargements proviennent d'une copie locale datée et figée. Le commentaire ZIP de `manifest.json` contient seulement l'empreinte salée de la préparation familiale, pas les vols ni son contenu. Le JSON contient le sel aléatoire et l'empreinte des octets du ZIP. Le ZIP reste un carnet v2 pour les anciens lecteurs ; le JSON familial conserve son enveloppe d'origine et ajoute une liaison facultative. Les exports individuels ordinaires sont inchangés.

Dans la v3 dédiée, les deux fichiers associés sont vérifiés avant import ou aperçu de réconciliation, et un point de reprise associé ne peut pas être remplacé par deux fichiers non associés. Les sauvegardes historiques valides non associées restent lisibles, avec avertissement. L'association n'est ni une signature du navigateur source, ni une preuve de fraîcheur ou d'ascendance ; prévisualisation et confirmation sont toujours nécessaires. Aucun transfert automatique, aucun changement des données source ; les brouillons, l'audio et les préférences ne sont pas inclus. Le verrou local ne clôt pas les écritures d'anciens clients non coopératifs.

Le harnais `tests/transactional-proof/workspace.config.ts` exige désormais `NORMAL_WORKSPACE_DIST` en plus de `WORKSPACE_DIST`, `LEGACY_WORKSPACE_DIST` et `LEGACY_TRANSFER_FIXTURES`. Il utilise quatre origines loopback (16842–16845) pour le vrai workspace, sa restauration vierge, le build historique exact et le build normal source. Les archives de test sont exclusivement synthétiques. Ce lot ne qualifie pas l'activation du portail ni un cutover sur le site.
