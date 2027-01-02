import type { AppCommandBus } from '../commands/commands'
import { ouvrirCopieDeBase } from '../git/comparaison-a-la-base'
import type { VerificationAvantPublication } from '../runs/run-autoclose'
import { testsCiblesDuProjet } from './tests-cibles-du-projet'

type Echec = Extract<VerificationAvantPublication, { statut: 'echec' }>

/**
 * CE QU'UN LOT A VRAIMENT CASSÉ, pour un projet à tests ciblés déclarés. Les projets vitest avaient déjà ces
 * deux règles (`verifierLaPortee`) ; ici, tout rouge était imputé au lot qui entrait. Mesuré : un
 * écran fini a été refusé pour un test lent sous charge, puis pour un test déjà rouge dans la branche
 * principale, et refait deux fois. Mêmes règles, décidées par l'utilisateur, et le verdict NOMME les tests :
 * - rouge dans le lot, vert rejoué seul : instable sous charge, il ne retient rien ;
 * - encore rouge seul, et déjà rouge au dernier commit : ce n'est pas le lot.
 *
 * Un rapport de tests ciblés nomme des FICHIERS, pas des échecs : un nouvel échec dans un fichier déjà rouge ne
 * se voit pas ici. Un fichier de test que le lot change n'est donc jamais excusé, et la suite de fin de plan
 * n'excuse rien. Au moindre doute (copie impossible, rejeu sans verdict), le refus reste.
 */
export async function rougesDuLot(entree: {
  bus: AppCommandBus
  /** La copie contrôlée : son dernier commit est la base, le travail du lot est posé dessus. */
  repo: string
  fichiers: readonly string[]
  echec: Echec
  /** Le verdict si aucun rouge n'est dû au lot. */
  sinon: VerificationAvantPublication
  arret?: AbortSignal
}): Promise<VerificationAvantPublication> {
  const { bus, repo, fichiers, echec, sinon, arret } = entree
  const rouges = echec.testsEnEchec
  if (!rouges.length || sinon.statut !== 'vert') return echec

  const encore = await rougesParmi(bus, repo, rouges, arret)
  if (!encore) return echec
  const calmes = rouges.filter((test) => !encore.includes(test))
  const instables = calmes.length ? { instablesSousCharge: calmes } : {}
  if (!encore.length) return { ...sinon, ...instables }

  const dejaRouges = await rougesDansLaBase(
    bus,
    repo,
    encore.filter((test) => !fichiers.includes(test)),
    arret
  )
  const duLot = encore.filter((test) => !dejaRouges.includes(test))
  if (!duLot.length) return { ...sinon, ...instables, dejaRouges }
  return {
    ...echec,
    detail: `test(s) ciblé(s) en échec : ${duLot.join(', ')}${
      dejaRouges.length ? ` (déjà rouge(s) avant le lot : ${dejaRouges.join(', ')})` : ''
    }`,
    testsEnEchec: duLot,
    ...instables
  }
}

/** Ceux de `tests` qui échouent, joués sans les autres ; `undefined` : ce rejeu ne prouve rien. */
async function rougesParmi(
  bus: AppCommandBus,
  racine: string,
  tests: readonly string[],
  arret: AbortSignal | undefined
): Promise<string[] | undefined> {
  const v = await testsCiblesDuProjet(bus, racine, tests, undefined, undefined, arret)
  if (v?.statut === 'echec' && v.testsEnEchec.length)
    return tests.filter((test) => v.testsEnEchec.includes(test))
  // Un vert ne vaut que si chacun a été joué.
  if (v?.statut === 'vert' && !v.sansTest?.length && v.testsJoues >= tests.length) return []
  return undefined
}

async function rougesDansLaBase(
  bus: AppCommandBus,
  repo: string,
  tests: readonly string[],
  arret: AbortSignal | undefined
): Promise<string[]> {
  if (!tests.length) return []
  try {
    const base = await ouvrirCopieDeBase(repo)
    try {
      return (await rougesParmi(bus, base.chemin, tests, arret)) ?? []
    } finally {
      await base.fermer()
    }
  } catch (erreur) {
    console.warn('[tests ciblés] comparaison à la base impossible :', erreur)
    return []
  }
}
