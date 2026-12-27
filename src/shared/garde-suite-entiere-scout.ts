/**
 * GARDE : UN AGENT NE LANCE PAS LA SUITE DE TESTS ENTIÈRE ; UN SCOUT, NI ELLE NI LE LINT DU DÉPÔT.
 *
 * Mesuré le 2026-12-25 : un scout de 52 min a attendu 14 min un contrôle complet (disque, typage, lint) puis
 * 20 min la suite entière, à laquelle il avait lui-même accordé 25 min, pour une minute de lecture.
 * Mesuré le 2026-12-27 : hors scout, ces suites prenaient 14 % du temps des demandes courtes et
 * moyennes, alors que l'app rejoue ses propres contrôles à l'envoi et la suite entière chaque nuit.
 * AGENTS.md dit déjà que ces commandes sont longues : la prose n'a pas tenu, d'où ce refus.
 *
 * TROIS ISSUES : viser un fichier, borner la commande à 2 min, ou la demande de l'utilisateur
 * (`suiteDemandeeParLUtilisateur`). Un petit projet joue donc toujours sa suite ; une grosse est
 * arrêtée pour de bon (`timeout` de Git Bash arrête aussi les processus de vitest, vérifié). Le typage
 * reste libre. Une forme non reconnue passe, et une cible écrite par une variable ou une boucle est
 * crue : ce garde épargne une attente, il ne protège rien. Il ne voit que les commandes des agents,
 * jamais les contrôles que l'app lance elle-même.
 *
 * CONTRAINTE : fonctions AUTOPORTÉES (aucun import) — sérialisées telles quelles dans le script de hook
 * du CLI (`scriptHookGardes`), qui leur donne la commande sans ses heredocs de données et l'étape en
 * cours (`AUTOWIN_PHASE`, posée par `executionOptions`, src/main/orchestration/orchestrator.ts).
 */
export function refusSuiteEntiere(
  commande: string,
  phase: string | undefined,
  /** Lue seulement au moment de refuser : elle ouvre le journal des saisies. */
  demandee: () => boolean = () => false
): string | undefined {
  const scout = phase === 'scout'
  const BORNE_S = 120
  const SECONDES: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }
  // Le banc de tests d'un projet, par convention de nom : lancer-tests.ps1, run-tests.sh…
  const BANC = /^(?:.*[\\/])?(?:lancer|run)[-_]?tests?\.(?:ps1|sh|cmd|bat)$/i
  // Un texte entre guillemets n'est pas une commande (`grep "npm test|…"`), mais compte comme argument.
  const lisible = String(commande ?? '')
    // Le corps d'un heredoc est du code ou du texte, pas une ligne du terminal.
    .replace(/<<-?\s*(['"]?)(\w+)\1([^\n]*)\n[\s\S]*?\n\s*\2(?=\s|$)/g, '$3\n')
    // Une ligne coupée (`\` de Git Bash, accent grave de PowerShell) continue : sa cible est plus bas.
    .replace(/[\\`]\r?\n/g, ' ')
    .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, (texte) =>
      BANC.test(texte.slice(1, -1)) ? 'lancer-tests.ps1' : 'TEXTE'
    )
    .replace(/&>>?\s*\S+|\d*>&\d|\d*>>?\s*[^\s;|&)]+|<\s*[^\s;|&)]+/g, ' ')
    // Une commande commence une ligne ou suit `;`, `&&`, `||`, `(` : pas un appel de fonction, pas ce qui
    // suit une parenthèse fermée, ni la fin d'un tuyau (aucune suite ne lit son entrée).
    .replace(/([\w\]])\(/g, '$1 ')
    .replace(/\)[^;&|()\r\n]*/g, ';')
    .replace(/\|\|/g, ';')
    .replace(/\|[^;&()\r\n]*/g, ';')
  const cibles = (args: string[], avecValeur: RegExp): string[] =>
    args.filter((a, i) => !a.startsWith('-') && !(i > 0 && avecValeur.test(args[i - 1])))
  const estEntiere = (segment: string): boolean => {
    const mots = segment.trim().split(/\s+/)
    while (/^(?:[A-Za-z_]\w*=.*|time|env|nice|do|then|else|if|!|\{)$/.test(mots[0] ?? ''))
      mots.shift()
    if (/^timeout(?:\.exe)?$/.test(mots[0] ?? '')) {
      mots.shift()
      while (mots[0]?.startsWith('-')) if (/^-[ks]$/.test(mots.shift() ?? '')) mots.shift()
      const duree = /^(\d+(?:\.\d+)?)([smhd]?)$/.exec(mots.shift() ?? '')
      if (duree && Number(duree[1]) * SECONDES[duree[2] || 's'] <= BORNE_S) return false
    }
    if (/^(?:powershell|pwsh)(?:\.exe)?$/i.test(mots[0] ?? '')) {
      const fichier = mots.findIndex((m) => /^-f(?:ile)?$/i.test(m))
      mots.splice(0, fichier < 0 ? 1 : fichier + 1)
    } else if (/^(?:bash|sh)$/.test(mots[0] ?? '')) mots.shift()
    if (BANC.test(mots[0] ?? '')) {
      const args = mots.slice(1)
      return !args.some((a) => /^-(?:cible|liste)/i.test(a)) && cibles(args, /^-\w/).length === 0
    }
    if (/^(?:npx|bunx)$/.test(mots[0] ?? '')) {
      mots.shift()
      while (mots[0]?.startsWith('-')) mots.shift()
    } else if (/^(?:npm|pnpm|yarn|bun)$/.test(mots[0] ?? '')) {
      mots.shift()
      if (/^(?:run|run-script|exec)$/.test(mots[0] ?? '')) mots.shift()
      if (/^(?:t|test|test:unit)$/.test(mots[0] ?? '') || (scout && mots[0] === 'lint'))
        return cibles(mots.slice(1), /^--?(?:t|reporter)$/).length === 0
    }
    const [programme, ...args] = mots
    if (args.some((a) => /^(?:-v|-h|--version|--help|--print-config|--changed.*)$/.test(a)))
      return false
    if (/^(?:vitest|jest)$/.test(programme ?? '')) {
      const reste = /^(?:run|watch|dev)$/.test(args[0] ?? '') ? args.slice(1) : args
      return (
        cibles(
          reste,
          /^(?:-t|-c|--(?:testNamePattern|reporter|config|project|pool|maxWorkers|exclude|outputFile))$/
        ).length === 0
      )
    }
    if (scout && programme === 'eslint') {
      const chemins = cibles(args, /^(?:-c|-f|--(?:config|format|ext|rule|max-warnings))$/)
      return chemins.length === 0 || chemins.includes('.')
    }
    return false
  }
  if (!lisible.split(/[;&|()\r\n]+/).some(estEntiere) || demandee()) return undefined
  if (scout)
    return (
      `Trop long pour un scout : la suite de tests entière et le lint de tout le dépôt prennent des ` +
      `dizaines de minutes quand d'autres travaux tournent, et tu ne modifies rien. ` +
      `Vise ce que ta piste met en cause (npx vitest run <fichier.test.ts>, npx eslint <fichier>), ou ` +
      `borne la commande à ${BORNE_S} s : timeout ${BORNE_S} npx vitest run. Coupée ? N'y reviens pas : écris ` +
      `« suite entière non rejouée » dans ta liste et rends-la.`
    )
  return (
    `Suite de tests entière refusée pendant ton travail : elle bloque la demande plusieurs minutes, et ` +
    `l'app joue ses propres contrôles à l'envoi. Joue les seuls tests de ce que tu as changé : ` +
    `npx vitest run <fichier.test.ts>, npm test -- <fichier>, ou lancer-tests.ps1 -Cible <fichier de test>. ` +
    `Petite suite ? Borne-la : timeout ${BORNE_S} npm test. L'utilisateur la veut entière ? Son message ` +
    `(« lance la suite entière ») l'autorise ; ne la demande pas à sa place.`
  )
}

/**
 * L'utilisateur a-t-il demandé la suite entière dans son dernier message de ce fil (ou une orientation
 * écrite depuis) ? `journal` : saisies-utilisateur.jsonl. Un envoi du mode auto n'est pas sa demande.
 * Il faut un verbe qui la lance : « le refus des suites entières » parle d'elle, sans la vouloir.
 */
export function suiteDemandeeParLUtilisateur(journal: string, fil: string): boolean {
  interface Ligne {
    schema?: string
    ts?: number
    conversationId?: string
    texte?: string
    voie?: string
    origine?: string
    saisieTs?: number
    saisieConversationId?: string
  }
  const lignes = journal.split('\n').flatMap((l): Ligne[] => {
    try {
      return [JSON.parse(l) as Ligne]
    } catch {
      return []
    }
  })
  // La première saisie d'un fil neuf est écrite avant que le fil existe : son lien la rattache.
  const premieres = new Set(
    lignes.flatMap((l) =>
      l.conversationId === fil && l.saisieConversationId
        ? [`${l.saisieConversationId} ${l.saisieTs}`]
        : []
    )
  )
  const siennes = lignes.filter(
    (l) =>
      typeof l.texte === 'string' &&
      !l.origine &&
      (l.conversationId === fil || premieres.has(`${l.conversationId} ${l.ts}`))
  )
  const dernier = siennes.map((l) => l.voie !== 'orientation').lastIndexOf(true)
  const SUITE =
    /\bsuites? (?:de tests? )?(?:enti[èe]re|compl[èe]te)|\btoute la suite\b|\btous les tests\b|\bnpm (?:run )?test\b(?!:| --)|\blancer-tests\.ps1\b(?!.*-cible)/i
  const VERBE =
    /(?:^|[^\wÀ-ÿ])(?:(?:re)?lance[rsz]?|(?:re)?joue[rsz]?|ex[ée]cute[rsz]?|(?:re)?passe[rsz]?|fai[st] (?:tourner|passer)|run)(?![\wÀ-ÿ-])/i
  const NEGATION =
    /(?:^|[^\wÀ-ÿ])(?:ne|n['’]\S+|pas|sans|jamais|inutile|plus|arr[êe]te\S*|[ée]vite\S*|au lieu|plut[ôo]t que)(?![\wÀ-ÿ])/i
  return siennes.slice(Math.max(0, dernier)).some((l) =>
    String(l.texte)
      .split(/[\r\n;,:]+|[.!?](?:\s|$)/)
      .some((phrase) => {
        const p = phrase.trim()
        if (/^`?npm (?:run )?test`?$/i.test(p)) return true
        return SUITE.test(p) && VERBE.test(p) && !NEGATION.test(p)
      })
  )
}
