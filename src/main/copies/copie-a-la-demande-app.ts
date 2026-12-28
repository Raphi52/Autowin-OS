import { access, mkdir, mkdtemp, readFile, rename, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { ensureAutowinAppData } from '../app/app-data'
import { memeCheminSurDisque } from '../fichiers/meme-chemin'
import { isRecord } from '../../shared/is-record'
import {
  ATTENTE_COPIE_CONTROLE_COURT_MS,
  ATTENTE_COPIE_MS,
  NOM_CONF_COPIE_A_LA_DEMANDE,
  NOM_DEMANDE_DE_COPIE,
  NOM_MODULE_COPIE_A_LA_DEMANDE,
  NOM_REPONSE_DE_COPIE,
  VARIABLE_COPIE_A_LA_DEMANDE,
  moduleCopieALaDemande,
  type ReponseDeCopie
} from '../../shared/copie-a-la-demande'

/**
 * LA COPIE À LA DEMANDE, CÔTÉ APP (`shared/copie-a-la-demande.ts` pour le contrôle).
 *
 * Le tour du chat qui part sans copie dans le dépôt partagé INSCRIT ici l'ouverture de sa copie
 * (`inscrireCopieALaDemande`) ; il la retire à la fin du tour. Chaque lancement du CLI de ce tour
 * (`armerCopieALaDemande`, appelé par claude.ts) pose la conf à côté du script du contrôle et guette la
 * demande. Codex, Grok et agy n'ont pas de dossier de réglages par lancement : `armerCopieALaDemandeDuCli`
 * leur en crée un et le désigne à leur contrôle par une variable d'environnement. L'ouverture ne joue qu'UNE fois par tour : un second lancement, ou deux écritures en
 * parallèle, reçoivent la même copie.
 *
 * L'inscription et le guet vivent en mémoire, alors que le CLI survit à un redémarrage de l'app. Une fiche
 * du lancement armé reste donc sur le disque : la reprise du tour (`reprendreCopieALaDemande`) y retrouve
 * où le contrôle attend sa réponse. Sans elle, toute écriture était refusée jusqu'à la fin du tour.
 */

export type OuvrirLaCopie = () => Promise<ReponseDeCopie>

interface Inscription {
  depot: string
  ouvrir: () => Promise<ReponseDeCopie>
  /** La réponse, une fois l'ouverture finie. */
  rendue?: ReponseDeCopie
  salesAuDebut?: readonly string[]
}

/** Ce qu'une autre vie de l'app doit savoir pour répondre au contrôle d'un CLI encore vivant. */
interface FicheDuLancement {
  depot: string
  /** Dossier où le contrôle pose sa demande et attend la réponse. */
  dossier: string
  /** Les chemins déjà modifiés du dossier partagé au début du tour ; absent s'ils n'ont pas pu être lus. */
  salesAuDebut?: readonly string[]
}

const cheminDeLaFiche = (conversationId: string): string =>
  join(ensureAutowinAppData(), 'copies-a-la-demande', `${encodeURIComponent(conversationId)}.json`)

async function lireLaFiche(conversationId: string): Promise<FicheDuLancement | undefined> {
  try {
    const lue: unknown = JSON.parse(await readFile(cheminDeLaFiche(conversationId), 'utf8'))
    if (!isRecord(lue) || typeof lue.depot !== 'string' || typeof lue.dossier !== 'string')
      return undefined
    return {
      depot: lue.depot,
      dossier: lue.dossier,
      ...(Array.isArray(lue.salesAuDebut) ? { salesAuDebut: lue.salesAuDebut.map(String) } : {})
    }
  } catch {
    return undefined
  }
}

/** Retire la fiche de CE lancement ; celle d'un lancement plus récent du même fil reste. */
async function retirerLaFiche(conversationId: string, dossier: string): Promise<void> {
  if ((await lireLaFiche(conversationId))?.dossier !== dossier) return
  await rm(cheminDeLaFiche(conversationId), { force: true }).catch(() => undefined)
}

const inscriptions = new Map<string, Inscription>()

/** Le tour `conversationId` ouvrira sa copie de `depot` à sa première écriture. Rend le retrait. */
export function inscrireCopieALaDemande(
  conversationId: string,
  entree: {
    depot: string
    ouvrir: OuvrirLaCopie
    /** Gardé pour la reprise du tour après un redémarrage. */
    salesAuDebut?: readonly string[]
  }
): () => void {
  let enCours: Promise<ReponseDeCopie> | undefined
  const inscription: Inscription = {
    depot: entree.depot,
    salesAuDebut: entree.salesAuDebut,
    ouvrir: () => {
      enCours ??= entree
        .ouvrir()
        .catch((erreur: unknown): ReponseDeCopie => ({
          ok: false,
          raison: erreur instanceof Error ? erreur.message : String(erreur)
        }))
        .then((reponse) => {
          inscription.rendue = reponse
          return reponse
        })
      return enCours
    }
  }
  inscriptions.set(conversationId, inscription)
  return () => {
    if (inscriptions.get(conversationId) === inscription) inscriptions.delete(conversationId)
  }
}

/** Vrai tant que le tour du fil attend sa première écriture pour ouvrir sa copie. */
export function copieALaDemandeInscrite(conversationId: string | undefined): boolean {
  return Boolean(conversationId && inscriptions.has(conversationId))
}

/** Le fichier est-il là ? Hors du fil de la fenêtre : un disque saturé fait attendre le guet, pas l'app. */
const present = (chemin: string): Promise<boolean> =>
  access(chemin).then(
    () => true,
    () => false
  )

async function ecrireJson(chemin: string, valeur: unknown): Promise<void> {
  const tmp = `${chemin}.${process.pid}.app.tmp`
  await writeFile(tmp, JSON.stringify(valeur), 'utf8')
  try {
    await rename(tmp, chemin)
  } catch (erreur) {
    await unlink(tmp).catch(() => undefined)
    throw erreur
  }
}

/**
 * ARME LA COPIE À LA DEMANDE POUR UN LANCEMENT DU CLI. Ne fait rien (et rend un arrêt vide) si le fil
 * n'a pas d'inscription, ou si le lancement ne travaille pas dans le dépôt partagé inscrit : un agent
 * déjà dans une copie n'a rien à ouvrir. Rend l'arrêt du guet, à appeler à la fin du lancement.
 */
export async function armerCopieALaDemande(entree: {
  /** Dossier des réglages du lancement, où vit le script du contrôle. */
  dossier: string
  conversationId?: string
  /** Dossier de travail du lancement. */
  cwd?: string
  intervalleMs?: number
  /** Attente du contrôle avant de rendre la main ; celle de Claude par défaut. */
  attenteMs?: number
  /** Le module que charge le contrôle fixe de Codex, Grok et agy, à poser à côté de la conf. */
  avecModule?: boolean
}): Promise<() => void> {
  const rien = (): void => undefined
  const inscription = entree.conversationId ? inscriptions.get(entree.conversationId) : undefined
  const { conversationId } = entree
  if (
    !conversationId ||
    !inscription ||
    !entree.cwd ||
    !memeCheminSurDisque(entree.cwd, inscription.depot)
  )
    return rien
  const demande = join(entree.dossier, NOM_DEMANDE_DE_COPIE)
  const reponse = join(entree.dossier, NOM_REPONSE_DE_COPIE)
  try {
    // Copie déjà ouverte par un lancement précédent du même tour : le contrôle la connaît d'emblée.
    if (inscription.rendue) await ecrireJson(reponse, inscription.rendue)
    const module = entree.avecModule
      ? join(entree.dossier, NOM_MODULE_COPIE_A_LA_DEMANDE)
      : undefined
    if (module) await writeFile(module, moduleCopieALaDemande(), 'utf8')
    await ecrireJson(join(entree.dossier, NOM_CONF_COPIE_A_LA_DEMANDE), {
      depot: inscription.depot,
      demande,
      reponse,
      attenteMs: entree.attenteMs ?? ATTENTE_COPIE_MS,
      // Le module sert Codex, Grok et agy, qui ne savent que refuser ; sans lui, c'est le CLI Claude.
      ...(module ? { module } : { redirige: true })
    })
  } catch {
    // Sans conf, le contrôle ne demande rien : le lancement écrit dans le dossier partagé, comme avant.
    return rien
  }
  if (inscription.rendue) return rien
  try {
    const fiche = cheminDeLaFiche(conversationId)
    await mkdir(dirname(fiche), { recursive: true })
    await ecrireJson(fiche, {
      depot: inscription.depot,
      dossier: entree.dossier,
      ...(inscription.salesAuDebut ? { salesAuDebut: inscription.salesAuDebut } : {})
    } satisfies FicheDuLancement)
  } catch (erreur) {
    // Le tour marche sans elle ; seul un redémarrage pendant ce lancement ne retrouverait pas le contrôle.
    console.warn('[copie à la demande] fiche du lancement non écrite :', conversationId, erreur)
  }
  const arreterLeGuet = guetterLaDemande(entree.dossier, inscription, entree.intervalleMs)
  return () => {
    arreterLeGuet()
    void retirerLaFiche(conversationId, entree.dossier)
  }
}

/** Répond à la première écriture vue par le contrôle du lancement de ce dossier. Rend l'arrêt du guet. */
function guetterLaDemande(
  dossier: string,
  inscription: Inscription,
  intervalleMs = 150
): () => void {
  const demande = join(dossier, NOM_DEMANDE_DE_COPIE)
  const reponse = join(dossier, NOM_REPONSE_DE_COPIE)
  // Le guet sert toute demande restée sans réponse : une réponse qui n'a pas pu s'écrire est retentée
  // à la demande suivante, et l'ouverture, elle, ne rejoue pas (`ouvrir` rend la même promesse).
  let occupe = false
  let arrete = false
  const guetter = async (): Promise<void> => {
    if ((await present(reponse)) || !(await present(demande))) return
    // Le lancement a pu finir pendant l'attente du disque : plus personne ne lira la réponse.
    if (arrete) return
    await ecrireJson(reponse, await inscription.ouvrir())
  }
  const guet = setInterval(() => {
    if (occupe) return
    occupe = true
    void guetter()
      .catch(() => undefined)
      .finally(() => {
        occupe = false
      })
  }, intervalleMs)
  guet.unref?.()
  return () => {
    arrete = true
    clearInterval(guet)
  }
}

/**
 * REPREND LE GUET D'UN CLI QUI A SURVÉCU AU REDÉMARRAGE DE L'APP. Une demande restée sans réponse est servie
 * aussitôt. Ne fait rien si ce fil n'avait pas de lancement armé, si son dossier est parti, ou si un tour
 * plus récent s'est inscrit. Rend l'arrêt du guet, à appeler à la fin du CLI.
 */
export async function reprendreCopieALaDemande(entree: {
  conversationId: string
  ouvrir: (depot: string, salesAuDebut?: readonly string[]) => Promise<ReponseDeCopie>
  intervalleMs?: number
}): Promise<() => void> {
  const rien = (): void => undefined
  const { conversationId } = entree
  const fiche = await lireLaFiche(conversationId)
  if (!fiche || inscriptions.has(conversationId)) return rien
  if (!(await present(join(fiche.dossier, NOM_CONF_COPIE_A_LA_DEMANDE)))) {
    await retirerLaFiche(conversationId, fiche.dossier)
    return rien
  }
  // Pendant ces lectures, un tour a pu s'inscrire : il garde la main.
  if (inscriptions.has(conversationId)) return rien
  const desinscrire = inscrireCopieALaDemande(conversationId, {
    depot: fiche.depot,
    ouvrir: () => entree.ouvrir(fiche.depot, fiche.salesAuDebut)
  })
  const inscription = inscriptions.get(conversationId) as Inscription
  const arreterLeGuet = guetterLaDemande(fiche.dossier, inscription, entree.intervalleMs)
  return () => {
    arreterLeGuet()
    desinscrire()
    void retirerLaFiche(conversationId, fiche.dossier)
  }
}

/**
 * ARME LA COPIE À LA DEMANDE POUR UN LANCEMENT DE CODEX, GROK OU AGY. Leur contrôle avant outil est
 * un script fixe du dépôt (`scripts/garde-ecriture-hors-copie.mjs`) : il trouve la conf par la
 * variable rendue ici, à poser dans l'environnement du SEUL processus lancé. Sans inscription pour ce
 * fil, ou hors du dépôt partagé inscrit : aucune variable, aucun dossier, et le contrôle ne fait rien.
 * `arreter` coupe le guet et retire le dossier ; à appeler à la fin du lancement.
 */
export async function armerCopieALaDemandeDuCli(entree: {
  conversationId?: string
  cwd?: string
  /** Le CLI laisse-t-il son contrôle attendre l'ouverture entière (agy), ou le coupe-t-il avant ? */
  attenteLongue?: boolean
  intervalleMs?: number
}): Promise<{ env: Record<string, string>; arreter: () => void }> {
  const rien = { env: {}, arreter: (): void => undefined }
  if (!copieALaDemandeInscrite(entree.conversationId)) return rien
  let dossier: string
  try {
    dossier = await mkdtemp(join(tmpdir(), 'autowin-copie-a-la-demande-'))
  } catch {
    return rien
  }
  const retirer = (): void => {
    void rm(dossier, { recursive: true, force: true }).catch(() => undefined)
  }
  const arreterLeGuet = await armerCopieALaDemande({
    dossier,
    conversationId: entree.conversationId,
    cwd: entree.cwd,
    intervalleMs: entree.intervalleMs,
    attenteMs: entree.attenteLongue ? ATTENTE_COPIE_MS : ATTENTE_COPIE_CONTROLE_COURT_MS,
    avecModule: true
  })
  const conf = join(dossier, NOM_CONF_COPIE_A_LA_DEMANDE)
  // Pas de conf : le lancement ne travaille pas dans le dépôt partagé, ou elle n'a pas pu s'écrire.
  if (!(await present(conf))) {
    arreterLeGuet()
    retirer()
    return rien
  }
  return {
    env: { [VARIABLE_COPIE_A_LA_DEMANDE]: conf },
    arreter: () => {
      arreterLeGuet()
      retirer()
    }
  }
}
