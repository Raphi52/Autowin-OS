/**
 * REGISTRE DES POINTS D'APPEL BRAIN — la liste que l'Observatory prétend exhaustive.
 *
 * Le mot « exhaustif » n'a de valeur que s'il est FALSIFIABLE : ce fichier déclare, un par un, les
 * endroits du produit qui parlent au Brain (lecture, écriture) ou qui INJECTENT du savoir Brain dans
 * un prompt. `brain-injection-points.test.ts` relit les sources et casse dès qu'un appel Brain
 * existe sans être déclaré ici — ou qu'un point déclaré n'émet plus sa trace. Un quatrième trou ne
 * peut donc plus s'ouvrir en silence : il devient un test rouge, pas une absence invisible.
 */

/** Nature de l'appel, telle que l'Observatory l'affiche. */
export type BrainPointKind =
  /** Contexte préchargé par un run (RAG de tâche). */
  | 'automatic'
  /** Commande explicite du modèle (`brain_query`). */
  | 'query'
  /** Empreinte durable du dépôt chargée à chaque run (skill `think`). */
  | 'empreinte'
  /** Contexte poussé au tour de chat avant l'appel provider. */
  | 'push'
  /** Recherche déclenchée à la main dans l'interface. */
  | 'search'
  /** Lecture choisie par le modèle : note entière (`brain_read`) ou liens (`brain_graph`). */
  | 'read'
  /** Dépôt de savoir vers le Brain (`POST /ingest`). */
  | 'write'
  /** Couche de transport partagée : tracée par ses appelants, jamais deux fois. */
  | 'transport'

/** Emplacement exact d'un appel, vérifié à la lettre par l'invariant. */
export interface BrainCallSite {
  file: string
  /** Fragment EXACT de la ligne d'appel ; sa disparition casse le test. */
  anchor: string
}

export interface BrainInjectionPoint {
  id: string
  label: string
  kind: BrainPointKind
  /** Le contenu récupéré part-il dans un prompt envoyé à un modèle ? */
  injecte: boolean
  /**
   * `spool` = ce point écrit une trace lisible par l'Observatory ;
   * `porte-par-appelant` = couche partagée, tracée par les points qui l'appellent ;
   * `non-trace` = TROU DÉCLARÉ : l'appel existe et n'écrit AUCUNE trace. Il est nommé ici plutôt
   *   que passé sous silence — `manque` dit ce qu'il faudrait pour le combler. Un point `non-trace`
   *   sans `manque` est refusé par l'invariant : un trou se documente ou n'existe pas.
   */
  emission: 'spool' | 'porte-par-appelant' | 'non-trace'
  /** Obligatoire quand `emission = 'non-trace'` : ce qui manque pour que ce point soit tracé. */
  manque?: string
  sites: BrainCallSite[]
  /** Où la trace est réellement émise (vérifié par l'invariant quand `emission = 'spool'`). */
  trace?: BrainCallSite
  pourquoi: string
}

export const BRAIN_INJECTION_POINTS: readonly BrainInjectionPoint[] = [
  {
    id: 'orchestration-task-rag',
    label: 'Run · RAG de tâche',
    kind: 'automatic',
    injecte: true,
    emission: 'spool',
    sites: [
      {
        file: 'src/main/orchestration/orchestrator-parcours-sequentiel.ts',
        anchor: ': await (this.deps.retrieveBrain ?? retrieveBrainContext)(task, {'
      },
      // Brain PERSO : interrogé en même temps, une seule trace pour les deux.
      {
        file: 'src/main/orchestration/orchestrator-parcours-sequentiel.ts',
        anchor: '? (this.deps.retrieveBrain ?? retrieveBrainContext)(task, {'
      }
    ],
    trace: {
      file: 'src/main/orchestration/orchestrator-parcours-sequentiel.ts',
      anchor: 'onBrainRetrieved?.({'
    },
    pourquoi:
      "Liste des notes candidates (titre, chemin, taille) injectée en tête de contexte de chaque phase du run ; chaque phase ouvre en entier celles qu'elle juge nécessaires. Avec un Brain perso réglé, ses notes s'ajoutent, préfixées perso:."
  },
  // `orchestration-empreinte-depot` RETIRÉ le 2026-09-27 : sa question figée ramenait les mêmes
  // notes hors sujet à chaque run. Ses traces historiques (kind `empreinte`) restent lisibles, mais
  // ne se rattachent plus à aucun point vivant — elles comptent parmi les traces non rattachées.
  {
    id: 'command-brain-query',
    label: 'Commande · brain_query',
    kind: 'query',
    injecte: true,
    emission: 'spool',
    sites: [
      {
        file: 'src/main/commands/commands.ts',
        anchor: "this.retrieveBrain(decision.query, { corpus, mode: 'candidates' })"
      },
      // Brain PERSO : interrogé en même temps, une seule trace pour les deux.
      {
        file: 'src/main/commands/commands.ts',
        anchor: "this.retrieveBrain(decision.query, { env: envPerso, mode: 'candidates' })"
      }
    ],
    trace: { file: 'src/main/commands/commands.ts', anchor: "kind: 'query'" },
    pourquoi:
      'Récupération à la demande du modèle, rendue dans le résultat de commande — Brain d’équipe et, s’il est réglé, Brain perso (chemins préfixés perso:).'
  },
  {
    id: 'command-brain-read',
    label: 'Commande · brain_read / brain_graph',
    kind: 'read',
    injecte: true,
    emission: 'spool',
    sites: [
      // Brain PERSO : chemin `perso:`, ouvert sur son propre serveur.
      {
        file: 'src/main/commands/outils-metier.ts',
        anchor: '? await runBrainGraph(argsPerso, depsPerso)'
      },
      {
        file: 'src/main/commands/outils-metier.ts',
        anchor: ': await runBrainRead(argsPerso, depsPerso)'
      },
      {
        file: 'src/main/commands/outils-metier.ts',
        anchor:
          "name === 'brain_graph' ? await runBrainGraph(a, deps) : await runBrainRead(a, deps)"
      }
    ],
    trace: { file: 'src/main/commands/outils-metier.ts', anchor: 'tracerLectureBrain(' },
    pourquoi:
      "Note ENTIÈRE ouverte par le modèle (souvent depuis les notes proches), ou liens suivis dans le graphe. Absent du registre jusqu'au 2026-10-30 (conv-1303) : 148 notes, 347 000 caractères injectés du 22 au 30/10 sans trace — le plus gros flux Brain du chat."
  },
  {
    id: 'chat-context-push',
    label: 'Chat · contexte poussé avant l’appel provider',
    kind: 'push',
    injecte: true,
    emission: 'spool',
    sites: [
      {
        file: 'src/main/brain/brain-context.ts',
        anchor: '? retrieveBrain(boundedQuery, meta?.conversationId)'
      },
      { file: 'src/main/brain/brain-context.ts', anchor: '${origin}/query`' }
    ],
    trace: { file: 'src/main/brain/brain-context.ts', anchor: "kind: 'pousse'" },
    pourquoi:
      "Voie poussée du chat (`sources: ['brain']`) : injecte un bloc Brain dans le prompt sans passer par le run."
  },
  {
    id: 'chat-titres-du-tour',
    label: 'Chat · chemins des notes proches, à chaque tour',
    kind: 'push',
    injecte: true,
    emission: 'spool',
    sites: [
      { file: 'src/main/brain/brain-titres-du-tour.ts', anchor: ': await retrieve(requete, {' },
      // Brain PERSO : interrogé en même temps que celui de l'équipe.
      {
        file: 'src/main/brain/brain-titres-du-tour.ts',
        anchor:
          "retrieve(requete, { env: envPerso, mode: 'candidates', timeoutMs: TITRES_DELAI_MS })"
      }
    ],
    trace: {
      file: 'src/main/brain/brain-titres-du-tour.ts',
      anchor: 'point: POINT_TITRES_DU_TOUR'
    },
    pourquoi:
      "Chaque tour de chat reçoit le chemin des 3 notes les plus proches au plus (jamais leur contenu), rien quand aucune n'est proche ; le modèle ouvre les utiles avec `brain_read`. Avec un Brain perso réglé, jusqu'à 3 notes perso en plus, préfixées perso:."
  },
  {
    id: 'chat-notes-proches-extraits',
    label: 'Chat · extraits triés des notes proches, au premier outil',
    kind: 'push',
    injecte: true,
    emission: 'spool',
    sites: [
      { file: 'src/main/brain/notes-proches-extraits.ts', anchor: 'if (bloc) deps.deposer(' },
      // Lecture des notes servies, avant le tri : Brain perso puis Brain d'équipe.
      {
        file: 'src/main/brain/notes-proches-extraits.ts',
        anchor: 'const lu = await runBrainRead('
      },
      {
        file: 'src/main/brain/notes-proches-extraits.ts',
        anchor: 'const lu = await runBrainRead({ path }'
      }
    ],
    trace: {
      file: 'src/main/brain/notes-proches-extraits.ts',
      anchor: 'point: POINT_EXTRAITS_NOTES_PROCHES'
    },
    pourquoi:
      "En parallèle du tour, le petit modèle trie les notes proches sur le message ; les extraits utiles sont remis au premier outil de l'agent, comme une donnée de l'app. Le tour ne l'attend pas (11 à 12 s mesurés)."
  },
  {
    id: 'ui-brain-search',
    label: 'Interface · recherche Brain manuelle',
    kind: 'search',
    injecte: false,
    emission: 'spool',
    sites: [
      // Ancre volontairement AMPUTEE du prefixe `ipcMain.` : ecrire le motif complet ferait passer
      // ce registre pour un declarant de canal IPC aux yeux de la garde de securite, qui relit les
      // sources. Une liste d'inventaire ne doit pas se faire prendre pour la surface qu'elle decrit.
      { file: 'src/main/ipc/brain.ts', anchor: "handle('os:searchBrain'" },
      { file: 'src/preload/index.ts', anchor: "ipcRenderer.invoke('os:searchBrain'" },
      // Brain PERSO ouvert dans la vue Knowledge : cherché sur son propre serveur.
      {
        file: 'src/main/ipc/brain.ts',
        anchor: 'await retrieveBrainContext(query, { env: envPerso })'
      }
    ],
    trace: { file: 'src/main/ipc/brain.ts', anchor: "kind: 'recherche'" },
    pourquoi:
      'Appel réel au Brain déclenché par l’humain (GraphView, banc de retrieval) : consomme le même retriever que les runs. Le Brain perso, ouvert dans la vue, se cherche sur son propre serveur.'
  },
  {
    id: 'command-brain-remember',
    label: 'Commande · brain_remember (dépôt)',
    kind: 'write',
    injecte: false,
    emission: 'spool',
    sites: [{ file: 'src/main/commands/memoire.ts', anchor: 'outcome = await rememberFact(a, {' }],
    trace: { file: 'src/main/commands/memoire.ts', anchor: "kind: 'depot'" },
    pourquoi: 'Écriture vers le Brain demandée par le modèle : un appel Brain, dans l’autre sens.'
  },
  {
    id: 'learning-proposal-release',
    label: 'Apprentissage · leçon promue au Brain',
    kind: 'write',
    injecte: false,
    emission: 'spool',
    sites: [
      {
        file: 'src/main/commands/apprentissage.ts',
        anchor: 'const deposited = await rememberFact('
      }
    ],
    trace: {
      file: 'src/main/commands/apprentissage.ts',
      anchor: 'query: `promotion: ${trustedProposal.title}`'
    },
    pourquoi: 'Dépôt automatique d’une leçon validée par les preuves du run.'
  },
  {
    id: 'brain-http-transport',
    label: 'Transport · /challenge + /query-secure',
    kind: 'transport',
    injecte: false,
    emission: 'porte-par-appelant',
    sites: [
      { file: 'src/main/brain/brain-retrieval.ts', anchor: '${origin}/challenge`' },
      { file: 'src/main/brain/brain-retrieval.ts', anchor: '${origin}/query-secure`' }
    ],
    pourquoi:
      'Couche partagée par tous les points de lecture : la tracer ici doublerait chaque récupération.'
  },
  {
    id: 'brain-read-transport',
    label: 'Transport · /read + /graph',
    kind: 'transport',
    injecte: false,
    emission: 'porte-par-appelant',
    sites: [{ file: 'src/main/commands/brain-graph-command.ts', anchor: '(`${origin}${route}`' }],
    pourquoi:
      'Couche partagée par brain_read et brain_graph : tracée par la commande qui l’appelle.'
  },
  {
    id: 'brain-ingest-transport',
    label: 'Transport · /ingest',
    kind: 'transport',
    injecte: false,
    emission: 'porte-par-appelant',
    sites: [{ file: 'src/main/brain/brain-remember.ts', anchor: '${origin}/ingest`' }],
    pourquoi: 'Couche partagée par les deux points d’écriture ci-dessus.'
  }
]

/** Identifiants déclarés, pour typer les traces sans dupliquer la liste. */
export type BrainPointId = (typeof BRAIN_INJECTION_POINTS)[number]['id']
