import { sansSequencesAnsi } from '../../shared/ansi'
import type { VerificationAvantPublication } from '../runs/run-autoclose'

const FICHIER_DE_TEST = String.raw`(?:\|[^|]+\|\s+)?(\S.*?\.(?:test|spec)\.[cm]?[jt]sx?)`

/** Les lignes par lesquelles les lanceurs courants nomment un test en échec pendant que la suite tourne. */
const ECHECS_NOMMES: readonly RegExp[] = [
  // vitest : « ❯ x.test.ts (3 tests | 1 failed) » ; un appel de pile, « ❯ x.test.ts:4:2 », n'en est pas un.
  new RegExp(String.raw`^\s*❯\s+${FICHIER_DE_TEST}\s+\(\d+ tests?\s*\|.*\b\d+ failed\b`, 'u'),
  new RegExp(String.raw`^\s*FAIL\s+${FICHIER_DE_TEST}(?=\s|$)`, 'u'),
  // TAP : un échec annoncé « TODO » ou « SKIP » n'en est pas un.
  /^\s*not ok \d+\s+(?:-\s+)?((?:(?!\s#\s*(?:todo|skip)).)+)$/iu,
  /^FAILED\s+(\S+)/u,
  /^\s*--- FAIL:\s+(\S+)/u,
  /^\s*(?:Failed|Échoué)\s+(\S.*?)\s+\[[^\]]*\d[^\]]*\]\s*$/u,
  /^\s*\[xUnit\.net[^\]]*\]\s+(\S.*?)\s+\[FAIL\]\s*$/u,
  /^\s*[×✕✗✖]\s+(\S.*?)(?:\s+\(?\d+(?:[.,]\d+)?\s?m?s\)?)?\s*$/u
]
const NOMS_MAX = 20
const NOM_MAX = 200
/** Une ligne plus longue est une donnée imprimée, pas l'annonce d'un test. */
const LIGNE_MAX = 1_000

/** À lire sur la sortie ENTIÈRE : tronquée pour l'affichage, elle perd les échecs du milieu. */
export function testsNommesEnEchec(sortie: string): string[] {
  const noms = new Set<string>()
  for (const ligne of sansSequencesAnsi(sortie).split(/[\r\n]+/u)) {
    if (ligne.length > LIGNE_MAX) continue
    const nom = ECHECS_NOMMES.map((motif) => motif.exec(ligne)?.[1]).find(Boolean)
    if (nom) noms.add(nom.trim().slice(0, NOM_MAX))
    if (noms.size >= NOMS_MAX) break
  }
  return [...noms]
}

/**
 * Le verdict d'une suite sans code de sortie. Sans test nommé en échec, rien n'a été jugé : un poste
 * saturé n'accuse pas le code. « Non vérifié » n'entre jamais dans la base, mais suit la reprise automatique,
 * bornée, là où un rouge attendait une correction que personne ne pouvait faire. La sortie partielle peut
 * seulement confirmer un rouge, jamais un vert.
 */
export function verdictDUneCoupure(mesure: {
  command: string
  output: string
  /** Laquelle des deux bornes a joué, quand la suite était bornée par son silence. */
  coupure?: string
  /** Absent : le lanceur est mort ou a été arrêté, le temps n'y est pour rien. */
  rougesAvantCoupure?: readonly string[]
}): VerificationAvantPublication {
  const { command: commande, output, coupure, rougesAvantCoupure: rouges } = mesure
  if (!rouges)
    return {
      statut: 'non-verifie',
      raison: `tests arrêtés sans résultat : ${sansSequencesAnsi(output).trim().slice(0, NOM_MAX) || 'aucune sortie'} (${commande})`
    }
  if (!rouges.length)
    return {
      statut: 'non-verifie',
      raison: `tests coupés par le temps, aucun test en échec (${commande}${coupure ? ` : ${coupure}` : ''})`
    }
  const testsEnEchec = [...new Set(rouges.map((nom) => nom.replaceAll('\\', '/')))]
  return {
    statut: 'echec',
    commande,
    detail: `tests coupés par le temps, déjà en échec : ${testsEnEchec.join(', ')}`,
    testsEnEchec
  }
}
