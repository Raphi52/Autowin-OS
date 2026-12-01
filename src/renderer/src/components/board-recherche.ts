/**
 * L'ONGLET RECHERCHE DU BOARD (2026-12-01).
 *
 * Demande : « dans le board il me faut un onglet recherche pour pouvoir chercher des demandes sur un
 * sujet ». La rivière ne montre que quelques semaines et des post-it réduits à leur titre : retrouver
 * « tout ce qu'on a demandé sur le coffre » obligeait à la remonter jour par jour. Ici, une recherche
 * par MOTS-CLÉS sur le texte entier des demandes, sans appel de modèle ni au processus principal : la
 * carte affichée contient déjà tout.
 *
 * Règles, lisibles par l'utilisateur sans les connaître : majuscules et accents ignorés ; un post-it
 * est trouvé quand CHAQUE mot apparaît quelque part dans lui (titre, texte d'une de ses demandes,
 * constat, projet, demandeur, task liée) — un sujet se dit en plusieurs mots qui ne tiennent pas
 * forcément dans la même demande. Les plus récents d'abord, comme la rivière se lit.
 */
import type { DemandeDeLaCarte, StatutDemande } from '../../../shared/carte-des-besoins'
import { tachesDuBoard, type TacheDuBoard } from '../../../shared/taches-du-board'
import { manuelValable, type EtageDeLaRiviere, type EtatManuel } from './carte-riviere'

type Projets = Parameters<typeof tachesDuBoard>[0]

/** Un passage du texte d'une demande, le mot cherché en vue. */
export interface DemandeTrouvee {
  demande: DemandeDeLaCarte
  extrait: string
}

export interface ResultatDeRecherche {
  tache: TacheDuBoard
  /** L'étage où la rivière pose ce post-it : celui du collègue, l'état posé à la main, sinon la preuve. */
  etage: EtageDeLaRiviere
  /** Ses demandes qui contiennent au moins un mot, la plus récente d'abord. */
  demandes: DemandeTrouvee[]
}

/** Un morceau de texte, marqué quand il est l'un des mots cherchés. */
export interface Segment {
  texte: string
  trouve: boolean
}

/** Moins de deux caractères au total : presque tout correspondrait, la liste ne dirait rien. */
export const LONGUEUR_MIN = 2

/** Caractères gardés avant le premier mot trouvé dans un extrait, puis après lui. */
const AVANT = 50
const APRES = 160

const DIACRITIQUES = /\p{M}/gu

/** Minuscules sans accents : « Coffre », « coffré » et « COFFRE » se valent. */
export function normaliser(texte: string): string {
  return texte.normalize('NFD').replace(DIACRITIQUES, '').toLowerCase()
}

/** Les mots de la saisie, normalisés et sans doublon ; vide si elle est trop courte pour chercher. */
export function motsDeLaRecherche(saisie: string): string[] {
  if (saisie.trim().length < LONGUEUR_MIN) return []
  return [...new Set(normaliser(saisie).split(/\s+/u).filter(Boolean))]
}

/** Ce que la demande dit ELLE-MÊME : seul ce texte la fait lister sous son post-it. */
function ceQueDitLaDemande(d: DemandeDeLaCarte): string {
  return [
    d.titre,
    d.texte,
    d.constat,
    ...(d.workItems ?? []).flatMap((w) => [w.id, w.titre]),
    ...(d.collegue?.taches ?? []).flatMap((w) => [w.id, w.titre])
  ]
    .filter(Boolean)
    .join('\n')
}

/**
 * Ce qui entoure la demande, commun à tout son fil : il fait trouver le post-it, jamais lister une
 * demande — sinon chaque demande d'un fil dont le titre contient le mot sortait, même « test ».
 */
function autourDeLaDemande(d: DemandeDeLaCarte): string {
  return [d.conversationTitre, d.demandeur?.nom, d.collegue?.nom].filter(Boolean).join('\n')
}

/**
 * Le texte normalisé, et pour chacun de ses caractères l'indice du caractère d'origine : un accent
 * retiré peut changer la longueur, le surlignage doit pourtant tomber sur le texte affiché.
 */
function carteNormalisee(texte: string): { norme: string; origine: number[] } {
  let norme = ''
  const origine: number[] = []
  for (let i = 0; i < texte.length;) {
    const car = String.fromCodePoint(texte.codePointAt(i) ?? 0)
    const n = normaliser(car)
    norme += n
    for (let k = 0; k < n.length; k += 1) origine.push(i)
    i += car.length
  }
  return { norme, origine }
}

/** Le texte découpé en morceaux, chaque occurrence d'un mot cherché marquée `trouve`. */
export function segmentsSurlignes(texte: string, mots: readonly string[]): Segment[] {
  if (!texte) return []
  if (mots.length === 0) return [{ texte, trouve: false }]
  const { norme, origine } = carteNormalisee(texte)
  // Les plages trouvées, en indices du texte d'origine, puis fusionnées quand elles se touchent.
  const plages: [number, number][] = []
  for (const mot of mots) {
    for (let p = norme.indexOf(mot); p !== -1; p = norme.indexOf(mot, p + mot.length)) {
      const dernier = origine[p + mot.length - 1]
      const fin = dernier + String.fromCodePoint(texte.codePointAt(dernier) ?? 0).length
      plages.push([origine[p], fin])
    }
  }
  plages.sort((a, b) => a[0] - b[0])
  const fusionnees: [number, number][] = []
  for (const plage of plages) {
    const precedente = fusionnees[fusionnees.length - 1]
    if (precedente && plage[0] <= precedente[1]) precedente[1] = Math.max(precedente[1], plage[1])
    else fusionnees.push([...plage])
  }
  const segments: Segment[] = []
  let curseur = 0
  for (const [debut, fin] of fusionnees) {
    if (debut > curseur) segments.push({ texte: texte.slice(curseur, debut), trouve: false })
    segments.push({ texte: texte.slice(debut, fin), trouve: true })
    curseur = fin
  }
  if (curseur < texte.length) segments.push({ texte: texte.slice(curseur), trouve: false })
  return segments
}

/**
 * Le passage de la demande autour du premier mot trouvé, sur une ligne : une demande de vingt lignes
 * ne doit pas noyer la liste. Sans mot dans son texte (trouvée par son constat ou sa task), le début.
 */
export function extraitDe(d: DemandeDeLaCarte, mots: readonly string[]): string {
  const texte = (d.texte ?? d.titre).replace(/\s+/gu, ' ').trim()
  const { norme, origine } = carteNormalisee(texte)
  const positions = mots.map((m) => norme.indexOf(m)).filter((p) => p !== -1)
  const premier = positions.length ? origine[Math.min(...positions)] : 0
  const debut = Math.max(0, premier - AVANT)
  const fin = Math.min(texte.length, premier + APRES)
  return `${debut > 0 ? '…' : ''}${texte.slice(debut, fin).trim()}${fin < texte.length ? '…' : ''}`
}

/** Le même étage que `riviereDe` : Board du collègue, puis état posé à la main encore valable, puis preuve. */
function etageDuPostIt(
  tache: TacheDuBoard,
  manuels: Readonly<Record<string, EtatManuel>>
): EtageDeLaRiviere {
  const etatPreuve: StatutDemande = tache.derniere.statut
  const collegue = tache.derniere.collegue
  if (collegue) return collegue.etage
  const instant = tache.derniereActivite
  const manuel =
    instant === undefined ? undefined : manuelValable(manuels[tache.cle], instant, etatPreuve)
  return manuel?.etage ?? etatPreuve
}

/**
 * Les post-it de la carte qui parlent du sujet saisi, les plus récemment actifs d'abord. Une saisie
 * trop courte ne rend rien : la vue invite alors à taper un mot.
 */
export function rechercherDansLeBoard(
  projets: Projets,
  saisie: string,
  manuels: Readonly<Record<string, EtatManuel>> = {}
): ResultatDeRecherche[] {
  const mots = motsDeLaRecherche(saisie)
  if (mots.length === 0) return []
  const resultats: ResultatDeRecherche[] = []
  for (const tache of tachesDuBoard(projets)) {
    const textes = tache.demandes.map((d) => normaliser(ceQueDitLaDemande(d)))
    const autour = [tache.titre, tache.projet.libelle, ...tache.demandes.map(autourDeLaDemande)]
    const toutLePostIt = [normaliser(autour.join('\n')), ...textes].join('\n')
    if (!mots.every((m) => toutLePostIt.includes(m))) continue
    const demandes = tache.demandes
      .filter((_, i) => mots.some((m) => textes[i].includes(m)))
      .reverse()
      .map((demande) => ({ demande, extrait: extraitDe(demande, mots) }))
    resultats.push({ tache, etage: etageDuPostIt(tache, manuels), demandes })
  }
  // Sans date, un post-it passe après les datés ; entre eux, le tri stable garde l'ordre d'origine.
  const quand = (r: ResultatDeRecherche): number =>
    r.tache.derniereActivite ?? Number.NEGATIVE_INFINITY
  return resultats.sort((a, b) => (quand(a) === quand(b) ? 0 : quand(b) - quand(a)))
}
