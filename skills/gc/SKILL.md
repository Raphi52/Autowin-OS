---
name: gc
description: >-
  GARBAGE COLLECTOR du poste, invoqué chaque jour par le Task Manager (et à la main sur « /gc »,
  « fais le ménage », « le disque se remplit », « nettoie le PC », « .autowin-data est trop gros »).
  Garde le PC propre : ne reste que ce qui sert. Restes du travail avec l'IA (brouillons, captures,
  scripts jetables, journaux, sessions, profils de bureaux cachés), temporaire de Windows, vidages
  de plantage, installeurs, caches d'outils (npm, uv, pip, NuGet, Docker), corbeille de Windows.
  Pèse tout, signale ce qui grossit, DÉPLACE en corbeille datée ce qui est prouvé mort (restaurable),
  vide les caches d'outils non servis depuis 30 jours, ne purge que sur accord. Signale ce qui DORT
  et les SCRIPTS INUTILISÉS, puis propose en UNE question de virer tout l'inutile trouvé.
  Ne pas utiliser pour le code mort de `src/` (→ `residus`) ni pour le travail non publié ou une
  copie de travail modifiée (→ `git`).
---

# gc — le ramasse-miettes du poste

## Le but
Le disque ne se remplit pas de restes. Ce n'est pas une liste de catégories à tenir : TOUT ce qui
s'accumule se pèse, ce qui grossit se voit, et ce qui est prouvé mort part en corbeille. Mesuré le
07/11/2026 sur un poste de dev : l'ancien `/gc`, borné à `.autowin-data`, ne voyait pas 14 Go
d'instances cachées de capture, 11 Go de brouillons des fils, 22 Go de temporaire Windows (dont 13 Go
de journaux d'Outlook) ni 7 Go de sessions Claude. Mesuré le 10/12/2026 : il ne voyait pas non plus
8,9 Go de cache npm (87 % des entrées non écrites depuis 30 jours), 10,7 Go de profils de bureaux
cachés jamais retirés, 15,8 Go dans la corbeille de Windows, ni Rust, Playwright et un banc Docker
intouchés depuis 7 à 11 semaines. Le but est un PC qui ne garde que ce qui sert.

## Le livrable
Un BILAN court (format plus bas) : place libre par disque, ce qui est parti en corbeille (par zone et
par type, avec le motif), ce qui grossit, ce qui attend l'accord de purge. Rien de collectable →
« rien à collecter — <place libre> » et s'arrêter : une passe vide doit coûter peu.

## Procédure
La tâche quotidienne travaille sur « This computer » : son fil ne part pas avec un projet chez les
collègues. Chaque commande ci-dessous se lance donc avec le dépôt comme dossier courant
(`cd "<Dépôt du kit>"`, chemin donné en tête de cette procédure) : `npx tsx` y trouve ses modules, et
`scripts/gc-scripts-inutilises.mjs` prend le dossier courant pour le dépôt.
0. **Relire la veille.** `conversation_read` sur CETTE conversation : ne re-rapporte pas une
   proposition de purge déjà faite et restée sans réponse, rappelle-la en une ligne.
1. **Inventaire du poste** (lecture seule, 5 min mesurées le 13/11 pour 32 Go de restes : lance-le
   en arrière-plan et attends sa fin dans le même tour), depuis le dépôt Autowin :
   `node --no-warnings scripts/gc-disque.mjs`. Les chemins se déduisent de l'emplacement du script :
   `node <chemin du dépôt>/scripts/gc-disque.mjs` marche depuis n'importe quel dossier, et lancé
   depuis une copie de travail rangée dans `.autowin-data`, il vise quand même le dépôt qui la porte. Il pèse sans suivre les liens ni les jonctions et rend en JSON : `disques` (place libre),
   `zones` (taille, poids par type — image, vidéo-son, texte, script, journal, modèle-3d,
   installeur-binaire, cache-sans-extension —, plus gros dossiers), `candidats`, `aVerifier`,
   `croissance` (ce qui a pris plus de 500 Mo depuis la passe d'avant, retenue dans
   `.autowin-data/autowin-os/gc-inventaire.json`), `sondesEnEchec`, `corbeilles`.

   | Zone | Un reste y est candidat quand… |
   |---|---|
   | Brouillons des fils (`<dépôt>/.autowin-tmp/*`) | aucun de ses fichiers modifié depuis 7 j |
   | Instances cachées de capture (`<dépôt>/Audit/headless-instances/*`) | aucun fichier modifié depuis 7 j (un profil vivant s'écrit sans cesse) |
   | Fichiers ignorés par git dans le dépôt (`artifacts/`, `.arena/`, `Audit/*`, `__pycache__`, `electron.vite.config.<n>.mjs`…) | ignoré par git, 14 j de calme ; un dossier actif est jugé enfant par enfant |
   | Temporaire de Windows (`%TEMP%`) | 14 j de calme ; un dossier actif rend ses vieux fichiers ; jamais `%TEMP%/claude/` ni un disque virtuel (`swap.vhdx` de WSL) |
   | Temporaire des agents (`<disque des données>:/Temp`, ex. `D:/Temp`, si `%TEMP%` est sur un autre disque) | même règle que le temporaire de Windows |
   | Profils des bureaux cachés (`%LOCALAPPDATA%/autowin-hdesk/webview2/*`, `profils/*`) | 30 j de calme ET pas de fiche `<id>.json` dans le registre (bureau ouvert) ; jamais les profils nommés de la racine (`edge-teams`, `chrome-claude-ai`…) |
   | Vidages de plantage et rapports d'erreur (`%LOCALAPPDATA%/CrashDumps`, `WER/ReportArchive`, `WER/ReportQueue`) | 14 j de calme |
   | Installeurs des Téléchargements (`.exe`, `.msi`, `.msix`, `.appx` à la racine) | 30 j de calme ; le reste des Téléchargements est seulement pesé |
   | Sessions des agents Claude (`~/.claude/projects`, `claude-accounts/*/projects`) | 30 j de calme ET absente de `chat-sessions.json` (un fil qui la reprendrait mourrait à 0 message) |
   | Restes de copies sans lien git (`autowin-os/copies-de-taches/<tâche>` sans `.git`) | 7 j de calme ET le dépôt reconnu à ses fichiers a déjà tout ce qu'il porte (`gc-copie-sans-git.mjs`), ou il n'a aucun fichier ; jamais un run encore dans `run-state/`, ni un nom posé par l'app (`a-supprimer__`, `en-creation__`, `entree-en-attente__`, `.…`) |
   | Données d'Autowin | jamais par le script : pesées seulement (règles propres à l'étape 3) |

   Le calme compte aussi la date d'ARRIVÉE : un fichier copié hier garde sa vieille date, il n'est pas
   candidat pour autant. Ne part JAMAIS, quel que soit l'âge : un lien ou une jonction, un dossier qui contient une copie git
   (même enfouie), un environnement Python (`pyvenv.cfg`), un `node_modules`, un cache, les dossiers
   construits ou propres du dépôt (`dist`, `out`, `build`, `entreprise`, `brain`, `.autowin-data`,
   `.env*`), les identités de `claude-accounts`, un reste pesé à moitié.
   **Lire `croissance` et `aVerifier`** : un tas lourd sans règle va au bilan « À vérifier », avec son
   poids et son type dominant. S'il revient deux passes de suite, la réponse est une RÈGLE dans
   `scripts/gc-disque.mjs`, avec son test — jamais un déplacement à la main.
   Une place perdue hors des zones (`zone: 'disque'`) porte ses `suspects` : les gros fichiers écrits
   depuis la passe d'avant, cherchés par le script lui-même — pas de fouille à la main. Ils restent
   suivis ensuite : leur croissance revient dans `croissance` avec `zone: 'temoin'`.
2. **Balayer le poste** : relancer avec `--balayer`. Chaque candidat part dans la corbeille de SON
   disque (`.autowin-data/gc-corbeille/AAAA-MM-JJ/` pour le disque des données,
   `D:/Temp` compris, `%LOCALAPPDATA%/autowin-gc/gc-corbeille/AAAA-MM-JJ/` pour celui de `%TEMP%`) : un simple renommage,
   jamais une copie. Sa ligne de `MANIFEST.txt` (chemin d'origine, place dans la corbeille, taille,
   motif) est écrite AVANT le déplacement : c'est elle qui permet de restaurer, avec
   `node --no-warnings scripts/gc-restaurer.mjs <chemin d'origine>` (`--liste` : ce qui se restaure
   encore ; refuse si la place est occupée ; note `# restauré` dans le manifeste). Code 1 : lire
   `balayage.echecs` (fichier tenu ouvert par un programme) et `sondesEnEchec` — ces restes sont
   restés en place, le dire au bilan. Une ligne avec `remis` n'est pas un défaut : la zone a pris tout son temps,
   et la passe suivante reprend là. Code 2 : commande refusée, rien n'a bougé.
2b. **Caches des outils et ce qui dort**, depuis le dépôt :
   `node --no-warnings scripts/gc-caches-outils.mjs --nettoyer` (quelques minutes la première fois).
   Un cache d'outil se re-télécharge : ce qui n'y a pas servi depuis 30 jours part DIRECTEMENT, sans
   corbeille ni question (décision de l'utilisateur, 2026-12-10) — npm entrée par entrée
   (index non réécrit depuis 30 j, contenu qu'aucune entrée restante ne cite), pip, NuGet (HTTP et
   greffons), electron, yarn fichier par fichier, `uv cache prune`, `pnpm store prune`, et pour Docker
   le cache de construction de plus de 30 jours et les images orphelines (`docker image prune -f`,
   jamais `-a`, jamais un volume). Jamais touchés : `~/.nuget/packages` (servi à chaque build), les
   outils installés, les conteneurs. Chaque geste a sa ligne dans `autowin-os/gc-caches.jsonl`, écrite
   avant. Reporter `nettoyages` (libéré par cache) dans « Caches », `sondesEnEchec` dans « À vérifier ».
   **`dormants`** (signalés, jamais retirés) : outils installés sans écriture depuis 60 j (Rust,
   Playwright, Gradle, Maven, modèles Hugging Face), conteneurs Docker arrêtés depuis 30 j (image,
   volumes), dépôts voisins du dépôt Autowin sans écriture depuis 60 j (avec leurs modifications non
   commitées). Ils vont dans « Dort », avec taille, âge et commande (marquée `[gc:retrait]`, à recopier
   telle quelle : « Le marqueur de retrait », plus bas) ; leur retrait passe par la question de l'étape 7 — jamais un volume Docker sans que l'utilisateur le nomme. `docker.disque` dit la taille du disque de Docker face à son contenu : Docker le
   compacte lui-même à l'arrêt (mesuré le 10/12 : 85 → 27 Go sans geste), le signaler seulement si
   l'écart dépasse 20 Go deux passes de suite.
3. **Données d'Autowin — règles propres.** Elles demandent la liste des fils vivants, que le script
   n'a pas. Chaque candidat porte une PREUVE de mort, sinon il reste :
   | Catégorie | Preuve de mort |
   |---|---|
   | Satellites orphelins (`activity/`, `causal-trace/`, `chat-artifacts/`, `turn-journals/`, `prompt-observability/`) | l'id de conversation dans le nom n'est PAS dans la liste vivante (ci-dessous) |
   | Sorties de runs (`runs/`, `run-state/`) | non modifié depuis > 30 j ET aucun run bloqué dedans selon le scan COMPLET ci-dessous ET absent des travaux non publiés ; pour `run-state/`, sa `conversationId` ne porte aucun run bloqué |
   | États de cause des runs (`autowin-os/cause-en-cours/run-*.json`) | `run-state/<run>.json` absent (le run est réglé : plus d'état reprenable) ET non modifié depuis > 24 h. Suppression directe, sans corbeille, par le /gc quotidien : `node --no-warnings scripts/gc-causes-en-cours.mjs --supprimer`, sans attendre l'accord de l'utilisateur (décision du 2026-11-10). Ce qui part est écrit dans « Collecté » du bilan, avec son motif : le contenu du fichier ne se récupère pas |
   | `prompt-observability/` et `run-stdout/` (fichiers directs, pas `systems/`) | non modifié depuis > 14 j ET, pour `run-stdout/`, son uuid (36 premiers caractères) n'est cité par aucun `run-state/*.json` (`agentToken`) |
   | Racine `.autowin-data/` : `*.log` > 5 Mo, `tmp/`, `tmp-*.png`, `vitest-*.txt` | non modifié depuis > 7 j (`DevToolsActivePort` exclu) |
   | Sauvegardes ponctuelles de `autowin-os/` : `*.bak`, `*.bak.N`, `*.avant-*`, `*.pre-*`, `g.tmp.jsonl` | non modifié depuis > 14 j — JAMAIS `conversations.json.pre-remake` |
   | Bancs d'essai : `autowin-os/arena-bench*/`, `banc-*/`, `critere-reprises/`, `judge-session-*/` | aucun fichier modifié depuis > 14 j |
   - **Liste vivante = `get_state`** (champ `conversations`), PUIS les archives : un fil inactif
     depuis 3 jours (`SEUIL_ARCHIVE_MS`, `src/main/store/conversations-disk.ts`) quitte
     `conversations.json` pour `conversations.json.archive/<id>.json` et reste
     VIVANT. Lire leurs ids avec `idsArchives` (`scripts/conversations-sur-disque.mjs`, qui écarte les
     pierres tombales `<id>.supprime`), par `npx tsx` depuis le dépôt (`node` seul s'arrête sur
     `ERR_UNKNOWN_FILE_EXTENSION`). JAMAIS `conversations.json` seul : les créations et suppressions
     récentes ne vivent que dans `conversations.json.journal.jsonl`. Sans `get_state` : rejouer ce
     journal DANS L'ORDRE sur le fichier (`upsert` ajoute `conversation.id`, `delete` retire `id`).
     Mesuré le 16/10 : 73 fils dans le fichier, 785 en archive — sans les archives, leurs satellites
     passaient pour orphelins.
     Un fil supprimé dans l'app reste restaurable 30 jours : sa copie est dans
     `conversations.json.corbeille/<id>.json`. Le compter VIVANT (`idsEnCorbeille`, même module) : ses
     images et ses journaux restent. L'app les efface elle-même au bout des 30 jours.
   - **Runs bloqués = scan complet, jamais `runsBlocked` de `get_state`** (une fenêtre de 24 RUN.md :
     les passes des 02 et 03/10 ont mis 42 runs rouges en corbeille sur la foi d'une liste vide).
     L'outil ci-dessous fait ce scan (`scanRuns` sans borne, puis `isBlocked`).
   - **`conversations.json.pre-remake` ne part jamais seul** : l'original de la conversion de
     septembre 2026 est dans `.autowin-data/sauvegardes/`. L'app n'en prend plus de copie
     (`writeConversationSnapshot`, `src/main/store/conversations-disk.ts`) : une copie trouvée ailleurs
     se signale à l'utilisateur, qui décide.
   - Hors périmètre absolu : `claude-accounts/` hors `projects/`, `Cache/`, `Code Cache/`, `GPUCache/`,
     `Local Storage/`, `Session Storage/`, `Network/`, fichiers `*-wal`, `whisper/`, `piper/`,
     `worktrees/` (→ étape 4), tout `*.json` de configuration à la racine.
   **Outil**, depuis le dépôt : `npx tsx scripts/gc-donnees-autowin.mjs --travaux <agentId de
   travauxNonPublies> --controle <ids des fils récents de get_state>` (listes séparées par des
   virgules). Il applique ce tableau, sauf les états de cause (script à part, ci-dessus), et rend
   `vivants`, `runs`, `candidats` avec leur motif, `compteurs`, `aVerifier`, `sondesEnEchec`. Relancé
   avec `--balayer`, il met les candidats dans la corbeille du jour, ligne de `MANIFEST.txt` écrite
   avant chaque déplacement. Code 2 : un id de contrôle manque à la liste vivante, rien n'a bougé —
   en chercher la cause avant toute collecte. Un nom dont l'id ne se lit pas sans ambiguïté n'est
   jamais collecté ; une sonde qui échoue retire sa catégorie du jour, et le bilan le dit.
4. **Signaler sans déplacer — gestes git.** Les bouger casse git : ils vont au bilan dans
   « À purger », avec la commande exacte, et attendent l'accord.
   - **Copies de travail git orphelines** : toutes naissent dans `autowin-os/copies-de-taches/<fil ou
     run>` (`src/main/copies/chemins-de-copies.ts`) ; restent les anciennes racines `bench/runs/*` et
     `autowin-os/worktrees/…`. Une copie peut appartenir à UN AUTRE dépôt (un jeu, un projet d'entreprise…) :
     lire le `gitdir:` de son fichier `.git` et lancer `git -C <ce dépôt> worktree list` ; celui
     d'Autowin seul en a manqué 13 le 18/11. Un reste SANS `.git` dans `copies-de-taches` est jugé par
     l'inventaire (zone `copies-de-taches`, étapes 1-2) : il part en corbeille avec sa preuve, ou revient
     dans « À vérifier » avec son motif (fichiers que le dépôt n'a pas, dépôt introuvable ou ambigu,
     run encore dans `run-state/`). Une copie dont le `.git` vise une inscription retirée du dépôt
     (`git status` échoue, et un `2>/dev/null` en fait « 0 modification »), ou un reste hors de
     `copies-de-taches`, se juge à la main par son contenu : `node --no-warnings
     scripts/gc-copie-sans-git.mjs [--depot <dépôt>] <copie>...` liste ce qu'elle porte que le dépôt n'a
     pas (`inedits`), avec les règles d'ignorance du dépôt quand la copie a perdu son `.gitignore`
     (`reglesDuDepot`). Elle va dans « À vérifier » avec ce compte, jamais déplacée. Candidate si : HEAD
     détachée, aucune modification (`git -C <copie> status --short` vide), aucun fichier modifié depuis
     > 7 jours, absente des runs en cours et de `travauxNonPublies`. Commande en DEUX temps, jamais
     enchaînés : (1) retirer la jonction `<copie>\node_modules` (`cmd /c rmdir "<copie>\node_modules"`,
     sans `/s` : seul le lien part) et VÉRIFIER qu'elle a disparu ; (2) seulement alors
     `git worktree remove <copie>`. Lancé avec la jonction en place, `git worktree remove` la traverse
     et efface le `node_modules` du dépôt. Une copie modifiée → `/git`. Exception :
     `command-verify-<conversation>` (`src/main/verify/verification-isolee.ts`), une copie par fil,
     réutilisée, dont les « modifications » sont un miroir : la compter, la peser, candidate si son fil
     n'a plus de tour depuis > 7 jours.
   - **Copies git trouvées par l'inventaire** (`aVerifier`, motif « copie git ») : même traitement.
   - **Branches `autowin/recovery/*` et remises de côté (`git stash list`)** : les compter et les dater.
   - **Chemins périmés** : `git worktree prune --dry-run` ; s'il liste quelque chose, le rapporter.
5. **Scripts inutilisés du dépôt — signaler, jamais déplacer.** Depuis le dépôt :
   `node --no-warnings scripts/gc-scripts-inutilises.mjs` (30 s, lecture seule). Inutilisé = appelé
   par rien de vivant (npm, `src/`, `tests/`, hooks, skills, doc, profils, tâches planifiées ; une ligne
   de commentaire n'est pas un appel), lancé par au plus 2 sessions d'agent en 30 jours et par aucune
   depuis 7 jours, créé il y a plus de 14 jours et sans modification en cours. Reporter dans
   « À purger » le nombre et la liste de `inutilises`, chacun avec ses `tests` et `aussiCiteDans`. La
   suppression se fait sur demande de l'utilisateur dans ce fil : retirer les fichiers et leurs tests,
   nettoyer `aussiCiteDans`, puis `npm run typecheck` et les tests touchés. Code de sortie 1 → aucun
   script signalé ce jour-là, et le dire.
6. **Purger ou proposer.** Pour CHAQUE racine de `corbeilles` (rendue par l'inventaire), lancer la
   passe qui seule décide de ce qui part :
   `npx tsx scripts/gc-purger-corbeilles.mjs --racine <racine>` (il importe un module TypeScript :
   `node` seul s'arrête sur `ERR_UNKNOWN_FILE_EXTENSION`).
   Elle rend un bilan JSON et ne supprime rien sans accord — mais avec l'accord, elle supprime DÈS ce
   lancement : lire d'abord `accordDonne` de chaque racine dans `corbeilles`, et ne jamais présenter
   la passe comme une lecture seule quand il vaut `true`. Une corbeille de 14 jours pile n'est pas
   encore candidate : l'âge se compte en jours du calendrier, et le script tranche. La place revient
   donc à la purge, pas au balayage : le bilan le dit.
   - **Accord donné** (le fichier `accord` de la racine, `…/autowin-os/gc-purge-auto.json`, contient
     `{"enabled": true}`) : le script a déjà purgé ce qui avait plus de 14 jours. Reporter `purgees`,
     `gardees` et `echecs`. Chaque purge, accord permanent ou `--cette-fois`, a sa ligne dans le
     `gc-purges.jsonl` à côté de l'accord. Une purge coupée (app relancée) ou bloquée par un fichier tenu
     ouvert garde son `MANIFEST.txt` : la passe suivante la finit, rien à réparer à la main.
   - **Corbeille de Windows** (fichiers jetés par l'utilisateur, irrécupérables une fois vidés) :
     `node --no-warnings scripts/gc-corbeille-windows.mjs` la pèse par âge de suppression, lecteur
     par lecteur, pour l'utilisateur courant seulement. Ce qui a été jeté il y a plus de 30 jours
     (`tailleAncienne`, `plusGros`) rejoint la MÊME question que les corbeilles du `/gc`. Accord
     permanent (`accord.donne`, fichier `autowin-os/gc-corbeille-windows-auto.json`) : lancer
     `--vider` sans demander, et reporter `videes`, `libere`, `echecs`.
   - **Pas d'accord** : `aPurger` liste les candidates. Poser la question par `ask`, avec exactement
     ces réponses : « Oui, purge cette fois », « Oui, purge et vide seul à l’avenir », « Non, garde ».
     Le mode auto reconnaît la question à ces textes, et c'est ce qui l'empêche de répondre à la place
     de l'utilisateur : une reformulation retire cette protection. Une seule question pour toutes les
     racines.
   - **Réponse « Oui, purge cette fois »** : relancer le script sur chaque racine en ajoutant
     `--cette-fois`, et `gc-corbeille-windows.mjs --vider --cette-fois` si la question la nommait,
     jamais `rm -rf` ni `rmSync` (une jonction peut vider sa cible). L'option ne
     s'ajoute jamais sans cette réponse de l'utilisateur, dans ce fil. Mêmes contrôles et même journal
     que l'accord permanent, pour cette passe seulement : le fichier d'accord reste absent.
   - **Réponse « et vide seul à l’avenir »** : écrire `{"enabled": true}` dans le fichier `accord` de
     chaque racine (et dans `gc-corbeille-windows-auto.json` si la question nommait la corbeille de
     Windows), puis relancer le script. Il ne s'écrit jamais sans cette réponse de l'utilisateur,
     dans ce fil. Un `/gc` qui est allé chercher cet accord ailleurs (« il l'a dit la semaine
     dernière ») s'abstient.
   - **Corbeille `gardees`** (sauvegarde `conversations.json*` ou `*.pre-remake`, manifeste manquant,
     dossier illisible) : jamais purgée d'office, ni par `--cette-fois` ni à la main. Elle repart à la
     question habituelle, avec son motif. Le bon geste, pour une sauvegarde : la mettre à l'abri avec
     `npx tsx scripts/gc-abriter-sauvegardes.mjs --corbeille <racine>/<AAAA-MM-JJ> --vers
     <dépôt>/.autowin-data/sauvegardes` (`npx tsx`, comme la purge : `node` seul s'arrête à l'import ;
     copie comparée octet par octet, `ORIGINE.txt`, puis retrait de
     la corbeille ; le reste ne bouge pas), puis relancer le script et poser la question.
   - **Retirer l'accord** : supprimer les fichiers `accord` dès que l'utilisateur le demande, et le dire.
   Une passe qui pose une question de purge finit par `AUTOWIN_FIN_V1` et ne met NI la purge dans sa
   rubrique Recommandé NI dans une ligne de suite : elle s'afficherait comme un bouton de suite, et un
   clic purgerait sans passer par la question. Le mode auto, lui, ne répond jamais à cette question
   et n'envoie rien par-dessus.
7. **Proposer de virer tout l'inutile trouvé — UNE question.** Garder le JSON de l'étape 1 (ou 2) et
   celui de l'étape 2b dans des fichiers (`> "$TEMP/gc-inventaire.json"`, `> "$TEMP/gc-caches.json"`),
   puis, depuis le dépôt :
   `node --no-warnings scripts/gc-inutiles.mjs --inventaire "$TEMP/gc-inventaire.json" --caches "$TEMP/gc-caches.json" > "$TEMP/gc-inutiles.json"`
   (lecture seule ; ce fichier EST la liste montrée, `--retirer tout` le relit). Il rend `propositions`
   (id, quoi, chemin, taille, preuve), `refusees` (avec motif), `total` et `parType`. Y entrent, chacun
   avec sa preuve que rien ne se perd : les copies git laissées par les fils dans `.autowin-tmp/`,
   `%TEMP%`, les instances de capture (7 j calmes, propres, rien qu'elles ne portent, aucun fichier
   ignoré par git hors dossiers de construction ; jamais `copies-de-taches`, gérée par l'app), les
   outils dormants sans réglages ni identifiants de l'utilisateur, les conteneurs Docker arrêtés depuis
   30 j qui n'ont rien écrit hors de leurs volumes, avec leur image seulement si elle vient d'un
   registre (sinon elle est gardée, annoncée « gardée » et hors du total ; jamais un volume), les dépôts
   dormants propres, tout poussés et sans fichier ignoré hors construction (`.env`, base locale).
   `propositions` vide → rien à demander, le dire en une ligne.
   Sinon, poser par `ask` la question « Virer tout l'inutile trouvé (<total>) ? », la liste chiffrée
   au-dessus (quoi · taille · preuve, du plus gros au plus petit, refusées à part avec leur motif),
   avec exactement ces options : « Oui, vire tout l’inutile », « Je choisis », « Non, garde ». Le
   mode auto la reconnaît à « vire tout » et n'y répond jamais. Une passe ne pose qu'UNE question
   (`ask` clôt le tour) : si l'étape 6 a la sienne, elle passe d'abord et celle-ci revient à la passe
   suivante.
   - **« Oui, vire tout l’inutile »** : relancer avec `--retirer tout --question "$TEMP/gc-inutiles.json"`
     (sans elle, « tout » est refusé). Seule la liste montrée part : ce qui est apparu depuis reste
     (`retrait.notes`). Chaque élément est revérifié juste avant (copie modifiée, conteneur relancé ou
     qui a écrit depuis : il reste, `retrait.echecs` le dit), journalisé dans
     `autowin-os/gc-inutiles.jsonl` avant le geste, puis mis dans la corbeille de son disque (copies,
     outils, dépôts : restaurables jusqu'à la purge par `scripts/gc-restaurer.mjs`). Les conteneurs
     Docker sont supprimés, et leur image seulement si la question l'a annoncée (venue d'un registre,
     empreinte relue juste avant). Le bilan ne dit pas « libéré » : `retrait.enCorbeille` rend sa place
     à la purge, `retrait.supprimeDansDocker` quand Docker réduit son disque virtuel.
   - **« Je choisis »** : reposer la question à choix multiple, une option par proposition
     (« quoi · taille »), plus « Oui, vire tout l’inutile » ; puis `--retirer <id>,<id>` des cochées.
   - **« Non, garde »** : rien ne bouge. La passe suivante ne repose la question que si la liste a
     changé.
   `--retirer` ne se lance jamais sans cette réponse de l'utilisateur, dans ce fil. Comme à l'étape 6,
   la passe qui pose cette question finit par `AUTOWIN_FIN_V1` et ne met le retrait NI dans sa rubrique
   Recommandé NI dans une ligne de suite : un clic retirerait sans la question. Le mode auto bloque de
   lui-même une suite qui porte `[gc:retrait]` ou lance `gc-inutiles.mjs --retirer`.

## Le marqueur de retrait
`[gc:retrait]` (constante `MARQUEUR_RETRAIT_GC`, `src/shared/marqueur-retrait-gc.ts`) marque ce qui
supprime, vide, désinstalle ou met à la corbeille. Le mode auto n'envoie JAMAIS seule une suite qui le
porte : elle attend le clic de l'utilisateur. Il ne devine pas tes mots, il lit ce marqueur.
- Toute ligne de suite (`AUTOWIN_PROMPT_V1`) et toute rubrique « 👉 Recommandé » de ce `/gc` qui retire
  quoi que ce soit (dormants, copies, conteneurs, scripts inutilisés, corbeilles…) COMMENCE par
  `[gc:retrait]`, recopié à l'identique :
  `AUTOWIN_PROMPT_V1: [80] [gc:retrait] Retire les 3 conteneurs qui dorment (12 Go)`.
- De même pour toute option d'une question `ask` qui retire : le marqueur ouvre son libellé ET son
  texte d'envoi (`envoi`) quand elle en a un (« [gc:retrait] Désinstalle Rust (2 Go) ») ; le mode auto ne
  la choisit ni ne la coche jamais seul. Une question qui propose un retrait peut aussi porter le
  marqueur : le mode auto n'y répond alors jamais seul, même par « Non ». Les réponses des questions des
  étapes 6 et 7 restent écrites exactement comme elles y sont données, sans marqueur.
- Les commandes de retrait rendues par les scripts le portent déjà (`dormants[].commande` de
  `scripts/gc-caches-outils.mjs`) : les recopier telles quelles, marqueur compris, au bilan comme dans
  une suite.
- Une suite qui ne retire rien (relire, peser, corriger un script) ne le porte pas.
- Il ne remplace pas les questions des étapes 6 et 7 : la passe qui en pose une ne met toujours le geste
  NI dans sa rubrique Recommandé NI dans une ligne de suite.

## Format du bilan
```
# GC — AAAA-MM-JJ
Place libre : C: X Go · D: Y Go — mis en corbeille aujourd'hui : Z Go (rendus à la purge)
## Collecté        (zone · nombre · taille · type dominant · motif)
## Caches          (cache · avant → après · libéré — journal gc-caches.jsonl)
## Grossit         (chemin · avant → après, depuis la passe d'avant)
## Purgé           (corbeille · âge · taille — journal gc-purges.jsonl)
## À purger        (corbeille · âge · taille — attend ton accord ; corbeille de Windows > 30 j ; copies git ; scripts inutilisés · nombre · liste)
## Dort            (outil, conteneur ou dépôt · taille · sans écriture depuis · commande marquée [gc:retrait])
## Inutile à virer (quoi · taille · preuve — total, et la question de l'étape 7 ; refusés et leur motif)
## À vérifier      (lourds sans règle, restes gardés et leur motif, sondes en échec)
```

## Garde-fous
- Aucune suppression définitive sans accord explicite, sauf deux passes décidées par l'utilisateur : celle des causes (`scripts/gc-causes-en-cours.mjs --supprimer`, 2026-11-10) et celle des caches d'outils (`scripts/gc-caches-outils.mjs --nettoyer`, 2026-12-10 : leur contenu se re-télécharge). La corbeille de Windows, elle, est faite de fichiers de l'utilisateur : `--vider` seulement sur accord. `scripts/gc-disque.mjs` ne fait que déplacer ; `scripts/gc-purger-corbeilles.mjs` seul purge les corbeilles, sur accord ; `scripts/gc-inutiles.mjs --retirer` seulement sur la réponse à la question de l'étape 7 ; aucune édition de `conversations.json`.
- Jamais de collecte sur un fichier modifié dans les dernières 24 h (conversation peut-être en cours).
- Pas d'`orchestrate`, pas de commit, pas de kill de processus.
- Une sonde qui échoue (fichier illisible, `get_state` muet, git illisible) → la zone ou la catégorie
  correspondante n'est PAS collectée ce jour-là, et c'est dit dans le bilan.
