import type { decouperHeredocs } from './heredocs'

/**
 * La commande SANS le texte qu'elle écrit dans un fichier de TEST, pour la seule garde SQL.
 *
 * `sansHeredocsDeDonnees` garde le corps d'un fichier repris ensuite par un programme, et un test est
 * toujours rejoué par vitest : un faux client nommé dans ce test faisait refuser, puis retaper, la
 * commande entière (8 000 à 10 000 caractères).
 *
 * Le corps n'est retiré que s'il ne peut lancer aucun client :
 *  - `cat`/`tee` vers un fichier `x.test.ts` (ou `.spec.`), ou script Python qui nomme un tel fichier ;
 *  - rien dans le corps ne sait démarrer un programme (`child_process`, `subprocess`, `os.system`…) ni
 *    ne nomme un script de terminal ;
 *  - aucun terminal n'exécute quoi que ce soit dans le reste de la commande ;
 *  - le shell ne remplace rien dans le corps (`<<E` sans guillemets exécute `$(…)`).
 * Dans le doute, le corps reste lu. AUTOPORTÉE : sérialisée telle quelle dans le script du hook.
 */
export function sansTexteDeTest(
  commande: string,
  decoupeHeredocs: typeof decouperHeredocs
): string {
  const brut = String(commande ?? '')
  const { lignes, heredocs } = decoupeHeredocs(brut)
  const fichierDeTest = /[\w-]\.(?:test|spec)\.[cm]?[jt]sx?(?![\w.])/
  const sertALancer =
    /child_process|child_|getBuiltinModule|execa|cross-spawn|node-pty|\bzx\b|\bBun\b|\bDeno\b|subprocess|\bos\s*\.\s*(?:system|popen|exec|spawn|startfile)|\bfrom\s+os\b|\bpty\b|\bpopen\b|__import__|importlib|\beval\s*\(|(?<!\.)\bexec\s*\(|\.(?:sh|bash|ps1|cmd|bat)\b/i
  const terminal =
    /(?:^|[\s;&|("'`/\\])(?:bash|sh|zsh|dash|source|eval|cmd|powershell|pwsh|iex|xargs)(?:\.exe)?(?=[\s"']|$)|(?:^|[;&|(\n])\s*(?:\.\s|\.{0,2}\/|[A-Za-z]:[\\/])/im
  const dansUnCorps = new Set<number>()
  for (const h of heredocs) for (let j = h.debut; j < h.fin; j++) dansUnCorps.add(j)
  const reste = lignes.filter((_, j) => !dansUnCorps.has(j)).join('\n')
  if (heredocs.length === 0 || terminal.test(reste)) return brut
  const retires = new Set<number>()
  for (const h of heredocs) {
    const corps = lignes.slice(h.debut, h.fin).join('\n')
    if (h.remplace && /\$\(|`/.test(corps)) continue
    if (sertALancer.test(corps)) continue
    // Un seul programme reçoit le corps : `cat … | autre` n'est pas une simple écriture.
    if (/\||\$\(|\(/.test(h.tube)) continue
    const versUnTest = /^\s*(?:cat|tee)\s/.test(h.tube) && fichierDeTest.test(h.cible ?? '')
    const scriptPython =
      fichierDeTest.test(corps) &&
      (/^\s*(?:python[\d.]*|py)\s+-\s*<</.test(h.tube) ||
        (/^\s*cat\s/.test(h.tube) && /\.py$/.test(h.cible ?? '')))
    if (versUnTest || scriptPython) for (let j = h.debut; j <= h.fin; j++) retires.add(j)
  }
  return lignes.map((l, j) => (retires.has(j) ? '' : l)).join('\n')
}
