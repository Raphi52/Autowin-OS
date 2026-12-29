import { existsSync, mkdtempSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppCommandBus } from '../commands/commands'
import type { PlafondParSilence } from '../commands/verification'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import type { VerificationAvantPublication } from '../runs/run-autoclose'
import { chronometrer } from './passages-de-controle'
import { scriptsDeclares } from './projet-de-tests'
import { verdictDUneCoupure } from './tests-coupes'

/**
 * LES TESTS CIBLÉS QU'UN PROJET SANS VITEST DÉCLARE. Sans eux, le moindre fichier d'un lot de plan, une
 * image comprise, fait rejouer toute la suite à chaque entrée.
 *
 * Le contrat, dans le `package.json` du projet :
 *   "test:cibles": "<commande>"   appelée par `npm run test:cibles -- <liste> <rapport>`
 * - `<liste>` : les fichiers changés, un chemin relatif par ligne (UTF-8, `/`), supprimés compris ;
 * - la commande choisit les tests qui les couvrent, les JOUE, et rend 0 s'ils sont tous verts ;
 * - `<rapport>` : ce qu'elle écrit, `{"couvertures": {"a.gd": ["tests/test_a.gd"], "b.png": []},
 *   "enEchec": ["tests/test_a.gd"]}`. Une liste vide, un fichier absent ou un test qui n'existe pas
 *   veulent dire « je ne sais pas le couvrir ».
 * Le projet seul sait quels tests couvrent quoi : aucune règle de choix ne vit ici.
 */
export const SCRIPT_DES_TESTS_CIBLES = 'test:cibles'

interface Rapport {
  couvertures: Record<string, unknown>
  enEchec: string[]
}

const chemins = (valeur: unknown): string[] =>
  Array.isArray(valeur)
    ? valeur.filter((v): v is string => typeof v === 'string').map((v) => v.replaceAll('\\', '/'))
    : []

async function lireLeRapport(chemin: string): Promise<Rapport | undefined> {
  try {
    // Windows PowerShell écrit volontiers une marque d'ordre des octets, que JSON.parse refuse.
    const lu = JSON.parse((await readFile(chemin, 'utf8')).replace(/^\uFEFF/u, ''))
    if (!lu?.couvertures || typeof lu.couvertures !== 'object') return undefined
    return { couvertures: lu.couvertures, enEchec: chemins(lu.enEchec) }
  } catch {
    return undefined
  }
}

/** `undefined` : le projet ne déclare pas de tests ciblés, la suite entière reste due. */
export async function testsCiblesDuProjet(
  bus: AppCommandBus,
  repo: string,
  fichiers: readonly string[],
  /** Bornes de la suite de fin de plan ; absentes, le plafond des contrôles d'envoi. */
  plafond?: PlafondParSilence
): Promise<VerificationAvantPublication | undefined> {
  if (!scriptsDeclares(repo)?.[SCRIPT_DES_TESTS_CIBLES]?.trim()) return undefined
  const commande = `npm run ${SCRIPT_DES_TESTS_CIBLES}`
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-cibles-'))
  try {
    const liste = join(dossier, 'fichiers.txt')
    const versLeRapport = join(dossier, 'rapport.json')
    await writeFile(liste, `${fichiers.join('\n')}\n`, 'utf8')
    const mesure = await chronometrer('tests ciblés du projet', () =>
      bus.spawnVerify(
        [...commande.split(' '), '--', liste, versLeRapport],
        repo,
        commande,
        undefined,
        undefined,
        join(repo, 'node_modules', '.bin'),
        plafond
      )
    )
    if (!mesure.allowed)
      return { statut: 'non-verifie', raison: mesure.reason ?? 'tests ciblés indisponibles' }
    const echec = (detail: string, testsEnEchec: string[]): VerificationAvantPublication => ({
      statut: 'echec',
      commande,
      detail,
      testsEnEchec
    })
    const rapport = await lireLeRapport(versLeRapport)
    // Coupée, la commande a pu écrire un rapport partiel : seuls ses échecs y comptent, jamais ses couvertures.
    if (mesure.exitCode === null)
      return verdictDUneCoupure({
        ...mesure,
        command: commande,
        rougesAvantCoupure: mesure.rougesAvantCoupure && [
          ...mesure.rougesAvantCoupure,
          ...(rapport?.enEchec ?? [])
        ]
      })
    if (!mesure.ok || rapport?.enEchec.length) {
      const rouges = rapport?.enEchec ?? []
      return echec(
        rouges.length
          ? `test(s) ciblé(s) en échec : ${rouges.join(', ')}`
          : `code de sortie ${mesure.exitCode}`,
        rouges
      )
    }
    if (!rapport)
      return {
        statut: 'non-verifie',
        raison: `${commande} n’a pas rendu de rapport lisible : impossible de dire quels tests ont été joués`
      }
    return verdict(commande, repo, fichiers, rapport)
  } finally {
    await supprimerArbreAsync(dossier).catch(() => undefined)
  }
}

function verdict(
  commande: string,
  repo: string,
  fichiers: readonly string[],
  { couvertures }: Rapport
): VerificationAvantPublication {
  const joues = new Set<string>()
  const nonCouverts: string[] = []
  for (const fichier of fichiers) {
    const tests = chemins(couvertures[fichier]).filter((test) => existsSync(join(repo, test)))
    if (tests.length) tests.forEach((test) => joues.add(test))
    else nonCouverts.push(fichier)
  }
  const reste = nonCouverts.length ? { sansTest: nonCouverts, aLaSuiteComplete: nonCouverts } : {}
  if (joues.size === 0)
    return {
      statut: 'sans-objet',
      raison: `aucun test ciblé du projet ne couvre ${nonCouverts.join(', ')} : la suite complète de fin de plan en jugera`,
      ...reste
    }
  return { statut: 'vert', commande, testsJoues: joues.size, testsCibles: true, ...reste }
}
