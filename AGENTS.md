# Autowin OS — contexte du dépôt

> Relu à CHAQUE tour, après la constitution. Uniquement des FAITS sur ce dépôt.
> Règles de comportement : `src/main/consignes/constitution.ts`. Leçons et historique : le Brain.
> Plafond : 64 Ko PARTAGÉS avec les AGENTS.md des dossiers parents du même dépôt (le plus proche
> servi d'abord) ; au-delà, la coupe est signalée à l'agent avec le chemin du fichier complet.

## Carte
- Electron + React + TypeScript.
- `src/main/` processus principal (orchestration, modèles IA, contrôles, outils du chat)
- `src/renderer/` interface React · `src/preload/` pont IPC · `src/shared/` types partagés
- `skills/<nom>/SKILL.md` skills · `scripts/` outillage (node, ps1, py)
- `entreprise/<nom>/` tout ce qui est propre à une entreprise — le code ne l'importe JAMAIS ;
  ignoré par git (`.gitignore`), il reste sur le poste
- Distant unique : `origin` = GitHub `Raphi52/Autowin-OS` (Azure débranché le 2026-10-16)

## Sources uniques — on édite ICI, nulle part ailleurs
- Constitution → `src/main/consignes/constitution.ts`
- Consigne du chat → `src/main/consignes/chat-pilotage-prompt.ts`
- Consignes scout/frame/build/clean/judge → `src/main/consignes/phase-briefs.ts` (pas `skills/*/SKILL.md`)
- Chargement de ce fichier → `src/main/consignes/context-files.ts`
- Outils directs du chat → `src/main/chat/chat-mcp.ts`
- Charge du poste permise à Autowin (80 % du processeur et de la mémoire) → `src/main/app/limite-du-materiel.ts`
- Dossier de données → `src/main/app/app-data.ts` (`.autowin-data/`)

## Vérifier
- Typage : `npm run typecheck` — jamais `tsc -p` à la main (faux TS6307).
- Test ciblé : `npx vitest run <fichier.test.ts>` ; `x.ts` a son test `x.test.ts` à côté.
- Plus de 3 fichiers de test, `vitest related` ou la suite entière : le lancement fait la queue (2 à la fois sur tout le poste,
  10 min au plus) ; jusqu'à 3 fichiers, il part tout de suite. État de la file : `node scripts/places-de-tests.mjs`.
- Le typage passe un à la fois sur le poste, dans sa propre file (6 s seul, 197 s en médiane quand plusieurs se gênaient).
- Lint : `npm run lint` (`scripts/lint.mjs`) : tout le dépôt, erreurs seules, une place dans la file des gros tests ;
  sur tes fichiers, `npx eslint <fichiers>` part tout de suite et montre aussi la mise en forme.
- Coût mesuré, poste chargé (12 suites en même temps) : test ciblé 1 min, typage du seul `src/main` 9 min. Le typage
  n'apprend rien quand aucun type, import ni signature n'a changé.
- `npm test` = typage + TOUTE la suite + lint : long. L'app joue toute la suite chaque nuit à 3 h
  (`src/main/task-manager/suite-de-nuit.ts`) et n'ouvre un fil que si elle échoue ; manquée, elle est
  rattrapée une fois, 3 min après la réouverture de l'app.
- La suite entière est refusée aux agents, sauf bornée à 2 min (`timeout 120 …`) ou demandée par
  l'utilisateur dans son dernier message (`src/shared/garde-suite-entiere-scout.ts`).
- Un test qui crée de vrais dépôts git entre dans `GIT_LOURDS` (`vitest.config.ts`) : ce groupe se joue après les autres,
  un fichier à la fois. Un `maxThreads` posé sur un groupe est ignoré par vitest 3.2.7 (`tests/git-lourds-en-serie.test.ts`).
- Quels tests rougissent les contrôles, et pourquoi (instable, déjà rouge, dû au changement) :
  `node scripts/alertes-des-tests.mjs --jours 7`, avec `--donnees` depuis une copie de travail.
- Ce que les tests attrapent : `scripts/defauts-injectes.mjs` casse le code exprès, un défaut à la fois. Il modifie les
  sources sur place et refuse le dossier partagé : une copie séparée, où rien d'autre ne tourne pendant ce temps.
- Avant un envoi, l'app joue le typage et les seuls tests propres aux fichiers touchés (`x.test.ts`, `x.*.test.ts` ;
  au-delà de 20, `x.test.ts` seul) ;
  les fichiers sensibles (`envoiAllege` dans `package.json`) gardent tous les tests liés (`src/main/verify/envoi-allege.ts`).
- Preuve d'interface : `node scripts/ui-capture.mjs --code-dev`
  (sans `--code-dev`, la capture montre l'app empaquetée, donc sans ta modification).
  Une interface nouvelle se regarde sur un thème sombre ET un clair : `--theme nebuleuse-verre`
  puis `--theme holographique-clair`.
- L'app de dev s'ouvre sur l'interface compilée si elle correspond aux sources (`scripts/interface-compilee.mjs`),
  puis passe à Vite dès qu'une source change ; `npm run dev:interface` démarre sur Vite directement.
- Le lanceur (`scripts/launch_dev.py`) reprend le moteur déjà compilé s'il correspond aux sources
  (`scripts/launch_dev_moteur.py`), sinon il compile ; `npm run dev` tapé à la main fait de même.
- Moteur à jour, le lanceur passe par `scripts/dev-rapide.mjs` : Electron s'ouvre sans attendre Vite. Mesurer un
  lancement complet dans un bureau caché : `node scripts/banc-demarrage.mjs` (3,5 s, contre 6,0 s par npm).
- Cache de Vite de l'interface : `.autowin-data/vite/`, un par copie de travail (`electron.vite.config.ts`).

## Scripts — chercher avant d'écrire, ranger selon leur durée de vie
- Avant d'écrire un script : `node scripts/trouver-script.mjs <mots>` cherche dans l'en-tête de ceux
  du dépôt et donne leur usage ; `--tout` rend le catalogue par famille.
- Script pour CE travail seulement (sonde, mesure, correctif d'un coup, preuve d'un tour) :
  `.autowin-tmp/<id du fil>/`, ignoré par git et purgé par `/gc` après 7 jours sans modification.
- `scripts/` ne reçoit qu'un outil que d'autres demandes rappelleront : la première ligne de son
  commentaire d'en-tête dit ce qu'il fait (`scripts/trouver-script.test.mjs` refuse sinon), et il a son test.
  Propre à une entreprise → `entreprise/<nom>/scripts/`.
- Un script de `scripts/` que plus rien n'appelle ni ne lance est proposé à la purge par `/gc`
  (`scripts/gc-scripts-inutilises.mjs`).

## Interface — déclinable avec nos thèmes, par défaut
- Une couleur passe par un jeton : `var(--text)`, `--text-dim`, `--line`, `--bg-0` à `3`, `--gold`,
  `--rose`, `--ok`, `--warn`, `--err`. Transparence : `color-mix(in srgb, var(--gold) 30%, transparent)`.
- Jeton neuf : sa valeur dans `src/renderer/src/assets/theme.css` ET dans le bloc clair de `src/renderer/src/assets/theme-modes.css`.
- Jamais `var(--x, #hex)` : la valeur de secours est une couleur en dur, et les couches générées la recopient.
- Taille de police : en `px` dans une feuille, elle suit la jauge des réglages d'apparence
  (`scripts/taille-des-textes.mjs`) ; dans un style React, écrire `calc(12px * var(--taille-texte, 1))`.
- Réglages d'apparence (fond, panneaux, icônes, taille) : `src/renderer/src/apparence/` ; les couleurs
  de chaque fond : `scripts/theme-tableaux.mjs`.
- Icône (dessin SVG, « × », « ▾ », émoji d'action) : `<IconeGeste nom="…">` ou `<Glyphe>`
  (`src/renderer/src/apparence/icones.tsx`), pour suivre le jeu choisi ; en dur, elle est refusée par
  `src/renderer/src/apparence/icones-partout.test.ts`.
- Couleur qui doit rester fixe (décor 3D, papier) : commentaire `couleur-fixe: <raison>` sur sa ligne.

## Garde-fous — ils BLOQUENT vraiment
- `src/main/gardes/separation-entreprise.test.ts` : test rouge si un fichier hors `entreprise/`
  nomme l'entreprise ou ses termes propres (fichiers non suivis compris).
- `.githooks/pre-push` refuse trois cas, et seulement ceux-là :
  1. un push d'agent directement sur `main`/`master` sans `ALLOW_MAIN_PUSH=1`.
     Sur ce dépôt, on pousse DIRECTEMENT sur `main` avec `ALLOW_MAIN_PUSH=1`, sans PR
     (`npm run publier:main` pose la variable) ;
  2. un push vers GitHub dont un commit contient `entreprise/` (même pour un humain) ;
  3. un push vers GitHub qui envoie un nom ou un terme d'entreprise (fichier d'un commit envoyé,
     chemin ou message de commit) : `scripts/separation-avant-push.mjs`, mêmes règles que le test.
  Il ne vérifie PAS qu'un push a été demandé.
- Au commit, les mêmes règles refusent déjà un nom ou un terme d'entreprise : dans les fichiers
  (`.githooks/pre-commit`) et dans le message (`.githooks/commit-msg`), copies de travail comprises.
- `scripts/garde-npm-modules.mjs` : refuse une commande npm qui modifie `node_modules`
  pendant que l'app tourne (l'exe Electron est verrouillé, l'install casse à mi-chemin).
- `scripts/couleurs-en-dur.mjs` : le commit (`.githooks/pre-commit`) et la suite refusent qu'un
  fichier d'interface nouveau ait une couleur en dur, qu'un ancien en gagne, ou qu'un jeton
  littéral de `theme.css` n'ait pas de valeur claire. Plafonds par fichier :
  `scripts/couleurs-en-dur.plancher.json` ; `--baisser` enregistre une baisse, sans jamais monter.
  Le commit d'une copie de travail d'agent n'y passe pas : seule la suite l'y tient.
- `scripts/appels-bloquants.mjs` : même cliquet pour `execFileSync`, `execSync` et `spawnSync` dans
  `src/main` hors tests (ils figent la fenêtre) — plafonds : `scripts/appels-bloquants.plancher.json`.
  À la place : `execFileHorsFil` (`src/main/gel/execution-hors-fil.ts`) avec un délai maximal.
- `scripts/suppressions-recursives.mjs` : le commit et la suite refusent `rmSync` récursif dans `src/main`, et dans un
  test qui crée un dépôt git ou un lien. Sous l'Electron de l'app, il échoue sur la lecture seule et vide la cible d'une
  jonction. À la place : `supprimerArbre` ou `supprimerArbreAsync` (`src/main/fichiers/fs-supprimer.ts`).

## Règles du dépôt — refusées par le hook des agents (`src/shared/garde-git-destructeur.ts`)
- Arrêt d'Electron/node PAR NOM, `git stash`, `reset --hard`, `checkout`/`restore` de tout l'arbre,
  `clean -f`, `npm run format` (`prettier --write .`) : plusieurs fils travaillent dans ce même
  dossier ; on ne touche que SES fichiers (`prettier --write <chemin>` reste libre).
- `grep -r` lancé depuis la racine, ou sur tout `.autowin-data` ou `.autowin-tmp` : il lit les copies de travail des
  autres fils (6 min mesurées). `git grep -n <motif>` répond en 1 à 2 s (`src/shared/garde-recherche-recursive.ts`).
- Non vu par le hook : arrêter ou relancer Electron par PID ou en différé — interdit aussi → `restart_app`.
- Commit demandé par l'app (accord de l'utilisateur, 06/11/2026) : quand un lot de plan est refusé
  parce que TES fichiers non commités le bloquent, l'app t'envoie un ordre. Travail terminé et
  vérifié → commite-le (`git commit -- <tes chemins>`, sans pousser) ; sinon, préviens le chef.
  Source : `src/main/orchestration/plans-de-lots-app.ts` (`#demanderLeCommit`).

## Lire l'état de l'app
- Tout vit sous `.autowin-data/autowin-os/` (pas directement sous `.autowin-data/`).
- `conversations.json` = instantané (fils actifs seuls) ; `conversations.json.journal.jsonl`
  = état vivant (il n'existe AUCUN `journal.jsonl` à la racine).
- Archives : `conversations.json.archive/`.
- RUN.md légers (une fiche par nouvelle demande, écrite par l'app) : `demandes/<conv>/<slug>-<date>/RUN.md`,
  volontairement hors de `runs/`. `demandes/index.jsonl` dit quelle fiche porte quel message ;
  `demandes/ecarts.json` compare les fiches au Board, recalculé après chaque fin de tour.
- Ce qu'un tour a VRAIMENT affiché : `turn-journals/<conv>/<turnId>.jsonl` (deltas, commandes,
  `resumed`) ; la sortie brute du modèle : `run-stdout/<token>.stdout.jsonl`, `token` lu dans
  l'événement `provider-journal` du même journal de tour.
- `scripts/conversations-sur-disque.mjs` est un MODULE à importer
  (`texteDuMessage`, `lireArchives`, `ajouterArchives`), pas une commande : lancé seul, il ne sort rien.
- Défauts et usage MESURÉS, la matière d'un scout sur ce dépôt (une source, un relevé) :
  - gels de la fenêtre : `node scripts/gels-classement.mjs --jours 7` les classe par appelant, remonté
    au fichier:ligne des sources ; `--json` donne `sources` et `carte` à ses `--top` premiers appelants ;
  - erreurs d'outil qui reviennent d'un fil à l'autre : `murs-rencontres.json`, chaque mur daté
    porte `derniereFois` (une chaîne seule = ancien format, sans date) ;
  - pistes déjà proposées, prises ou ignorées : `scout-pistes.json` ; une piste reproposée se compte
    en valeurs distinctes de `run`, jamais en lignes ;
  - saisies de l'utilisateur : `saisies-utilisateur.jsonl` (`voie` : `message` ou `orientation`) ;
    la remise de chaque consigne envoyée pendant un tour : `orientations-en-cours.jsonl` (`par` :
    `controle` = à l'outil suivant, `tour` = entre deux appels au modèle, `rendue` = en fin de tour) ;
  - attente des lots d'un plan : `node scripts/temps-des-lots.mjs` dit combien tournent ensemble, ce qui
    retient les autres, et rejoue les plans finis avec les règles de départ du code ;
  - temps passé À L'INTÉRIEUR d'un lot (modèle, tests, attente, terminal) et poids de son contexte :
    `node scripts/temps-dans-les-lots.mjs --depuis AAAA-MM-JJ` ;
  - dépense d'un fil : `node scripts/cout-du-fil.mjs <id du fil>` la répartit par exécution et par
    étape, et range les refus du contrôle final par origine (juge, fix-gate, nettoyage).

## Conventions
- Français partout : commentaires, libellés, messages de commit.
- Un commentaire dit le POURQUOI, pas le quoi ni l'historique : aucun renvoi `conv-NNN` (le lecteur
  n'ouvrira pas ce fil). La provenance vit dans le message de commit, que `git blame` retrouve.
  Contrôle : `node scripts/retirer-conv-commentaires.mjs --verifier <dossiers>` (code 1 s'il en reste ;
  `--appliquer` les retire, sans option il simule).
- Commit : `type(zone): phrase en français (conv-NNN)` — feat, fix, refactor, test, docs.

## Tenir ce fichier à jour
- Suivi par git : il se modifie et se commite comme du code (`docs(agents): …`). La source d'un fait
  va dans le message de commit, jamais dans le texte : `git log -p AGENTS.md` la retrouve.
- Un fait par ligne, que le dépôt peut prouver ; chaque chemin s'écrit en entier depuis la racine.
- `src/main/consignes/agents-md-faits.test.ts` le rejoue à chaque `npm test` : un chemin cité absent
  ou tronqué, un script npm inconnu, un renvoi à un fil ou un fichier sorti de git → rouge. Un fait clé
  y a aussi sa paire (citation mot pour mot + contrôle) : reformuler ce fait, c'est mettre sa paire à jour.
- Leçon, historique, préférence personnelle : pas ici. Au Brain, ou dans le profil de l'utilisateur.
