import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { appendFile, readFile, stat } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { formeDuChemin } from '../fichiers/meme-chemin'
import type { GitRunner, VerificationAvantPublication } from '../runs/run-autoclose'
import type { TypageAvantPublication } from './typage-avant-publication'

/**
 * LES PASSAGES DE CONTRÔLE D'UN ENVOI : combien dure chacun, et lesquels n'ont pas à être rejoués.
 *
 * Un envoi enchaîne typage, tests, rejeu des suites rouges puis comparaison à la base. Sans leur durée
 * notée une par une, seul le total se reconstituait (`scripts/duree-des-integrations.mjs`), et rien ne
 * disait quel passage raccourcir.
 *
 * Un même journal porte les durées et les verts réutilisables : une reprise arrive souvent après un
 * redémarrage de l'app, qu'une mémoire vive n'aurait pas passé.
 *
 * Un vert ne se réutilise que si TOUT ce qu'il a jugé est identique : le contenu, la tête de la branche,
 * la liste des fichiers et les paquets installés. Un vert avec réserve (test instable, rouge déjà là) se
 * rejoue toujours, et un rouge aussi.
 */

export const JOURNAL_DES_PASSAGES = 'passages-de-controle.jsonl'

/** Au-delà, l'environnement (outils, réglages du poste) a pu changer sans que la clé le voie. */
export const AGE_MAX_D_UN_VERT_MS = 24 * 3_600_000

export type EtapeDeControle = 'typage' | 'tests'
type Resultat = TypageAvantPublication | VerificationAvantPublication

/** Les listes de suites d'un verdict de tests, chacune sous sa cause (`VerificationAvantPublication`). */
const CAUSES_D_ALERTE = [
  'instablesSousCharge',
  'dejaRouges',
  'rougesDAilleurs',
  'testsEnEchec'
] as const
type Alertes = Partial<Record<(typeof CAUSES_D_ALERTE)[number], string[]>>

interface Passage {
  ts: string
  fil: string
  depot: string
  /** `typage` et `tests` sont les étapes entières ; les autres noms, leurs passages. */
  passage: string
  dureeMs: number
  issue: string
  reutilise?: true
  /** Les suites en alerte, par cause ; absent sans alerte. Lu par `scripts/alertes-des-tests.mjs`. */
  alertes?: Alertes
  /** Posés sur un vert réutilisable seulement. */
  cle?: string
  resultat?: Resultat
}

interface Envoi {
  journal: string
  fil: string
  depot: string
}

const envoiEnCours = new AsyncLocalStorage<Envoi>()

/** Un journal illisible ou plein ne change aucun verdict : l'envoi continue, sans mesure. */
async function noter(envoi: Envoi, passage: Omit<Passage, 'ts' | 'fil' | 'depot'>): Promise<void> {
  const ligne: Passage = {
    ts: new Date().toISOString(),
    fil: envoi.fil,
    depot: basename(envoi.depot),
    ...passage
  }
  await appendFile(envoi.journal, `${JSON.stringify(ligne)}\n`, 'utf8').catch((erreur: unknown) =>
    console.warn('[passages de contrôle] durée non notée :', erreur)
  )
}

/** Note la durée d'un passage de l'envoi en cours ; hors d'un envoi, ne fait que le lancer. */
export async function chronometrer<T extends { exitCode: number | null }>(
  passage: string,
  lancer: () => Promise<T>
): Promise<T> {
  const envoi = envoiEnCours.getStore()
  if (!envoi) return lancer()
  const debut = performance.now()
  const mesure = await lancer()
  await noter(envoi, {
    passage,
    dureeMs: Math.round(performance.now() - debut),
    issue: mesure.exitCode === null ? 'sans code de sortie' : `code ${mesure.exitCode}`
  })
  return mesure
}

function vertSansReserve(resultat: Resultat): boolean {
  if (resultat.statut !== 'vert') return false
  if ('projets' in resultat) return !resultat.dejaRouges
  return !(
    // Le vert ciblé d'un lot ne vaut pas la suite entière que doit un envoi hors plan.
    resultat.testsCibles ||
    resultat.instablesSousCharge?.length ||
    resultat.dejaRouges?.length ||
    resultat.rougesDAilleurs?.length
  )
}

function alertesDe(resultat: Resultat): Alertes | undefined {
  // Au typage, `dejaRouges` est un nombre d'erreurs, pas une liste de suites.
  const listes = CAUSES_D_ALERTE.flatMap((cause) => {
    const suites: unknown = (resultat as Partial<Record<string, unknown>>)[cause]
    return Array.isArray(suites) && suites.length ? [[cause, suites]] : []
  })
  return listes.length ? Object.fromEntries(listes) : undefined
}

async function vertDejaObtenu(
  journal: string,
  passage: EtapeDeControle,
  cle: string
): Promise<Resultat | undefined> {
  const lignes = (await readFile(journal, 'utf8').catch(() => '')).split('\n')
  const trouvee = lignes.findLast((ligne) => ligne.includes(cle))
  if (!trouvee) return undefined
  try {
    const note = JSON.parse(trouvee) as Passage
    if (note.cle !== cle || note.passage !== passage || !note.resultat) return undefined
    if (Date.now() - Date.parse(note.ts) > AGE_MAX_D_UN_VERT_MS) return undefined
    return vertSansReserve(note.resultat) ? note.resultat : undefined
  } catch {
    return undefined
  }
}

/** Ce que `controlerAvantPublication` appelle autour de chacune de ses deux étapes. */
export type PasserUneEtape = <T extends Resultat>(
  etape: EtapeDeControle,
  lancer: () => Promise<T>
) => Promise<{ resultat: T; reutilise: boolean }>

export const sansJournal: PasserUneEtape = async (_etape, lancer) => ({
  resultat: await lancer(),
  reutilise: false
})

/**
 * Les étapes d'un envoi, chronométrées et réutilisées. `contenu` identifie exactement ce qui part
 * (l'arbre git fusionné, ou l'empreinte des fichiers du tour) ; il est relu après le contrôle, car un
 * fichier du dossier partagé peut changer entre-temps.
 */
export function etapesDeLEnvoi(entree: {
  journal: string
  fil: string
  depot: string
  contenu: () => Promise<string>
  fichiers: readonly string[]
  git: GitRunner
}): PasserUneEtape {
  const { journal, fil, depot, contenu, fichiers, git } = entree
  const envoi: Envoi = { journal, fil, depot }
  const cleDe = async (etape: EtapeDeControle): Promise<string | undefined> => {
    try {
      const tete = (await git(['rev-parse', 'HEAD'], depot)).trim()
      // Réécrit par npm à chaque installation : d'autres paquets peuvent donner un autre verdict.
      const paquets = await stat(join(depot, 'node_modules', '.package-lock.json')).then(
        (s) => s.mtimeMs,
        () => 0
      )
      return createHash('sha256')
        .update(
          JSON.stringify([
            etape,
            formeDuChemin(depot),
            tete,
            await contenu(),
            [...fichiers].sort(),
            paquets
          ])
        )
        .digest('hex')
    } catch {
      return undefined
    }
  }
  return async <T extends Resultat>(etape: EtapeDeControle, lancer: () => Promise<T>) => {
    const debut = performance.now()
    const avant = await cleDe(etape)
    const deja = avant ? await vertDejaObtenu(journal, etape, avant) : undefined
    const resultat = deja ? (deja as T) : await envoiEnCours.run(envoi, lancer)
    // Tête ou paquets changés pendant le contrôle : on ne sait plus sur quoi ce vert a porté.
    const reutilisable =
      !deja && avant && vertSansReserve(resultat) && (await cleDe(etape)) === avant
    const alertes = alertesDe(resultat)
    await noter(envoi, {
      passage: etape,
      dureeMs: Math.round(performance.now() - debut),
      issue: resultat.statut,
      ...(deja ? { reutilise: true as const } : {}),
      ...(alertes ? { alertes } : {}),
      ...(reutilisable ? { cle: avant, resultat } : {})
    })
    return { resultat, reutilise: Boolean(deja) }
  }
}
