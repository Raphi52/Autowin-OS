import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { FICHIER_DU_PROJET, ficheInitiale } from '../../shared/fiche-projet'
import { estDansLesDonneesDeLApp } from '../../shared/copie-du-fil'
import { supprimerArbreAsync } from '../fichiers/fs-supprimer'
import { formeDuChemin } from '../fichiers/meme-chemin'
import { racineGitSurDisque } from '../git/depot-git'
import { creerHistoriqueLocal } from '../git/historique-local'

/**
 * LA NAISSANCE D'UN PROJET : une idée écrite dans un fil sans projet reçoit son dossier, sa fiche
 * `PROJET.md` et son historique local. Tout ou rien : un échec retire le dossier que CET appel a créé,
 * et un dossier déjà là n'est jamais réutilisé, même vide.
 */
export interface ProjetNe {
  conversationId: string
  /** Le nom lu par l'utilisateur ; celui du dossier en est la forme sans accent ni espace. */
  nom: string
  dossier: string
  idee: string
  /** Faux quand l'utilisateur a refusé tout commit dans ce fil. */
  historique: boolean
}

const ecouteurs = new Set<(projet: ProjetNe) => void>()

/** Appelé une fois le projet créé ET le fil rattaché. Rend le retrait de l'écoute. */
export function surNaissanceDeProjet(ecouteur: (projet: ProjetNe) => void): () => void {
  ecouteurs.add(ecouteur)
  return () => {
    ecouteurs.delete(ecouteur)
  }
}

const LONGUEUR_MAX_DU_NOM = 60
const LONGUEUR_MAX_DU_DOSSIER = 40
const SUFFIXE_MAX = 99
/** Windows refuse ces noms, quelle que soit la casse. */
const NOM_RESERVE = /^(?:con|prn|aux|nul|com\d|lpt\d)$/

/** Lettres simples et tirets : des outils de construction cassent sur un espace ou un accent. */
export function nomDeDossierDuProjet(nom: string): string {
  const propre = nom
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/œ/g, 'oe')
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, LONGUEUR_MAX_DU_DOSSIER)
    .replace(/^-+|-+$/g, '')
  return !propre || NOM_RESERVE.test(propre) ? `projet${propre ? `-${propre}` : ''}` : propre
}

function estSous(chemin: string, parent: string): boolean {
  const reste = relative(formeDuChemin(parent), formeDuChemin(chemin))
  return reste === '' || (!reste.startsWith('..') && !isAbsolute(reste))
}

/** Le dossier parent, remonté hors de tout dépôt : un projet n'en contient jamais un autre. */
function aCoteDe(projet: string): string | undefined {
  let parent = dirname(resolve(projet))
  for (;;) {
    const depot = racineGitSurDisque(parent)
    if (!depot) return parent
    if (dirname(depot) === depot) return undefined
    parent = dirname(depot)
  }
}

/** Où ranger le projet, par ordre de préférence : à côté des projets récents, sinon dans Documents. */
export function emplacementsPossibles(entree: {
  /** Du plus récent au plus ancien. */
  projetsRecents: readonly string[]
  /** Dossiers sous lesquels rien ne naît (celui d'Autowin, les dossiers temporaires). */
  interdits?: readonly string[]
  maison?: string
}): string[] {
  const maison = entree.maison ?? homedir()
  const permis = (chemin: string): boolean =>
    !estDansLesDonneesDeLApp(chemin) &&
    !(entree.interdits ?? []).some((interdit) => estSous(chemin, interdit))
  const voisins = entree.projetsRecents
    .filter((projet) => isAbsolute(projet) && permis(dirname(projet)))
    .map(aCoteDe)
  const replis = [join(maison, 'Documents'), maison].filter((d) => !racineGitSurDisque(d))
  const vus = new Set<string>()
  return [...voisins, ...replis].filter((chemin): chemin is string => {
    if (!chemin || !permis(chemin) || vus.has(formeDuChemin(chemin))) return false
    vus.add(formeDuChemin(chemin))
    return true
  })
}

/** `mkdir` non récursif : il refuse un nom pris, donc deux créations simultanées n'ont jamais le même. */
async function reserverUnDossier(emplacements: readonly string[], nom: string): Promise<string> {
  let cause = 'aucun emplacement hors d’un projet existant'
  for (const parent of emplacements) {
    for (let rang = 1; rang <= SUFFIXE_MAX; rang++) {
      const dossier = join(parent, rang === 1 ? nom : `${nom}-${rang}`)
      try {
        await mkdir(dossier)
        return dossier
      } catch (erreur) {
        cause = erreur instanceof Error ? erreur.message : String(erreur)
        // Parent disparu ou interdit d'écriture : l'emplacement suivant, pas le suffixe suivant.
        if ((erreur as NodeJS.ErrnoException).code !== 'EEXIST') break
      }
    }
  }
  throw new Error(`Aucun dossier n’a pu être créé pour ce projet : ${cause}`)
}

export async function faireNaitreLeProjet(entree: {
  conversationId: string
  nom: string
  idee: string
  emplacements: readonly string[]
  /** Rattache le fil au dossier ; une erreur ici annule la naissance. */
  rattacher: (dossier: string) => void
  sansHistorique?: boolean
  creerHistorique?: (dossier: string) => Promise<unknown>
}): Promise<ProjetNe> {
  const nom = entree.nom.replace(/\s+/g, ' ').trim().slice(0, LONGUEUR_MAX_DU_NOM).trim()
  if (!nom) throw new Error('Il faut un nom court pour créer le projet.')
  const horsDepot = entree.emplacements.filter((parent) => !racineGitSurDisque(parent))
  const dossier = await reserverUnDossier(horsDepot, nomDeDossierDuProjet(nom))
  try {
    await writeFile(join(dossier, FICHIER_DU_PROJET), ficheInitiale(entree.idee, nom), 'utf8')
    if (!entree.sansHistorique) await (entree.creerHistorique ?? creerHistoriqueLocal)(dossier)
    entree.rattacher(dossier)
  } catch (erreur) {
    const cause = erreur instanceof Error ? erreur.message : String(erreur)
    const reste = await supprimerArbreAsync(dossier).then(
      () => 'Rien n’est resté sur le disque.',
      (e: Error) => `Le dossier commencé ${dossier} n’a pas pu être retiré : ${e.message}`
    )
    throw new Error(`Le projet « ${nom} » n’a pas pu être créé : ${cause} ${reste}`)
  }
  return {
    conversationId: entree.conversationId,
    nom,
    dossier,
    idee: entree.idee,
    historique: !entree.sansHistorique
  }
}

/** Après l'annonce. Un écouteur en panne ne défait pas un projet déjà là. */
export function annoncerLaNaissance(projet: ProjetNe): void {
  for (const ecouteur of ecouteurs) {
    try {
      ecouteur(projet)
    } catch (erreur) {
      console.warn('[naissance du projet] un écouteur a échoué :', projet.dossier, erreur)
    }
  }
}

/** La seule phrase que l'utilisateur lit : le nom, l'endroit, la suite. */
export function phraseDeNaissance({ nom, dossier }: ProjetNe): string {
  return `🌱 Ton projet « ${nom} » est créé, rangé dans ${dossier} ; la suite : quelques questions simples pour préciser ton idée, avant de construire.`
}
