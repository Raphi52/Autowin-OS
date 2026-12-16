/**
 * GROW D'ABORD, LE TRAVAIL ENSUITE — le verrou, tenu par le code.
 *
 * La procédure `grow` était remise au début de chaque demande d'action, mais rien ne garantissait que
 * le modèle la joue AVANT de travailler : il pouvait écrire tout de suite et conclure « aucun manque
 * observé ». Le contrôle lancé avant chaque outil (`scriptHookGardes`) refuse donc la première
 * modification d'une demande d'action tant que le balayage n'est pas rendu par l'outil `grow_bilan`.
 *
 * L'état tient en un fichier par fil, à côté du registre des réservations que le contrôle lit déjà :
 * présent = bilan attendu (posé par `main/chat/grow-avant-travail.ts` au début du tour, retiré par
 * `grow_bilan`). Absent ou illisible = aucun verrou : une panne ne bloque jamais l'agent.
 *
 * CONTRAINTE : `gesteDeTravail` et `nomDuFichierGrow` sont AUTOPORTÉES (aucune référence externe) —
 * elles sont sérialisées telles quelles dans le script du contrôle.
 */

/** Dossier des bilans attendus, à côté du registre des réservations. */
export const NOM_DOSSIER_GROW = 'grow-attendu'

/**
 * Ce que le balayage passe en revue, TOUTES familles à chaque fois. C'est ce qui le rend large : une
 * question ouverte (« que manque-t-il ? ») se répond par le premier outil venu ; une case par famille
 * oblige à regarder chacune.
 *
 * La liste est EXHAUSTIVE au sens du dépôt : une famille par endroit où un ajout peut vivre. `ou` le
 * nomme — un chemin du dépôt ou `outil:<nom>` — et un test vérifie qu'il existe, pour qu'aucune
 * famille ne propose ce qu'Autowin ne saurait pas accueillir. `autre` ramasse le reste.
 *
 * Le groupe dit à quelle question la famille répond. Il sert aussi au bilan : les familles écartées
 * pour la même raison se disent ensemble, mais seulement à l'intérieur d'un groupe.
 */
export const FAMILLES_GROW = [
  {
    groupe: 'faire',
    id: 'outil',
    quoi: 'script qui fait un geste à la place de la main',
    ou: 'scripts'
  },
  { groupe: 'faire', id: 'skill', quoi: 'procédure que le kit n’a pas', ou: 'skills' },
  {
    groupe: 'faire',
    id: 'workflow',
    quoi: 'enchaînement d’étapes pour ce type de demande',
    ou: 'outil:workflows'
  },
  {
    groupe: 'faire',
    id: 'equipe',
    quoi: 'modèle ou nombre d’agents d’une étape',
    ou: 'src/main/workflow/workflow-graph.ts'
  },
  {
    groupe: 'faire',
    id: 'consigne',
    quoi: 'consigne d’étape, mot d’Autowin compris de travers',
    ou: 'src/main/consignes'
  },
  {
    groupe: 'faire',
    id: 'automatisation',
    quoi: 'tâche planifiée, réveil sur événement',
    ou: 'outil:task_create'
  },
  {
    groupe: 'faire',
    id: 'connexion',
    quoi: 'base, service ou serveur d’outils à brancher',
    ou: 'src/main/providers/mcp-servers.ts'
  },
  {
    groupe: 'faire',
    id: 'logiciel',
    quoi: 'logiciel, bibliothèque ou extension à installer',
    ou: 'package.json'
  },
  {
    groupe: 'montrer',
    id: 'rendu',
    quoi: 'format de la réponse : graphique, schéma, 3D, page',
    ou: 'skills/mise-en-forme/SKILL.md'
  },
  {
    groupe: 'montrer',
    id: 'ecran',
    quoi: 'vue, panneau, bouton ou thème d’Autowin',
    ou: 'src/renderer/src/components'
  },
  {
    groupe: 'montrer',
    id: 'modele',
    quoi: 'gabarit de fichier final : Excel, PDF, mail',
    ou: 'scripts/formulaire_excel.py'
  },
  {
    groupe: 'montrer',
    id: 'media',
    quoi: 'image, vidéo, voix ou objet 3D',
    ou: 'scripts/image-chatgpt.mjs'
  },
  { groupe: 'prouver', id: 'controle', quoi: 'test ou sonde qui prouve le résultat', ou: 'tests' },
  {
    groupe: 'prouver',
    id: 'banc',
    quoi: 'jeu d’essai ou scénario rejouable',
    ou: 'tests/fixtures'
  },
  {
    groupe: 'prouver',
    id: 'mesure',
    quoi: 'relevé d’un coût, d’une lenteur, d’un défaut',
    ou: 'scripts/gels-classement.mjs'
  },
  { groupe: 'prouver', id: 'garde', quoi: 'garde-fou qui refuse l’erreur', ou: 'src/main/gardes' },
  { groupe: 'savoir', id: 'savoir', quoi: 'note durable au Brain', ou: 'outil:remember' },
  {
    groupe: 'savoir',
    id: 'contexte',
    quoi: 'information donnée à l’agent au bon moment',
    ou: 'mods/autowin/rappels-outils.json'
  },
  {
    groupe: 'savoir',
    id: 'depot',
    quoi: 'fait du dépôt que tout agent doit lire',
    ou: 'AGENTS.md'
  },
  {
    groupe: 'savoir',
    id: 'preference',
    quoi: 'goût ou règle énoncé par l’utilisateur',
    ou: 'outil:profil_ajouter'
  },
  {
    groupe: 'autowin',
    id: 'natif',
    quoi: 'outil direct du chat ou hook',
    ou: 'src/main/chat/chat-mcp.ts'
  },
  {
    groupe: 'autowin',
    id: 'existant',
    quoi: 'outil ou skill déjà là, à améliorer',
    ou: 'scripts/trouver-script.mjs'
  },
  {
    groupe: 'autowin',
    id: 'autre',
    quoi: 'ce qu’aucune famille ne nomme',
    ou: 'skills/grow/SKILL.md'
  }
] as const

/** « faire : outil (…), skill (…) ; montrer : … » — la liste, telle que l'agent la lit. */
export const LISTE_DES_FAMILLES_GROW = [...new Set(FAMILLES_GROW.map((f) => f.groupe))]
  .map(
    (groupe) =>
      `${groupe} : ` +
      FAMILLES_GROW.filter((f) => f.groupe === groupe)
        .map((f) => `${f.id} (${f.quoi})`)
        .join(', ')
  )
  .join(' ; ')

export function nomDuFichierGrow(fil: string): string {
  return String(fil).replace(/[^A-Za-z0-9_-]/g, '_') + '.json'
}

/**
 * Ce geste est-il du TRAVAIL (une modification, ou un travail confié), par opposition au balayage
 * lui-même, qui lit et cherche ? Une commande de terminal ne compte que si elle écrit dans le code :
 * l'appelant le dit (`ecritDansLeCode`, paresseux — il interroge git).
 */
export function gesteDeTravail(
  outil: string,
  entree: { action?: unknown; plan?: unknown },
  ecritDansLeCode: () => boolean
): boolean {
  const nom = String(outil ?? '')
  if (/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(nom)) return true
  // Les gestes de fichier de l'app, pour un modèle qui n'a pas les siens.
  if (/(^|_)(edit|create|move|delete)_file$/.test(nom)) return true
  if (/^(Bash|PowerShell|Monitor)$/.test(nom)) return ecritDansLeCode()
  // « etat » se consulte librement ; un plan déposé lance aussitôt des fils au travail.
  if (/(^|_)plan_de_lots$/.test(nom))
    return entree.action === 'deposer' || (!entree.action && entree.plan !== undefined)
  return false
}

export const MOTIF_BILAN_GROW =
  'Grow d’abord : cette demande d’action n’a pas encore son balayage, donc aucune modification ne part. ' +
  'Lis ce qu’il faut (lectures et recherches restent libres), passe les ' +
  `${FAMILLES_GROW.length} familles en revue (${FAMILLES_GROW.map((f) => f.id).join(', ')}), puis rends le ` +
  'bilan avec l’outil grow_bilan (mcp__autowin__grow_bilan ; pas encore chargé : ToolSearch ' +
  '« select:mcp__autowin__grow_bilan »). Crée ce que tu as retenu, puis refais ce geste.'
