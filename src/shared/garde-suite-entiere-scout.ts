/**
 * GARDE : UN SCOUT NE LANCE NI LA SUITE DE TESTS ENTIÈRE NI LE LINT DE TOUT LE DÉPÔT.
 *
 * Mesuré le 2026-12-25 : un scout de 52 min a attendu 14 min un contrôle complet (disque, typage, lint) puis
 * 20 min la suite entière, à laquelle il avait lui-même accordé 25 min, pour une minute de lecture. Un
 * autre scout du même dépôt, le même matin, a rendu sa liste en 7 min sans l'une ni l'autre. AGENTS.md
 * dit déjà que ces commandes sont longues : la prose n'a pas tenu, d'où ce refus.
 *
 * DEUX ISSUES, dites dans le refus : viser un fichier, ou borner la commande à 2 min. Un petit projet
 * joue donc toujours sa suite ; une grosse est arrêtée pour de bon (`timeout` de Git Bash arrête aussi
 * les processus de vitest, vérifié). Le typage, court, reste libre. Une forme non reconnue passe : ce
 * garde épargne une attente, il ne protège rien.
 *
 * CONTRAINTE : fonction AUTOPORTÉE (aucun import) — sérialisée telle quelle dans le script de hook
 * du CLI (`scriptHookGardes`), qui lui donne la commande sans ses heredocs de données et l'étape en
 * cours (`AUTOWIN_PHASE`, posée par `executionOptions`, src/main/orchestration/orchestrator.ts).
 */
export function refusSuiteEntiereDuScout(
  commande: string,
  phase: string | undefined
): string | undefined {
  if (phase !== 'scout') return undefined
  const BORNE_S = 120
  const SECONDES: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 }
  // Un texte entre guillemets n'est pas une commande (`grep "npm test|…"`), mais compte comme argument.
  const lisible = String(commande ?? '')
    .replace(/"(?:\\.|[^"\\])*"|'[^']*'/g, 'TEXTE')
    .replace(/&>>?\s*\S+|\d*>&\d|\d*>>?\s*[^\s;|&)]+|<\s*[^\s;|&)]+/g, ' ')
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
    if (/^(?:npx|bunx)$/.test(mots[0] ?? '')) {
      mots.shift()
      while (mots[0]?.startsWith('-')) mots.shift()
    } else if (/^(?:npm|pnpm|yarn|bun)$/.test(mots[0] ?? '')) {
      mots.shift()
      if (/^(?:run|run-script|exec)$/.test(mots[0] ?? '')) mots.shift()
      if (/^(?:t|test|test:unit|lint)$/.test(mots[0] ?? ''))
        return cibles(mots.slice(1), /^--?(?:t|reporter)$/).length === 0
    }
    const [programme, ...args] = mots
    if (args.some((a) => /^(?:-v|-h|--version|--help|--print-config)$/.test(a))) return false
    if (/^(?:vitest|jest)$/.test(programme ?? '')) {
      const reste = /^(?:run|watch|dev)$/.test(args[0] ?? '') ? args.slice(1) : args
      return (
        cibles(
          reste,
          /^(?:-t|-c|--(?:testNamePattern|reporter|config|project|pool|maxWorkers|exclude|outputFile))$/
        ).length === 0
      )
    }
    if (programme === 'eslint') {
      const chemins = cibles(args, /^(?:-c|-f|--(?:config|format|ext|rule|max-warnings))$/)
      return chemins.length === 0 || chemins.includes('.')
    }
    return false
  }
  if (!lisible.split(/[;&|()\r\n]+/).some(estEntiere)) return undefined
  return (
    `Trop long pour un scout : la suite de tests entière et le lint de tout le dépôt prennent des ` +
    `dizaines de minutes quand d'autres travaux tournent, et tu ne modifies rien. ` +
    `Vise ce que ta piste met en cause (npx vitest run <fichier.test.ts>, npx eslint <fichier>), ou ` +
    `borne la commande à ${BORNE_S} s : timeout ${BORNE_S} npx vitest run. Coupée ? N'y reviens pas : écris ` +
    `« suite entière non rejouée » dans ta liste et rends-la.`
  )
}
