/**
 * LA FICHE D'UN PROJET : le format unique de `PROJET.md`, à sa racine, qui porte ce qui a été décidé.
 * L'utilisateur la lit et la retouche à la main : la lecture accepte tout, et l'écriture d'une preuve ne
 * change que sa ligne. Sans accès disque.
 */
import { replier, replierComplet } from './mots'

export const FICHIER_DU_PROJET = 'PROJET.md'

/** Les sections, dans l'ordre du document. */
export const TITRES_DE_LA_FICHE = {
  idee: 'L’idée',
  pourQui: 'Pour qui',
  usage: 'L’usage',
  exclu: 'Exclu',
  promesses: 'Réussi quand',
  allure: 'L’allure',
  essai: 'Pour l’essayer',
  decisions: 'Décisions'
} as const

export type SectionDeLaFiche = keyof typeof TITRES_DE_LA_FICHE

const SECTIONS = Object.keys(TITRES_DE_LA_FICHE) as SectionDeLaFiche[]

export type EtatDePromesse = 'a-faire' | 'prouve' | 'a-essayer'

export const ETATS_DE_PROMESSE: Readonly<Record<EtatDePromesse, string>> = {
  'a-faire': 'à faire',
  prouve: 'prouvé',
  'a-essayer': 'à essayer par toi'
}

/** Ce qu'on écrit quand l'utilisateur a laissé décider. */
export const CHOISI_POUR_TOI = 'choisi pour toi'

/** Une section qui attend sa réponse : lue comme vide. */
export const A_PRECISER = '_À préciser_'

export interface PromesseDuProjet {
  /** R1, R2… Une promesse écrite sans numéro reçoit le premier libre. */
  id: string
  texte: string
  /** Un geste et le résultat qu'on voit. Faux pour « c'est beau ». */
  observable: boolean
  /** « prouvé » écrit sans preuve se lit « à faire ». */
  etat: EtatDePromesse
  preuve: string
}

export interface DecisionDuProjet {
  /** Telle qu'écrite ; vide si la ligne n'en porte pas. */
  date: string
  choix: string
  choisiPourToi: boolean
}

export interface FicheDuProjet {
  nom: string
  idee: string
  pourQui: string
  usage: string
  exclu: string
  promesses: PromesseDuProjet[]
  allure: { direction: string; image: string; sansEcran: boolean }
  essai: { commande: string; adresse: string; fichier: string }
  decisions: DecisionDuProjet[]
  /** Les sections absentes ou encore vides. */
  manque: SectionDeLaFiche[]
}

export interface ManquePourConstruire {
  quoi: 'pourQui' | 'usage' | 'exclu' | 'promesses' | 'promesse-vague'
  /** La promesse visée, pour `promesse-vague`. */
  id?: string
  texte: string
}

export const PROMESSES_MINIMUM = 3

const uneLigne = (texte: string): string => texte.replace(/\s+/g, ' ').trim()

export function ficheInitiale(idee: string, nom: string): string {
  // En citation : un « # » ou un « Pour qui : » dans les mots de l'utilisateur n'ouvre pas de section.
  const mots = idee.trim()
    ? idee
        .trim()
        .split(/\r?\n/)
        .map((ligne) => `> ${ligne}`.trimEnd())
        .join('\n')
    : A_PRECISER
  return [
    `# ${uneLigne(nom) || 'Mon projet'}`,
    ...SECTIONS.map((s) => `## ${TITRES_DE_LA_FICHE[s]}\n\n${s === 'idee' ? mots : A_PRECISER}`)
  ]
    .join('\n\n')
    .concat('\n')
}

// ── Lecture ──────────────────────────────────────────────────────────────────────────────────────

/** Les titres qu'une main écrit à la place des nôtres, repliés. */
const AUTRES_TITRES: Readonly<Record<SectionDeLaFiche, readonly string[]>> = {
  idee: ['idee', 'mon idee', 'the idea', 'idea'],
  pourQui: ['pour quel public', 'public', 'who it is for', 'for whom'],
  usage: ['usage', 'usages', 'a quoi ca sert'],
  exclu: ['exclus', 'hors perimetre', 'ce qui est exclu', 'out of scope'],
  promesses: ['c est reussi quand', 'promesses', 'criteres de reussite', 'done when'],
  allure: ['allure', 'apparence', 'look'],
  essai: ['essayer', 'comment l essayer', 'how to try it'],
  decisions: ['decision', 'choix']
}

const cleDeTitre = (titre: string): string =>
  replierComplet(titre)
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/^\s*\d+ /, '')
    .trim()

const SECTION_PAR_TITRE = new Map(
  SECTIONS.flatMap((s) =>
    [TITRES_DE_LA_FICHE[s], ...AUTRES_TITRES[s]].map((titre) => [cleDeTitre(titre), s] as const)
  )
)

/** Une ligne du document, à partir de la colonne où commence son contenu. */
interface Ligne {
  numero: number
  debut: number
  texte: string
}

interface Decoupe {
  nom: string
  sections: Record<SectionDeLaFiche, Ligne[]>
}

function decouper(texte: string): Decoupe {
  const sections = Object.fromEntries(
    SECTIONS.map((s) => [s, [] as Ligne[]])
  ) as Decoupe['sections']
  const preambule: Ligne[] = []
  const aDesSousTitres = /^\s{0,3}##+\s/m.test(texte)
  let nom = ''
  let section: SectionDeLaFiche | undefined
  let niveau = 0
  let dansDuCode = false
  let avantTout = true

  texte.split('\n').forEach((brute, numero) => {
    const ligne = brute.trimEnd()
    if (/^\s*(```|~~~)/.test(ligne)) dansDuCode = !dansDuCode
    const titre = dansDuCode ? null : /^\s{0,3}(#{1,6})\s+(.*?)(?<![\s#])[\s#]*$/.exec(ligne)
    if (titre) {
      const connue = SECTION_PAR_TITRE.get(cleDeTitre(titre[2]))
      if (titre[1].length === 1 && !nom && (!connue || (avantTout && aDesSousTitres))) {
        nom = titre[2].trim()
      } else if (connue) {
        section = connue
        niveau = titre[1].length
      } else if (!niveau || titre[1].length <= niveau) {
        section = undefined
        niveau = 0
        avantTout = false
      }
      if (connue) avantTout = false
      return
    }
    // « Pour qui : les parents », sans titre. Dans une vraie section, c'est du texte.
    const etiquette =
      dansDuCode || niveau
        ? null
        : /^(\s*(?:\*\*|__)?([^:>*_]{3,40})\s*(?:\*\*|__)?\s*:(?:\*\*|__)?\s*)/.exec(ligne)
    const nommee = etiquette && SECTION_PAR_TITRE.get(cleDeTitre(etiquette[2]))
    const debut = nommee ? etiquette[1].length : 0
    if (nommee) section = nommee
    if (section) sections[section].push({ numero, debut, texte: ligne.slice(debut) })
    else if (avantTout) preambule.push({ numero, debut, texte: ligne })
  })
  // Écrit d'une traite, sans titre : ce qui ouvre le document est l'idée.
  if (!contenu(sections.idee)) sections.idee = preambule
  return { nom, sections }
}

const sansMarque = (texte: string): string =>
  texte.replace(/^\s*(?:[-*+•]|\d+[.)])(?:\s+|$)/, '').replace(/^[_*\s]+|(?<![_*\s])[_*\s]+$/g, '')

const estVide = (texte: string): boolean =>
  /^(?:\(?a (?:preciser|completer|definir|decider)\b.{0,3}|todo|tbd|\?+|\.{3}|…|-)?$/.test(
    replier(sansMarque(texte))
  )

const contenu = (lignes: readonly Ligne[]): string =>
  lignes
    .map((l) => l.texte.replace(/^\s*>\s?/, ''))
    .filter((texte) => !texte.trim() || !estVide(texte))
    .join('\n')
    .trim()

/** Groupes : marge et puce, case, numéro entier, son chiffre, séparateur, état, séparateur, reste. */
const LIGNE_DE_PROMESSE =
  /^(\s*(?:(?:[-*+•]|\d+[.)])\s+)?)(\[[ xX]\]\s+)?((?:\*\*|__)R(\d+)\s*[.:)]?(?:\*\*|__)|R(\d+)(?!\w))?(\s*[:.)–—-]?\s*)([([]\s*(?:[àa] faire|prouv[ée]e?|[àa] essayer[^)\]]*)\s*[)\]])?(\s*[:.–—-]?\s*)(.*)$/is
// Sans ces regards en arrière, une longue suite d'espaces se relit depuis chacun d'eux : 12 s mesurées.
const ETAT_EN_FIN =
  /(?<!\s)\s*([([]\s*(?:[àa] faire|prouv[ée]e?|[àa] essayer[^)\]]*)\s*[)\]])\s*\.?$/i
const PREUVE = /((?<!\s)\s+[—–-]+\s*preuve\s*:\s*)(.*)$/is
const PUCE = /^\s*(?:[-*+•]|\d+[.)])\s+/
const FLECHE = /(?<!\s)\s*(?:→|⇒|[-=]+>)\s*/

interface PromesseLue extends PromesseDuProjet {
  ligne: Ligne
  /** Le numéro est écrit sur la ligne, et n'y répète pas celui d'une autre. */
  numeroEcrit: boolean
  /** Sa dernière ligne, quand elle se poursuit. */
  fin: number
}

const etatEcrit = (marque: string): EtatDePromesse => {
  const mot = replier(marque)
    .replace(/[^a-z ]/g, '')
    .trim()
  return mot.startsWith('prouv') ? 'prouve' : mot.startsWith('a essayer') ? 'a-essayer' : 'a-faire'
}

function lirePromesses(lignes: readonly Ligne[]): PromesseLue[] {
  const groupes: { ligne: Ligne; suite: string[]; marge: number; fin: number }[] = []
  const poursuivre = (groupe: (typeof groupes)[number], { texte, numero }: Ligne): void => {
    groupe.suite.push(texte)
    groupe.fin = numero
  }
  let colle = false
  for (const ligne of lignes) {
    const marge = /^\s*/.exec(ligne.texte)![0].length
    const dernier = groupes.at(-1)
    const numerotee = /^\s*(?:\*\*|__)?R\d+(?!\w)/i.test(ligne.texte)
    if (!ligne.texte.trim()) colle = false
    else if (dernier && marge > dernier.marge && !numerotee) poursuivre(dernier, ligne)
    else if (PUCE.test(ligne.texte) || numerotee || (!colle && FLECHE.test(ligne.texte))) {
      if (estVide(ligne.texte)) continue
      groupes.push({ ligne, suite: [], marge, fin: ligne.numero })
      colle = true
    } else if (dernier && colle) poursuivre(dernier, ligne)
  }

  const ecrits = groupes.map(({ ligne }) => {
    const m = LIGNE_DE_PROMESSE.exec(ligne.texte)!
    const chiffre = m[4] ?? m[5]
    return chiffre === undefined ? undefined : `R${Number(chiffre)}`
  })
  const pris = new Set(ecrits.filter((id) => id !== undefined))
  const vus = new Set<string>()
  let libre = 1

  return groupes.map(({ ligne, suite, fin }, i) => {
    const ecrit = ecrits[i]
    const numeroEcrit = ecrit !== undefined && !vus.has(ecrit)
    while (!numeroEcrit && pris.has(`R${libre}`)) libre++
    const id = numeroEcrit ? ecrit : `R${libre}`
    vus.add(id)
    pris.add(id)

    const m = LIGNE_DE_PROMESSE.exec(ligne.texte)!
    const preuveEcrite = PREUVE.exec(m[9])
    let texte = preuveEcrite ? m[9].slice(0, preuveEcrite.index) : m[9]
    let preuve = preuveEcrite?.[2].trim() ?? ''
    const enFin = m[7] ? null : ETAT_EN_FIN.exec(texte)
    if (enFin) texte = texte.slice(0, enFin.index)
    for (const morceau of suite) {
      const propre = sansMarque(morceau)
      const ailleurs = /^preuve\s*:\s*(.*)$/i.exec(propre)
      if (ailleurs) preuve ||= ailleurs[1].trim()
      else texte += ` ${propre}`
    }
    texte = uneLigne(texte)
    const marque = m[7] ?? enFin?.[1]
    const annonce = marque ? etatEcrit(marque) : /x/i.test(m[2] ?? '') ? 'prouve' : 'a-faire'
    return {
      id,
      texte,
      observable: estObservable(texte),
      etat: annonce === 'prouve' && !preuve ? 'a-faire' : annonce,
      preuve,
      ligne,
      numeroEcrit,
      fin
    }
  })
}

/** Ce qui ne dit rien qu'on puisse voir : mots de liaison, noms passe-partout, compliments. */
const MOTS_CREUX = new Set(
  (
    'quand lorsque lorsqu si des when if content contents satisfait satisfaits a ai as au aux avec bien c ca ce ces cela cet cette d dans de des du elle elles en est et etre fait il ils j je ' +
    'l la le les leur leurs lui m ma me mes mon n ne nos notre nous on ou par pas pour qu que qui s sa se ses ' +
    'son sont sur t ta te tes toi ton tous tout toute toutes tres trop tu un une utilisateur utilisateurs utiliser ' +
    'utilisation user vos votre vous y plus moins comme faut doit soit reste rend ' +
    'app appli application interface logiciel outil page projet site jeu ecran chose experience design ' +
    'agreable attrayant attractif beau beaux belle belles bon bonne chouette clair claire correct correctement ' +
    'efficace elegant ergonomique facile facilement fiable fluide fonctionne fonctionnel fonctionnelle fonctionnent ' +
    'fonctionner genial intuitif intuitive joli jolie marche marchent marcher moderne naturel nickel parfait ' +
    'parfaitement performant plait pratique pro professionnel propre qualite rapide rapidement robuste simple ' +
    'simplement solide stable super top utile vite the is it works good nice fast easy great beautiful'
  ).split(' ')
)

const ditQuelqueChose = (texte: string): boolean =>
  replierComplet(texte)
    .split(/[^a-z0-9]+/)
    .some((mot) => mot && !MOTS_CREUX.has(mot))

function estObservable(texte: string): boolean {
  const coupures = [
    FLECHE,
    /^(?:quand|lorsque|lorsqu|si|dès que|when|if)\b[^,]*(,)/i,
    /,?\s+(?:et|alors|puis|and|then)\s+|\s+:\s+/i
  ]
  for (const coupure of coupures) {
    const m = coupure.exec(texte)
    if (!m) continue
    const fin = m.index + m[0].length
    return (
      ditQuelqueChose(texte.slice(0, m[1] ? fin : m.index)) && ditQuelqueChose(texte.slice(fin))
    )
  }
  return false
}

const sansHabillage = (texte: string): string => texte.replace(/^[`<\s]+|(?<![`>\s])[`>\s]+$/g, '')

const champ = (texte: string, nom: RegExp): string => {
  for (const ligne of texte.split('\n')) {
    const m = /^([^:]{2,30}?)\s*:\s*(.+)$/.exec(sansMarque(ligne).replace(/\*\*/g, ''))
    if (m && nom.test(replier(m[1])) && !estVide(m[2])) return sansHabillage(m[2])
  }
  return ''
}

function lireAllure(texte: string): FicheDuProjet['allure'] {
  const sansEcran = /\bsans (?:ecran|interface)\b/.test(replier(texte))
  const image =
    /!\[[^\]]*\]\(([^)]+)\)/.exec(texte)?.[1].trim() ||
    champ(texte, /^(?:image|maquette)/) ||
    /(?<![^\s`"'()<>])[^\s`"'()<>]+\.(?:png|jpe?g|webp|svg|gif)\b/i.exec(texte)?.[0] ||
    ''
  const libre = texte
    .split('\n')
    .filter((l) => !/^(?:image|maquette)[^:]*:/.test(replier(sansMarque(l))) && !/!\[/.test(l))
    .join('\n')
    .trim()
  return { direction: champ(texte, /^direction/) || libre, image, sansEcran }
}

function lireEssai(texte: string): FicheDuProjet['essai'] {
  const fichierNu = /^[^\s]+\.(?:html?|exe|pdf|bat|docx?|xlsx?|py)$/i
  const extraits = [
    ...[...texte.matchAll(/(?:```|~~~)[^\n]*\n([\s\S]*?)(?:```|~~~)/g)].map((m) =>
      m[1]
        .split('\n')
        .filter((l) => l.trim() && !l.trim().startsWith('#'))
        .join('\n')
    ),
    ...[...texte.matchAll(/(?<!`)`([^`\n]+)`(?!`)/g)].map((m) => m[1])
  ].map((e) => e.trim())
  const adresse = /https?:\/\/[^\s`)>\]]+|\blocalhost:\d+[^\s`)>\]]*/i
  return {
    commande:
      champ(texte, /^(?:demarrage|commande|lancer|demarrer)/) ||
      extraits.find((e) => e && !fichierNu.test(e) && !/^(?:https?:|localhost)/i.test(e)) ||
      '',
    adresse: (adresse.exec(texte)?.[0] ?? '').replace(/[.,;]+$/, ''),
    fichier: champ(texte, /^(?:fichier|ouvrir)/) || extraits.find((e) => fichierNu.test(e)) || ''
  }
}

function lireDecisions(texte: string): DecisionDuProjet[] {
  return texte
    .split('\n')
    .map(sansMarque)
    .filter(Boolean)
    .map((ligne) => {
      const date = /^(\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})[*_]*\s*[:–—-]?\s*/.exec(ligne)
      const pourToi = /(?<!\s)\s*[—–,-]?\s*\(?choisi pour toi\)?/i
      const reste = ligne.slice(date?.[0].length ?? 0)
      return {
        date: date?.[1] ?? '',
        choix: reste.replace(pourToi, '').trim(),
        choisiPourToi: pourToi.test(reste)
      }
    })
}

export function lireLaFiche(texte: string): FicheDuProjet {
  const { nom, sections } = decouper(texte)
  const lu = (s: SectionDeLaFiche): string => contenu(sections[s])
  const promesses = lirePromesses(sections.promesses).map(
    ({ id, texte, observable, etat, preuve }) => ({ id, texte, observable, etat, preuve })
  )
  return {
    nom,
    idee: lu('idee'),
    pourQui: lu('pourQui'),
    usage: lu('usage'),
    exclu: lu('exclu'),
    promesses,
    allure: lireAllure(lu('allure')),
    essai: lireEssai(lu('essai')),
    decisions: lireDecisions(lu('decisions')),
    manque: SECTIONS.filter((s) => (s === 'promesses' ? !promesses.length : !lu(s)))
  }
}

// ── Contrôle et preuves ──────────────────────────────────────────────────────────────────────────

/** Ce qui empêche de coder, dans l'ordre où le demander. Vide : on peut construire. */
export function manquesPourConstruire(fiche: FicheDuProjet): ManquePourConstruire[] {
  const manques: ManquePourConstruire[] = []
  if (!fiche.pourQui) manques.push({ quoi: 'pourQui', texte: 'On ne sait pas pour qui c’est.' })
  if (!fiche.usage)
    manques.push({ quoi: 'usage', texte: 'On ne sait pas ce que la personne vient faire.' })
  if (!fiche.exclu)
    manques.push({ quoi: 'exclu', texte: 'On ne sait pas ce que le projet ne fera pas.' })
  const observables = fiche.promesses.filter((p) => p.observable).length
  if (observables < PROMESSES_MINIMUM)
    manques.push({
      quoi: 'promesses',
      texte: `Il faut au moins ${PROMESSES_MINIMUM} promesses qu’on puisse essayer, il y en a ${observables}.`
    })
  for (const p of fiche.promesses)
    if (!p.observable)
      manques.push({
        quoi: 'promesse-vague',
        id: p.id,
        texte: `${p.id} « ${p.texte} » ne s’essaie pas : dis le geste, puis ce qu’on voit.`
      })
  return manques
}

/** Les promesses que rien ne prouve encore, y compris celles que l'utilisateur doit essayer. */
export const promessesOuvertes = (fiche: FicheDuProjet): PromesseDuProjet[] =>
  fiche.promesses.filter((p) => p.etat !== 'prouve')

/**
 * Le texte avec l'état et la preuve de cette promesse, tous les autres octets intacts. `undefined` si rien
 * n'est noté : promesse introuvable, ou « prouvé » sans preuve. Une preuve vide retire l'ancienne.
 */
export function noterUnePreuve(
  texte: string,
  id: string,
  etat: EtatDePromesse,
  preuve: string
): string | undefined {
  const nouvelle = uneLigne(preuve)
  if (etat === 'prouve' && !nouvelle) return undefined
  const visee = lirePromesses(decouper(texte).sections.promesses).find(
    (p) => p.id === id.trim().toUpperCase()
  )
  if (!visee) return undefined

  const m = LIGNE_DE_PROMESSE.exec(visee.ligne.texte)!
  const [, puce, caseACocher = '', , , , separateur, marque, separateur2] = m
  const marqueNeuve = `(${ETATS_DE_PROMESSE[etat]})`
  const preuveEcrite = PREUVE.exec(m[9])
  let corps = preuveEcrite ? m[9].slice(0, preuveEcrite.index) : m[9]
  const enFin = marque ? null : ETAT_EN_FIN.exec(corps)
  if (enFin) corps = corps.slice(0, enFin.index) + enFin[0].replace(enFin[1], () => marqueNeuve)

  // Le numéro déduit s'écrit : sinon, une ligne ajoutée plus haut ferait changer la preuve de promesse.
  const numero = visee.numeroEcrit ? m[3] : m[3] ? m[3].replace(/R\d+/i, visee.id) : visee.id
  const tete = marque
    ? (m[3] ? separateur : ' ') + marqueNeuve + separateur2
    : enFin
      ? m[3]
        ? separateur + separateur2
        : ' : '
      : ` ${marqueNeuve}${m[3] ? separateur + separateur2 : ' : '}`
  const ligneNeuve =
    puce +
    caseACocher.replace(/\[.\]/, etat === 'prouve' ? '[x]' : '[ ]') +
    numero +
    tete +
    corps +
    (nouvelle ? (preuveEcrite?.[1] ?? ' — preuve : ') + nouvelle : '')

  const lignes = texte.split('\n')
  const brute = lignes[visee.ligne.numero]
  const { debut } = visee.ligne
  lignes[visee.ligne.numero] =
    brute.slice(0, debut) + ligneNeuve + brute.slice(debut + visee.ligne.texte.length)
  return lignes.join('\n')
}

// ── Ce qui change en route ───────────────────────────────────────────────────────────────────────

/**
 * Ce document a nos sections, et pas seulement notre nom de fichier : un `PROJET.md` écrit librement dit
 * des choses utiles, mais rien ne permet d'y contrôler quoi que ce soit.
 */
export function suitLeFormat(texte: string): boolean {
  const vues = new Set(
    [...texte.matchAll(/^\s{0,3}#{1,6}\s+(.+?)\s*$/gm)].map((m) =>
      SECTION_PAR_TITRE.get(cleDeTitre(m[1]))
    )
  )
  return vues.has('pourQui') && vues.has('promesses')
}

/** Ajoute une ligne au bout d'une section, à la place de son « à préciser » ; la crée si elle manque. */
function ajouterALaSection(texte: string, section: SectionDeLaFiche, ligne: string): string {
  const fin = texte.includes('\r\n') ? '\r' : ''
  const derniere = decouper(texte).sections[section].findLast((l) => l.texte.trim())
  const lignes = texte.split('\n')
  if (derniere) {
    const remplace = estVide(derniere.texte) ? 1 : 0
    // La dernière ligne du fichier n'a pas forcément de retour : la précédente en a besoin d'un.
    if (!remplace && fin && !lignes[derniere.numero].endsWith(fin)) lignes[derniere.numero] += fin
    lignes.splice(derniere.numero + 1 - remplace, remplace, ligne + fin)
    return lignes.join('\n')
  }
  const titre = lignes.findIndex((l) => {
    const m = /^\s{0,3}#{1,6}\s+(.+?)\s*$/.exec(l)
    return m !== null && SECTION_PAR_TITRE.get(cleDeTitre(m[1])) === section
  })
  if (titre >= 0) {
    lignes.splice(titre + 1, 0, fin, ligne + fin)
    return lignes.join('\n')
  }
  const saut = `${fin}\n`
  return `${texte.trimEnd()}${saut}${saut}## ${TITRES_DE_LA_FICHE[section]}${saut}${saut}${ligne}${saut}`
}

/** `undefined` si rien n'est ajouté : promesse déjà là, ou qui ne s'essaie pas. */
export function ajouterUnePromesse(
  texte: string,
  promesse: string
): { texte: string; id: string } | undefined {
  const neuve = uneLigne(promesse)
  const connues = lireLaFiche(texte).promesses
  if (!estObservable(neuve)) return undefined
  if (connues.some((p) => cleDeTitre(p.texte) === cleDeTitre(neuve))) return undefined
  const id = `R${Math.max(0, ...connues.map((p) => Number(p.id.slice(1)))) + 1}`
  return {
    id,
    texte: ajouterALaSection(
      texte,
      'promesses',
      `- ${id} (${ETATS_DE_PROMESSE['a-faire']}) : ${neuve}`
    )
  }
}

/** Réécrit une promesse, à refaire prouver, ou la retire sans `neuve`. `undefined` si rien ne change. */
export function changerUnePromesse(
  texte: string,
  id: string,
  neuve: string | undefined
): string | undefined {
  const visee = lirePromesses(decouper(texte).sections.promesses).find((p) => p.id === id)
  const propre = neuve === undefined ? undefined : uneLigne(neuve)
  if (!visee || (propre !== undefined && (!estObservable(propre) || propre === visee.texte)))
    return undefined
  const lignes = texte.split('\n')
  const { numero, debut } = visee.ligne
  const puce = LIGNE_DE_PROMESSE.exec(visee.ligne.texte)![1]
  const fin = lignes[numero].endsWith('\r') ? '\r' : ''
  lignes.splice(
    numero,
    visee.fin - numero + 1,
    ...(propre === undefined
      ? []
      : [
          `${lignes[numero].slice(0, debut)}${puce}${id} (${ETATS_DE_PROMESSE['a-faire']}) : ${propre}${fin}`
        ])
  )
  return lignes.join('\n')
}

export const ajouterUneDecision = (texte: string, le: string, choix: string): string =>
  ajouterALaSection(texte, 'decisions', `- ${le} — ${uneLigne(choix)}`)
