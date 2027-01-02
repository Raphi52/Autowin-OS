import { defineConfig } from 'vitest/config'
import { PROGRAMMES_DU_RELAIS, racineDonneesDuLancement } from './tests/racine-donnees'
import SuitesLonguesDAbord from './tests/suites-longues-d-abord'

/**
 * Racine de données ISOLÉE pour les tests. Une seule ligne, mais elle ferme une pollution mesurée.
 *
 * MESURÉ le 2026-08-13 : `%APPDATA%utowin-os
uns\conv-1` contenait 6 396 dossiers de run et
 * 14 146 fichiers, accumulés depuis le 18 juillet. La cause n'était pas l'application : c'est la SUITE
 * DE TESTS qui écrivait dans les données réelles de l'utilisateur. Preuve par avant/après autour d'un
 * seul fichier — `src/main/commands/commands.test.ts` crée +12 dossiers à chaque exécution (6 384 → 6 396), et
 * une première hypothèse (une boucle auto-kaizen en production) a été RÉFUTÉE par la même mesure sur un
 * autre fichier, qui n'en créait aucun.
 *
 * Trois dégâts, dont le dernier est le pire : des runs fantômes que l'application croit réels ; 14 000
 * fichiers à énumérer pour 5,8 Mo ; et surtout un test qui ÉCRIT dans l'environnement qu'il mesure —
 * de quoi faire passer au vert du code qui lit ce dossier, et fausser toute mesure de démarrage qui
 * l'énumère.
 *
 * `app-data.ts` résout sa racine via `process.env.APPDATA`, donc la fixer ici couvre TOUS les stores de
 * TOUS les tests d'un coup : conversations, tâches planifiées, coûts, runs, traces. Chemin fixe pendant tout le
 * lancement, pour qu'un test qui écrit puis relit fonctionne, et propre à lui (`tests/racine-donnees.ts`).
 *
 * Si un test échoue à cause de ça, c'est un FINDING et non une régression : il dépendait des données
 * réelles du poste, donc il n'était pas reproductible ailleurs.
 */
const RACINE_DONNEES_TESTS = racineDonneesDuLancement()

/**
 * Sur ce poste, un fichier remplacé par renommage peut attendre 10 à 21 s (Windows, mesuré le 2026-12-31 dans les
 * traces de git) : une seule commande suffisait à dépasser le délai d'un cas. Les git des tests n'en font donc pas
 * d'inutiles : ni entretien automatique après un commit, ni index réécrit par un simple `status`.
 * `core.fsync` n'y change rien : 113 ms par `add` + `commit` avec ou sans, et les mêmes blocages.
 *
 * Par l'environnement, donc seulement ici : l'app garde les réglages de git. Ceux déjà passés par le lanceur (un
 * agent interdit ainsi les fenêtres de connexion) sont gardés, le nôtre s'ajoute à la suite.
 */
const REGLAGES_GIT_RECUS = Number(process.env.GIT_CONFIG_COUNT) || 0
const ENV_GIT_DES_TESTS = {
  GIT_OPTIONAL_LOCKS: '0',
  GIT_CONFIG_COUNT: String(REGLAGES_GIT_RECUS + 1),
  [`GIT_CONFIG_KEY_${REGLAGES_GIT_RECUS}`]: 'maintenance.auto',
  [`GIT_CONFIG_VALUE_${REGLAGES_GIT_RECUS}`]: 'false'
}

/**
 * Réglages de stabilité de la suite, sans modifier sa résolution ni son isolation.
 *
 * Pourquoi : la suite compte ~240 fichiers joués en parallèle (~150 s de temps de test cumulé). Sous
 * cette charge, un worker peut voir son event loop affamé bien au-delà du défaut vitest de 5 s — pour
 * du travail qui prend 50 ms à vide. Symptôme observé : un test rouge DIFFÉRENT à chaque passe, vert
 * en isolation. Ce n'était pas un code fragile, c'était une horloge trop serrée.
 *
 * 20 s laisse passer la contention sans jamais masquer un vrai blocage (un test réellement pendu
 * échoue toujours, 15 s plus tard). Les rares fichiers à I/O lourde (vrais dépôts git, copie d'un
 * exécutable de ~100 Mo) relèvent encore ce budget chez eux via `vi.setConfig`.
 *
 * Le pool `forks` de Vitest 3.2.7 laisse ici un appel RPC `onTaskUpdate` sans réponse jusqu'à son
 * timeout interne de 60 s, même lorsque toutes les assertions passent. Le pool `threads` conserve
 * l'isolation par fichier mais remplace le canal `child_process` fautif par un `MessagePort`.
 * Trois workers laissent des cœurs libres (2 à 14 % plus lents que quatre, mesuré sur `src/shared`) et bornent
 * la contention des tests qui créent de vrais dépôts et worktrees Git,
 * y compris quand plusieurs worktrees Autowin valident leurs chantiers en même temps. Cette borne vaut par
 * lancement ; celle du poste entier, pour les gros lancements, est la file de `scripts/places-de-tests.mjs`.
 */
/** Perimetre exclu de la suite — voir la note portee par `exclude` ci-dessous. */
const EXCLUSIONS = [
  '**/node_modules/**',
  '**/dist/**',
  '**/out/**',
  'Audit/**',
  'artifacts/**',
  '**/worktrees/**',
  // LA RACINE DE DONNEES DE L'APP, en entier. L'exclusion des worktrees juste au-dessus ne
  // suffit pas : mesure le 2026-08-24, une orchestration a cree `.autowin-data/tmp-fusion-main/`
  // -- une copie COMPLETE du depot, hors de tout dossier de worktrees. La suite est passee de 737
  // a 1421 fichiers, et 4 des 5 echecs venaient de cette copie. Exactement la panne que le
  // commentaire ci-dessus decrit, par un chemin que son exclusion ne couvrait pas.
  //
  // Aucun test de SOURCE ne vit sous `.autowin-data` : c'est de la donnee d'execution.
  //
  // COMMENTAIRES DE LIGNE A DESSEIN : la premiere version de cette note etait un bloc `/* */`
  // citant un motif glob. Or ce motif contient la sous-chaine qui FERME un bloc, donc le
  // commentaire se terminait au milieu et cassait la syntaxe du fichier. `npm run typecheck` est
  // passe a zero malgre tout -- il ne couvre pas ce fichier. Seule l'execution de la suite l'a dit.
  '.autowin-data/**',
  '**/.autowin-data/**',
  '**/.claude/**',
  // BANCS `/arena` : `.arena/**` contient les COPIES de travail des bras d'un banc (un critere
  // recopie, un composant duplique). Ce sont des scratchs, pas des tests du produit — et leurs
  // imports relatifs (`./HomeView`) ne resolvent pas depuis `.arena/`, ce qui rendait la suite
  // rouge sur un fichier qui ne mesure rien du depot. Mesure du 2026-09-04 : `.arena/banc-
  // remontees/critere.test.tsx` = 1 suite en echec de collecte.
  '.arena/**',
  '**/.arena/**',
  // BANC `bench/` : `bench/runs/**` porte les copies de travail des bras du banc du 2026-09-07
  // (git worktree, un dossier par bras). Meme panne que `.arena/**` juste au-dessus, par un
  // autre chemin : mesure du 2026-09-07, `npx vitest run src/shared/boot-splash.test.ts` depuis
  // la racine a collecte 8 fichiers au lieu de 1 -- les 7 copies -- et a rendu ROUGE une suite
  // verte, l'echec venant du bras qui avait modifie index.html dans SA copie. Une mesure de
  // depart faussee de cette facon aurait fait accuser les mauvais bras.
  'bench/runs/**',
  '**/bench/runs/**',
  // COPIE COMPLETE DU DEPOT a la racine : `.verif-index/` (42 Mo, 1322 fichiers de test).
  // Meme panne que `.autowin-data/tmp-fusion-main/` decrite plus haut, par un chemin de plus, et
  // aucun code du depot ne la cree — c'est un residu depose a la main. MESURE du 2026-09-12 :
  // `npx vitest list` collectait 11 286 tests venus de cette copie, et cibler UN fichier
  // (`ChatView.derniere-conversation.test.tsx`) en rejouait la version PERIMEE en plus de la
  // vraie. Consequence vecue : quatre tests rouges attribues au code alors que les vrais fichiers
  // etaient verts — on corrigeait un defaut qui n'existait plus que dans la copie.
  '.verif-index/**',
  '**/.verif-index/**',
  // BROUILLONS DE SESSION `.autowin-tmp/` (ignore par git depuis le 2026-10-10) : les agents y
  // posent des copies du depot. MESURE du 2026-10-11 (conv-259) : `scripts/run-vitest-worktree.ps1`
  // cite 3 fichiers et en a joue 6 — les 3 copies de `.autowin-tmp/kaizen-243/idx/src/...`, posees
  // par une autre conversation pendant la passe. Meme panne que `.verif-index/` juste au-dessus.
  '.autowin-tmp/**',
  '**/.autowin-tmp/**',
  /**
   * Tests `*.live.test.*` : ils consomment un VRAI provider (coût réel, réseau, authentification).
   * Ils répondent à une question qu'aucun mock ne tranche — « le modèle produit-il vraiment ce que
   * le renderer sait rendre ? » — mais les laisser dans la suite par défaut ferait payer un appel
   * modèle à chaque `npm test`, et rendrait la suite rouge hors ligne. Lancement EXPLICITE :
   * `npx vitest run --config vitest.live.config.ts` — `--exclude` en CLI ne surcharge PAS cette
   * liste (vérifié : « No test files found »), d'où une config dédiée plutôt qu'un drapeau.
   */
  '**/*.live.test.*'
]

/**
 * Les fichiers qui creent de VRAIS depots git (worktrees, publications, editions verifiees).
 * Groupes a part pour etre joues sans concurrence : voir `projects` plus bas.
 */
/*
 * MESURE du 2026-09-07 (conv-334) : la liste ne couvrait que `worktree-manager*` et
 * `edit-file-portee`, alors que d'autres fichiers creent eux aussi de VRAIS depots git et
 * restaient dans le groupe `unite`, joue a quatre workers. Symptomes releves sur des passages
 * successifs, avec un jeu de fichiers DIFFERENT a chaque fois et TOUS verts en isolation :
 * « fatal: Unable to read current working directory », « spawn git ENOENT », `git worktree add`
 * en echec. On retire la contention a sa source, comme pour les fichiers deja listes.
 *
 * TOUTE ADDITION SE VERIFIE SUR LE NOMBRE DE FICHIERS COLLECTES (1250 au 2026-09-07), jamais sur
 * la seule couleur du run : un motif trop large exclut d'`unite` sans etre repris par le groupe
 * git, et fait DISPARAITRE des fichiers en silence (mesure : 1184 au lieu de 1218).
 */
/*
 * Ces fichiers portent un nom `worktree-*` mais ne lancent aucun git (compte par `GIT_TRACE2_PERF` le
 * 2026-12-28) : ils se jouent avec les tests unitaires.
 * Chaque nom vaut aussi pour ses variantes (`run-state` sort `run-state.sans-gel`). Tout autre
 * `worktree-*`, meme nouveau, entre dans le groupe.
 */
const WORKTREE_SANS_GIT = [
  'balayage-periodique',
  'manager-outils.message-commit',
  'manager.appartenance-un-seul-sondage',
  'manager.fabrique-worker',
  'manager.restauration-async',
  'manager.sondage-hors-fil-principal',
  'operation-donnees',
  'repository',
  'run-state',
  'windows-hide',
  'worker-isolation'
]
const GIT_LOURDS = [
  `src/main/store/worktree-!(${WORKTREE_SANS_GIT.join('|')}).test.ts`,
  'src/main/store/bandeau-sur-le-contenu.test.ts',
  'src/main/store/bureau-publie-ne-revient-pas.test.ts',
  'src/main/store/travail-detache-*.test.ts',
  'src/main/store/balayage-*.test.ts',
  // De vrais dépôts et leurs copies, comme les suites `worktree-*`. Celle de l'avertissement a rougi parmi les
  // tests unitaires sans laisser son message : la cause n'est pas prouvée, la règle du dépôt, elle, les range ici.
  'src/main/store/run-worktree-coordinator.@(avertissement-demarrage|base-de-la-copie|point-de-reprise-disque|point-de-reprise|preparation|travail-commite|travail-des-autres).test.ts',
  'src/main/commands/edit-file-portee.test.ts',
  'src/main/commands/commands.edit-file-git.test.ts',
  'src/main/runs/run-autoclose.test.ts',
  'src/main/git/githooks-pre-push.test.ts',
  // 45 vrais dépôts et leurs commits à travers les crochets : des cas dépassaient 20 s parmi les tests unitaires.
  'src/main/git/githooks-pre-commit.test.ts',
  'src/main/orchestration/e2e-chaine*.test.ts',
  // Un vrai dépôt, sa copie et une fusion par cas.
  'src/main/orchestration/orchestrator.rouge-a-la-fusion.test.ts',
  // Vrai dépôt, vraie copie propre (`git worktree add`), vrai `tsc` (conv-954).
  'src/main/verify/typage-avant-publication-reel.test.ts',
  // Un vrai dépôt et ses commits par cas : deux ont dépassé 20 s parmi les tests unitaires.
  'src/main/verify/passages-de-controle.test.ts',
  // Joues a trois, leur pire cas prenait plus des trois quarts de son delai (55 s sur 60, 78 s sur 90) ;
  // seul, le premier tombe a 20 s (2026-12-28). Les treize autres suites longues mesurees gardaient de la marge.
  'src/main/git/photo-du-code.test.ts',
  // Un vrai dépôt et sa copie par cas, face à la vraie garde lancée comme le CLI la lance.
  'src/main/copies/brouillons-a-poser.test.ts',
  'src/main/git/avance-des-lots.test.ts',
  // Un vrai historique local par projet créé.
  'src/main/projets/naissance-du-projet.test.ts',
  // Un vrai dépôt par cas, et la photo d'une copie : à côté de nombreux processus, git y dépasse son délai.
  'src/main/ipc/chat-dossier-du-tour.copie-ouverte-a-part.test.ts',
  'src/main/chat/fin-de-tour.travail-separe.test.ts',
  // 1 436 commandes git pour ses six cas (2026-12-31), près de 240 chacun : un seul passage a pris de 194 à 537 s.
  'src/main/chat/fin-de-tour.demande-finie.test.ts',
  // Git y nomme les changements de trois cas, avec 20 s chacun ; ses autres cas sont en mémoire.
  'src/main/verify/verify-bureau-isole.test.ts',
  // De vrais dépôts et leurs envois dans chacun de ses 53 cas : un git passait de 0,1 s à 12 s parmi les tests
  // unitaires, et un cas a dépassé ses 60 s.
  'src/main/chat/chat-turn-publication.test.ts',
  // Copie propre de 4 000 fichiers ET une mesure de boucle en ms : seule, pour ne pas mesurer la
  // charge des autres workers (/gel conv-1118).
  'src/main/git/comparaison-a-la-base.sans-gel.test.ts',
  // Pas de git lourd ici, mais des processus figés exprès pendant deux minutes. Windows leur donne les tuyaux qu'un
  // autre worker ouvre au même instant : son `execFileSync('git')` attend alors leur mort. Mesuré le 2026-12-31 :
  // un cas de 1,6 s en a pris 47, la durée exacte de ce fichier joué à côté.
  'src/main/attentes/sonde-processus.test.ts'
]

export default defineConfig({
  test: {
    /**
     * Perimetre STRICT du depot. Sans exclusion, vitest ramassait les COPIES de code que les agents
     * deposent sous `Audit/` ou `artifacts/` (instances headless, worktrees d'agents) : mesure du
     * 2026-08-11 — une commande ciblant un seul fichier a rejoué deux copies historiques et pris
     * 514 s au lieu d'environ 250 s. Mesure initiale du 2026-07-29 —
     * 323 fichiers de test collectes au lieu de ~160, dont 164 qui ne se chargeaient meme pas
     * (dependances absentes dans ces copies). Consequence : la suite paraissait massivement rouge des
     * qu'un agent tournait, et le vrai signal devenait illisible.
     */
    exclude: EXCLUSIONS,
    /**
     * HERMETICITE vis-a-vis de l'app EN COURS D'EXECUTION — meme classe de panne que l'exclusion
     * d'`Audit/` ci-dessus : la suite doit mesurer le DEPOT, jamais l'environnement qui la lance.
     *
     * `AUTOWIN_RUN_JOURNAL_ROOT` est une variable de RUNTIME : l'app la pose pour activer la survie
     * niveau 2 (CLI spawne DETACHE, sortie vers un journal sur disque). Lancer `npm run test:unit`
     * depuis un terminal issu de l'app la fait FUIR dans les workers vitest. Consequence mesuree le
     * 2026-08-07 : `claude.ts` basculait sur le chemin journal (`relay`, `stdio: 'ignore'`), donc le
     * stdout simule par les tests n'etait JAMAIS lu — 6 tests de l'adaptateur Claude rouges
     * (artefacts absents, `text` vide, erreur 529 avalee, argv reduit aux 3 args du relais), verts en
     * shell propre. Un faux rouge qui accusait le code au lieu de l'environnement.
     *
     * Valeur VIDE (donc falsy) : le code retombe sur le pipe, exactement le comportement que les
     * tests decrivent. Rien n'est modifie cote production ni cote assertions.
     */
    env: {
      ...ENV_GIT_DES_TESTS,
      AUTOWIN_RUN_JOURNAL_ROOT: '',
      // Identite d'entreprise publiee par l'app (`identite-entreprise.ts`) : `{}` force l'identite
      // NEUTRE, pour que la suite rende le meme resultat avec ou sans dossier `entreprise/`.
      AUTOWIN_IDENTITE_ENTREPRISE: '{}',
      // Voir `RACINE_DONNEES_TESTS` : aucun test n'écrit plus dans le %APPDATA% réel.
      APPDATA: RACINE_DONNEES_TESTS,
      // Le programme qui lance les agents (survivable-spawn.ts) se compile une fois par racine de
      // journaux. Chaque test ouvre la sienne : sans dossier commun, chacun referait la compilation.
      AUTOWIN_RELAIS_PROGRAMMES: PROGRAMMES_DU_RELAIS,
      // Un groupe à part, sans plafond : Windows refuse d'entrer dans celui des agents de l'app à une suite
      // lancée hors de lui, et ce refus remplissait un diagnostic que les tests attendent vide.
      AUTOWIN_PLAFOND_PROCESSEUR: `100:tests-${process.pid}`
    },
    /**
     * RANGEMENT DES DOSSIERS TEMPORAIRES, en fin de suite.
     *
     * Même classe de pollution que `RACINE_DONNEES_TESTS` ci-dessus, par un autre chemin : mesuré le
     * 2026-09-02, le dossier temporaire de Windows portait 4 240 dossiers `autowin*` pour 1 274 Mo,
     * accumulés parce que ~240 fichiers de test appellent `mkdtempSync` et aucun `rmSync`. Un
     * teardown global le ferme pour TOUS les fichiers d'un coup, y compris ceux écrits demain.
     * Gardes et cas limites : `tests/temp-cleanup.test.ts`.
     */
    // La place du poste d'abord : le nettoyage date alors ses dossiers du vrai départ, et elle est rendue après lui.
    globalSetup: [
      './tests/place-de-tests.ts',
      './tests/global-nettoyage-temp.ts',
      './tests/racine-donnees.ts'
    ],
    /**
     * Voir `tests/reinit-couts-session.ts` : le magasin de cumuls de session CLI est persistant par
     * conception, et tous les fichiers d'un lancement ont la meme racine de donnees — il doit donc etre
     * vide avant chaque test, sinon le meme scenario rend un cout dans un fichier et 0 au suivant.
     */
    setupFiles: ['./tests/reinit-couts-session.ts'],
    /*
     * PAS de redirection de TMPDIR par fichier de test. Tentee le 2026-09-04 (`tests/temp-suivi.ts`,
     * supprime) : les workers de vitest partagent le MEME `process.env` (threads en SHARE_ENV), donc
     * des que deux fichiers tournent en parallele, le bac de l'un est restaure/supprime sous les
     * pieds de l'autre — mesure : 74 tests rouges sur 84 a 4 workers, 84 verts a 1 worker. Le
     * rangement reste donc au teardown global ci-dessus, qui ne borne que par horodatage de run.
     */
    pool: 'threads',
    maxWorkers: 3,
    sequence: { sequencer: SuitesLonguesDAbord },
    testTimeout: 20_000,
    hookTimeout: 20_000,
    /**
     * TESTS GIT LOURDS — joues SEULS, jamais en concurrence avec les autres.
     *
     * MESURE du 2026-08-29 : trois fichiers rouges dans la suite complete, VERTS en isolation
     * (51/51 puis 10/10). L'erreur n'etait pas une assertion mais `spawnSync git ETIMEDOUT` —
     * le budget de 30 s d'UN appel git (`GIT_COMMAND_TIMEOUT_MS`, worktree-manager.ts) depasse
     * parce que quatre workers creaient des depots reels en meme temps.
     *
     * Relever ce budget aurait masque la contention ET affaibli une garde de PRODUCTION qui
     * protege l'app d'un git pendu. On retire donc la contention a sa source : ces fichiers
     * forment un groupe joue un fichier a la fois, une fois le reste termine.
     */
    projects: [
      {
        extends: true,
        test: {
          name: 'git-lourd',
          /*
           * LE NETTOYEUR DE DOSSIERS TEMPORAIRES NE TOURNE PAS PAR GROUPE.
           *
           * `extends: true` recopie `globalSetup` dans CHAQUE groupe : son teardown s'executait
           * donc une fois par groupe. Celui d'`unite` (groupOrder 0) finit en PREMIER, alors que
           * `git-lourd` tourne encore — et il supprimait tous les dossiers temporaires nes depuis
           * le debut du run, Y COMPRIS les depots git en cours d'utilisation. Le nettoyeur n'a
           * AUCUNE garde sur l'usage (`tests/temp-cleanup.ts`) : il ne borne que par horodatage.
           *
           * MESURE du 2026-09-04 : `git commit -q -m init` echoue sur « fatal: Unable to read
           * current working directory », et `finalize` rend `merge-failed` la ou le test attend
           * `base-in-progress`. Des tests rouges PAR INTERMITTENCE, verts en isolation — on
           * accusait le code teste alors que la cause etait la configuration de la suite.
           *
           * LE NETTOYAGE RESTE ICI, ET SEULEMENT ICI. Piege mesure le 2026-09-04 : des que
           * `projects` existe, vitest IGNORE le `globalSetup` de la racine — celui-ci ne
           * s'executait donc QUE par heritage. Le neutraliser dans les DEUX groupes eteignait le
           * nettoyage en entier (plus une seule ligne « [nettoyage temporaire] »), ce qui aurait
           * remplace un bug d'ordonnancement par une fuite de disque. `git-lourd` est le groupe
           * joue en DERNIER (groupOrder 1) : y garder le teardown le fait tourner une fois, quand
           * plus rien d'autre ne travaille.
           * Garde : `tests/global-nettoyage-une-seule-fois.test.ts`.
           */
          include: GIT_LOURDS,
          /*
           * Joue APRES `unite` (groupOrder 1), UN FICHIER A LA FOIS.
           *
           * Un `poolOptions.threads.maxThreads: 1` pose ici ne sert a rien : vitest 3.2.7 n'ouvre qu'un
           * pool de threads pour tous les groupes et ne lit que les `poolOptions` de la RACINE. MESURE du
           * 2026-12-28 : trois fichiers du groupe tournaient ensemble. Deux autres voies sont fermees :
           * `singleThread` joue tout le groupe dans un seul appel et mourait sur `ERR_WORKER_OUT_OF_MEMORY`
           * en fin de suite, fichiers sautes en silence (mesure du 2026-09-07) ; `forks` laisse expirer
           * `onTaskUpdate` (voir plus haut). Ce pool donne donc les fichiers un par un aux threads
           * ordinaires, chacun dans un thread neuf.
           * Garde, sur une vraie execution : `tests/git-lourds-en-serie.test.ts`.
           */
          pool: './tests/pool-un-fichier-a-la-fois.ts',
          sequence: { groupOrder: 1 }
        }
      },
      {
        extends: true,
        test: {
          name: 'unite',
          // Meme raison que pour `git-lourd` ci-dessus : ce groupe finit en premier, son teardown
          // rangeait donc le bac des autres pendant qu'ils travaillaient.
          globalSetup: [],
          exclude: [...EXCLUSIONS, ...GIT_LOURDS],
          sequence: { groupOrder: 0 }
        }
      }
    ]
  }
})
