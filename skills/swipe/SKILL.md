---
name: swipe
description: Montre des propositions UNE PAR UNE, en grand, à glisser à droite (gardé) ou à gauche (refusé), et tient la liste des acceptés et des refusés d'une fournée à l'autre. Déclencher sur « /swipe », « je veux swiper », « montre-m'en plein et je te dis lesquels je garde » — noms, idées, textes, logos, images, personnages, tout ce qui se juge par oui ou non. NE PAS utiliser pour affiner ou mélanger des maquettes d'écran (→ `draft`), ni pour un choix unique entre 2 à 4 options (→ `ask`).
---

# swipe — trier des propositions par glissement

`draft` fait converger vers UNE direction. Ici chaque proposition est jugée seule, oui ou non : le résultat est une LISTE.

## La boucle
1. **Sujet et critère.** Relève ce que l'utilisateur aime et rejette déjà (fil, `brain_query`, `liste.json` du sujet).
   Dossier du sujet, dans le projet : `.autowin-data/swipe/<sujet>/` (vérifie qu'il est ignoré par git).
2. **Fabrique les cartes, TOUTES dans un seul tri** : 8 à 12 par défaut, le nombre demandé sinon (150 au plus par page).
   Une fournée ne se découpe jamais en « page 1 sur 3 » : l'utilisateur veut un seul paquet à glisser et un seul tri à
   envoyer. Elles sont vraiment différentes : chacune a sa propre idée, pas une autre couleur
   de la voisine. Images : `node scripts/image-chatgpt.mjs` (gratuit), 4 en parallèle, avec en `--reference` l'image que
   l'utilisateur aime. Lis chaque image : une ratée ou hors critère est refaite, jamais montrée.
3. **Écris `cartes.json`** : `{ "titre", "cartes": [{ "nom", "resume", "image": "images/x.png" }] }`, `html` à la place
   d'`image` pour un texte ou un dessin. Images transparentes : ajoute `"fond": "#a99be8"` (ou la couleur du projet),
   sinon un contour noir disparaît dans un thème sombre. Puis, depuis le dépôt Autowin :
   `node scripts/swipe.mjs <cartes.json> --out <tour.md>`.
4. **Contrôle** : `node scripts/html-interactif-apercu.mjs <tour.md>` en 0, et lis une capture.
   `images.plusPetiteLargeur` sous 250 = floues en grand : recadre les images au ras du sujet, ne découpe pas le tri.
5. **Montre** : outil `montrer_bloc` avec le chemin de `tour.md`, puis une phrase. Jamais de `ask` : il clôt le tour.
   L'utilisateur glisse, ou utilise les boutons ou les flèches du clavier ; un clic sur une miniature triée la
   remet en grand pour la rejuger ; un champ sous la carte prend une remarque, qu'il garde ou refuse ;
   le bouton du bas pose son tri dans la saisie.

## Quand le tri revient
Message « Tri « titre » — GARDÉS (n) : … — REFUSÉS (n) : … » :
1. `node scripts/swipe.mjs <cartes.json> --noter "<message>"` met `liste.json` à jour (code 0 exigé). Fais-le AVANT de
   remplacer `cartes.json`. Les « — Remarque « nom » : … » y entrent aussi : chacune est une demande sur SA carte,
   à traiter dans la fournée suivante.
2. Dis en deux lignes ce que les gardés ont en commun et ce qui fait refuser les autres : une hypothèse, qu'il corrige.
3. Propose une fournée dans cet esprit si la liste n'est pas complète. Les « PAS VUS » y reviennent d'abord ; une carte
   triée ne revient jamais (le script la refuse).
4. Garder n'est pas intégrer : les gardés n'entrent dans le projet que sur demande.
