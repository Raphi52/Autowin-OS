import { appendFile, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { attendreFichier, deposerFichier, depotEnCours } from '../gel/ecriture-hors-fil'
import type { Attente, EtatAttente } from './verdict-attente'

/**
 * CE QUE LES ATTENTES LAISSENT SUR LE DISQUE, sous `<données>/attentes/` :
 * - `en-cours/<clé>.json` : les attentes ouvertes d'un appel, relues après un redémarrage de l'app ;
 * - `observations.jsonl` : les attentes jugées figées, mortes ou inconnues, et les coupures faites.
 *
 * Tout est asynchrone et sans échec visible : une mémoire illisible ne gêne jamais un tour.
 *
 * Une fiche passe par `ecriture-hors-fil` : refusée par Windows (EPERM, fichier tenu par un autre
 * programme), elle reste en attente et la fermeture de l'app la pose. Sans elle, la reprise ne connaît
 * plus le programme du modèle : une commande figée n'est plus arrêtée, et l'attente repart de zéro.
 */

export interface AppelSuivi {
  provider: string
  pidCli?: number
  fil?: string
  /** Cet appel est déjà la relance d'un modèle muet : il n'y en aura pas une seconde. */
  relance?: boolean
}

export interface AttentesEnregistrees extends AppelSuivi {
  attentes: Array<Attente & { parent?: string }>
}

export interface Observation extends AppelSuivi {
  a: number
  appel: string
  qui: Attente['qui']
  nom: string
  depuis: number
  dernierAvancement: Attente['dernierAvancement']
  etat: EtatAttente
  motif: string
  /** Ce que l'app aurait arrêté ; « rien » quand elle ne sait pas. */
  auraitCoupe: string
  /** Ce que l'app a fait, ou pourquoi elle y a renoncé ; absent en observation seule. */
  coupure?: string
  signaux: {
    silenceMs: number
    pid?: number
    processus?: string[]
    connexions?: number
    sonde?: string
  }
}

const PLAFOND_OCTETS = 1024 * 1024
const GARDE_MS = 7 * 24 * 60 * 60_000

/** Écritures du journal l'une après l'autre : deux appels écrivent dans le même. */
let file: Promise<unknown> = Promise.resolve()
function ensuite(travail: () => Promise<unknown>): Promise<void> {
  const suite = file.then(travail).then(
    () => undefined,
    (erreur: unknown) => console.warn('[attentes] mémoire non écrite', erreur)
  )
  file = suite
  return suite
}

/** Le dossier des données, voisin de `run-stdout` ; absent hors de l'app (tests). */
export function dossierDesAttentes(env: NodeJS.ProcessEnv = process.env): string | undefined {
  const journaux = env.AUTOWIN_RUN_JOURNAL_ROOT
  return journaux ? join(dirname(journaux), 'attentes') : undefined
}

const ficheDe = (dossier: string, cle: string): string => join(dossier, 'en-cours', `${cle}.json`)

/** Rend la main une fois l'écriture tentée : posée, ou gardée en attente si le disque la refuse. */
async function deposer(fiche: string, contenu: string | null): Promise<void> {
  deposerFichier(fiche, contenu)
  await attendreFichier(fiche)
}

export const enregistrerLesAttentes = (
  dossier: string,
  cle: string,
  attentes: AttentesEnregistrees
): Promise<void> => deposer(ficheDe(dossier, cle), JSON.stringify(attentes))

export const oublierLesAttentes = (dossier: string, cle: string): Promise<void> =>
  deposer(ficheDe(dossier, cle), null)

export async function relireLesAttentes(
  dossier: string,
  cle: string
): Promise<AttentesEnregistrees | undefined> {
  const fiche = ficheDe(dossier, cle)
  const enAttente = depotEnCours(fiche)
  if (enAttente === null) return undefined
  try {
    const lues = JSON.parse(enAttente ?? (await readFile(fiche, 'utf8'))) as AttentesEnregistrees
    return Array.isArray(lues.attentes) ? lues : undefined
  } catch {
    return undefined // jamais écrite, ou coupée par l'arrêt : l'attente repart du flux
  }
}

/** Fiches d'appels morts avec l'app et jamais repris. */
export function purgerLesVieillesFiches(dossier: string, maintenant: number): Promise<void> {
  return ensuite(async () => {
    const enCours = join(dossier, 'en-cours')
    for (const nom of await readdir(enCours).catch(() => [])) {
      const chemin = join(enCours, nom)
      const fiche = await stat(chemin).catch(() => undefined)
      if (fiche && maintenant - fiche.mtimeMs > GARDE_MS) await rm(chemin, { force: true })
    }
  })
}

/** Au-delà du plafond, la moitié la plus récente reste. */
export function noterObservation(
  dossier: string,
  observation: Observation,
  plafond = PLAFOND_OCTETS
): Promise<void> {
  return ensuite(async () => {
    const chemin = join(dossier, 'observations.jsonl')
    await mkdir(dossier, { recursive: true })
    await appendFile(chemin, `${JSON.stringify(observation)}\n`, 'utf8')
    if ((await stat(chemin)).size <= plafond) return
    const recent = (await readFile(chemin)).subarray(-Math.floor(plafond / 2)).toString('utf8')
    await writeFile(`${chemin}.tmp`, recent.slice(recent.indexOf('\n') + 1), 'utf8')
    await rename(`${chemin}.tmp`, chemin)
  })
}
