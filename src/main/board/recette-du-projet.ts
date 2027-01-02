/**
 * LA RECETTE D'UN PROJET : il est fini quand chaque promesse de `PROJET.md` a été essayée pour de vrai,
 * pas quand une étude ne trouve plus rien à faire. Sans effet : l'appelant lance le fil, écrit la fiche et
 * garde le suivi. La méthode que suit l'agent vit dans `skills/quetes/references/recette.md`.
 *
 * Le suivi fait foi, pas la fiche : un « prouvé » écrit dans le fichier ne dit pas qui l'a constaté.
 */
import { constatsDeLaReponse } from '../../renderer/src/components/carte-du-fil'
import type { AsstMsg } from '../../renderer/src/components/chat-view-types'
import {
  FICHIER_DU_PROJET,
  lireLaFiche,
  noterUnePreuve,
  type FicheDuProjet,
  type PromesseDuProjet
} from '../../shared/fiche-projet'
import { COMMANDES_DE_CAPTURE, constatsRetenus } from '../../shared/preuve-du-tour'
import { cleDuTexte } from '../../shared/quetes'
import { redigerTexte } from '../../shared/trace-redact'
import { testsDuTerminal, type TestLu } from '../providers/tests-du-terminal'
import { filPourLaCarte, type MessageStockePourLaCarte } from './carte-des-besoins'

/** Deux recettes de suite sur la même impasse : une troisième répéterait les deux autres. */
export const ECHECS_DE_SUITE_MAX = 2
/** Des défauts qui se relaient n'échouent jamais deux fois de suite : ce plafond arrête aussi ceux-là. */
export const RECETTES_MAX = 4

/** Les champs de `QueteProposee` que remplit une réparation. */
export interface QueteDeReparation {
  id: string
  titre: string
  moment: 'bases' | 'coeur' | 'solidite' | 'finition'
  pourquoi: string
  etapes: string[]
  details: { pourquoi: string; comment: string }[]
  effort: 'court' | 'moyen' | 'long'
}

export const NATURES_DE_DEFAUT = ['demarrage', 'secret', 'robustesse', 'maquette', 'code'] as const
export type NatureDeDefaut = (typeof NATURES_DE_DEFAUT)[number]

const MOMENT_DU_DEFAUT: Readonly<Record<NatureDeDefaut, QueteDeReparation['moment']>> = {
  demarrage: 'bases',
  secret: 'bases',
  robustesse: 'solidite',
  maquette: 'finition',
  code: 'finition'
}

/** `prouvee` : par un contrôle que l'app a vu. `remise` : ratée deux fois, l'utilisateur décide. */
export type EtatEssaye = 'prouvee' | 'essayee' | 'a-essayer' | 'ratee' | 'remise'

export interface PromesseSuivie {
  /** La promesse telle qu'essayée : réécrite, elle est à réessayer. */
  texte: string
  etat: EtatEssaye
  /** Ce qui l'a montré, ou pourquoi c'est à l'utilisateur de juger. */
  preuve: string
  /** Ce que les recettes ratées de suite ont donné, dans l'ordre. */
  tentatives: string[]
}

export interface DefautSuivi {
  id: string
  nature: NatureDeDefaut
  titre: string
  vu: string
  /** Revu après sa réparation : il n'est plus confié à l'agent. */
  remis: boolean
}

/** À garder par projet, en JSON. */
export interface SuiviDeLaRecette {
  /** Recettes menées depuis le dernier geste de l'utilisateur. */
  recettes: number
  /** Ne redescend jamais : il numérote quêtes et défauts. */
  passe: number
  promesses: Record<string, PromesseSuivie>
  defauts: DefautSuivi[]
}

export const SUIVI_VIERGE: SuiviDeLaRecette = {
  recettes: 0,
  passe: 0,
  promesses: {},
  defauts: []
}

// ── Où en est le projet ──────────────────────────────────────────────────────────────────────────

const suiviDe = (
  suivi: SuiviDeLaRecette,
  promesse: PromesseDuProjet
): PromesseSuivie | undefined => {
  const connue = Object.hasOwn(suivi.promesses, promesse.id)
    ? suivi.promesses[promesse.id]
    : undefined
  return connue && cleDuTexte(connue.texte) === cleDuTexte(promesse.texte) ? connue : undefined
}

export interface EtatDuProjet {
  /** `a-essayer` : la recette a de quoi faire. `a-toi` : il ne reste que l'utilisateur. */
  etat: 'sans-promesse' | 'a-essayer' | 'a-toi' | 'fini'
  /** Ce que la prochaine recette doit essayer. */
  aEssayer: PromesseDuProjet[]
  defautsARevoir: DefautSuivi[]
  /** À l'utilisateur de les juger. */
  aToi: PromesseDuProjet[]
}

export function etatDuProjet(fiche: FicheDuProjet, suivi: SuiviDeLaRecette): EtatDuProjet {
  const parEtat = (...etats: (EtatEssaye | undefined)[]): PromesseDuProjet[] =>
    fiche.promesses.filter((p) => etats.includes(suiviDe(suivi, p)?.etat))
  const aEssayer = parEtat(undefined, 'ratee')
  const defautsARevoir = suivi.defauts.filter((d) => !d.remis)
  const aToi = parEtat('a-essayer', 'remise')
  return {
    etat: !fiche.promesses.length
      ? 'sans-promesse'
      : aEssayer.length || defautsARevoir.length
        ? 'a-essayer'
        : aToi.length
          ? 'a-toi'
          : 'fini',
    aEssayer,
    defautsARevoir,
    aToi
  }
}

/** Une recette est due quand plus rien n'est à construire et qu'une promesse, ou une réparation, reste à voir. */
export const recetteDue = (
  fiche: FicheDuProjet,
  suivi: SuiviDeLaRecette,
  resteAConstruire: boolean
): boolean => !resteAConstruire && etatDuProjet(fiche, suivi).etat === 'a-essayer'

// ── Le message du fil ────────────────────────────────────────────────────────────────────────────

const OUVERTURE = 'Essaie ce projet pour de vrai, comme quelqu’un qui le découvre.'

/** Écrit par l'app à la place de l'utilisateur : ce message n'apprend rien de ce qu'il veut. */
export const vientDeLaRecette = (message: string): boolean => message.startsWith(OUVERTURE)

/** Le premier message d'un fil NEUF : celui qui a construit ne fait pas la recette. */
export function messageDeLaRecette(
  fiche: FicheDuProjet,
  suivi: SuiviDeLaRecette,
  /** Chemin complet de `recette.md` : le fil travaille dans le dossier du projet, pas dans Autowin. */
  methode: string
): string {
  const { aEssayer, defautsARevoir } = etatDuProjet(fiche, suivi)
  const dejaVues = fiche.promesses.filter((p) =>
    ['prouvee', 'essayee'].includes(suiviDe(suivi, p)?.etat ?? '')
  )
  const liste = (titre: string, lignes: string[]): string[] =>
    lignes.length ? ['', titre, ...lignes.map((l) => `- ${l}`)] : []
  return [
    OUVERTURE,
    '',
    `Suis la méthode écrite dans \`${methode}\`. Pars de \`${FICHIER_DU_PROJET}\`, à la racine.`,
    'Tu ne corriges rien et tu n’écris rien dans le projet : tu rends ce que tu as vu.',
    ...liste(
      'Les promesses à essayer :',
      aEssayer.map((p) => {
        const essais = suiviDe(suivi, p)?.tentatives ?? []
        return `${p.id} : ${p.texte}${essais.length ? ` (la dernière fois : ${essais.at(-1)})` : ''}`
      })
    ),
    ...liste(
      'Déjà tenues. Assure-toi d’un geste qu’elles le sont toujours, et ne les cite que si ce n’est plus vrai :',
      dejaVues.map((p) => `${p.id} : ${p.texte}`)
    ),
    ...liste(
      'Défauts qui ont dû être réparés. Revois chacun ; ceux qui ont disparu vont dans `corriges` :',
      defautsARevoir.map((d) => `${d.id} : ${d.titre}. ${d.vu}`)
    )
  ].join('\n')
}

// ── Le rapport ───────────────────────────────────────────────────────────────────────────────────

export interface ResultatDePromesse {
  id: string
  resultat: 'tenue' | 'ecart' | 'a-essayer'
  geste: string
  vu: string
  commande: string
  capture: boolean
}

export interface RapportDeRecette {
  promesses: ResultatDePromesse[]
  defauts: Pick<DefautSuivi, 'nature' | 'titre' | 'vu'>[]
  /** Les défauts de la fois d'avant qui ont disparu. */
  corriges: string[]
}

const objet = (valeur: unknown): Record<string, unknown> =>
  valeur && typeof valeur === 'object' && !Array.isArray(valeur)
    ? (valeur as Record<string, unknown>)
    : {}
const liste = (valeur: unknown): unknown[] => (Array.isArray(valeur) ? valeur : [])
/** Le rapport peut citer un secret trouvé en clair : il finirait dans une fiche suivie par git. */
const ligne = (valeur: unknown, max = 300): string => {
  const entiere =
    typeof valeur === 'string' ? redigerTexte(valeur).replace(/\s+/gu, ' ').trim() : ''
  return entiere.length <= max ? entiere : `${entiere.slice(0, max - 1).replace(/\s+\S*$/u, '')}…`
}
const sansPoint = (texte: string): string => texte.replace(/\s*\.$/u, '')
const avecPoint = (texte: string): string => (/[.…!?]$/u.test(texte) ? texte : `${texte}.`)

/** Le dernier bloc JSON qui porte des promesses. `null` = rien d'exploitable, jamais réparé. */
export function lireLaRecette(texte: string): RapportDeRecette | null {
  const blocs = [...texte.matchAll(/```(?:json)?\s*\n([\s\S]*?)```/gu)].map((m) => m[1]).reverse()
  for (const bloc of blocs) {
    let lu: Record<string, unknown>
    try {
      lu = objet(JSON.parse(bloc))
    } catch {
      continue
    }
    if (!Array.isArray(lu.promesses)) continue
    return {
      promesses: lu.promesses.map(objet).flatMap((p): ResultatDePromesse[] => {
        const { resultat } = p
        if (resultat !== 'tenue' && resultat !== 'ecart' && resultat !== 'a-essayer') return []
        return [
          {
            id: ligne(p.id, 10).toUpperCase(),
            resultat,
            geste: sansPoint(ligne(p.geste)),
            vu: sansPoint(ligne(p.vu)),
            // Entière : coupée, elle ne se reconnaîtrait plus parmi celles que l'app a vues.
            commande: typeof p.commande === 'string' ? p.commande.trim() : '',
            capture: p.capture === true
          }
        ]
      }),
      defauts: liste(lu.defauts)
        .map(objet)
        .map((d) => ({
          nature: NATURES_DE_DEFAUT.find((n) => n === d.nature) ?? ('code' as const),
          titre: sansPoint(ligne(d.titre, 60)),
          vu: sansPoint(ligne(d.vu))
        }))
        .filter((d) => d.titre),
      corriges: liste(lu.corriges).map((id) => ligne(id, 10).toUpperCase())
    }
  }
  return null
}

/** Les contrôles réussis d'un fil, tels que l'app les a vus. */
export interface ControlesConstates {
  /** Commandes dont la DERNIÈRE issue est bonne, selon la règle de la carte des besoins. */
  commandes: string[]
  captures: number
}

/**
 * Le statut « prouvé » de la carte ne suffit pas ici : il couvre le fil entier, et une recette qui n'écrit
 * aucun fichier le reçoit sans avoir rien contrôlé. On relit donc les constats dont il est tiré.
 */
export function controlesConstates(
  messages: readonly MessageStockePourLaCarte[]
): ControlesConstates {
  const reponses = filPourLaCarte(messages).filter((m): m is AsstMsg => m.role === 'assistant')
  const captures = reponses.reduce((total, { parts, autresPreuves }) => {
    const reussies = (parts ?? []).filter(
      (p) => p.kind === 'action' && p.ok === true && COMMANDES_DE_CAPTURE.has(p.name)
    )
    return total + reussies.length + (autresPreuves?.captures.length ?? 0)
  }, 0)
  return {
    commandes: constatsRetenus(reponses.flatMap(constatsDeLaReponse)).flatMap((c) =>
      c.etat === 'ok' && c.commande ? [c.commande] : []
    ),
    captures
  }
}

/**
 * L'app garde une commande nettoyée (sans `timeout`, ni redirection), précédée de son `cd`, que l'agent omet
 * en la citant : les deux passent par le même lecteur, et un dossier ne départage que s'il est des deux côtés.
 */
function commandeConstatee(citee: string, { commandes }: ControlesConstates): string | undefined {
  const lire = (texte: string): TestLu[] => testsDuTerminal(texte, { codeDeSortie: 0, sortie: '' })
  if (commandes.includes(citee)) return citee
  const vues = commandes.flatMap(lire)
  return lire(citee).find((c) =>
    vues.some(
      (v) =>
        c.commande === v.commande &&
        (!c.changementDeDossier ||
          !v.changementDeDossier ||
          c.changementDeDossier === v.changementDeDossier)
    )
  )?.commande
}

const DETAILS_D_UNE_REPARATION: QueteDeReparation['details'] = [
  {
    pourquoi: 'Un défaut qu’on n’a pas revu se corrige au hasard.',
    comment: 'L’agent rejoue l’essai raté sur le projet, sans rien y changer.'
  },
  {
    pourquoi: 'Masqué, le défaut reviendrait ailleurs.',
    comment: 'L’agent remonte du défaut à ce qui le produit, et corrige là.'
  },
  {
    pourquoi: 'Seul l’essai refait montre que c’est réparé.',
    comment: 'L’agent repart de zéro, refait l’essai et compare avec le résultat attendu.'
  }
]

// ── Ce que la recette change ─────────────────────────────────────────────────────────────────────

const aReparer = (
  id: string,
  promesse: PromesseDuProjet,
  geste: string,
  vu: string
): QueteDeReparation => ({
  id,
  titre: ligne(`Réparer ${promesse.id} : ${promesse.texte}`, 60),
  moment: 'coeur',
  pourquoi: `En l’essayant, voici ce qui arrive : ${avecPoint(vu || 'la promesse n’est pas tenue')} Il était promis : « ${promesse.texte} ».`,
  etapes: [
    `Refais le geste qui rate : ${geste || promesse.texte}.`,
    'Trouve pourquoi, et corrige la cause.',
    `Contrôle : rejoue ce geste en entier. Résultat attendu : ${promesse.texte}.`
  ],
  details: DETAILS_D_UNE_REPARATION,
  effort: 'moyen'
})

const defautAReparer = (id: string, { nature, titre, vu }: DefautSuivi): QueteDeReparation => ({
  id,
  titre: ligne(`Réparer : ${titre}`, 60),
  moment: MOMENT_DU_DEFAUT[nature],
  pourquoi: `${avecPoint(vu || titre)} C’est ce qu’a rencontré quelqu’un qui essayait le projet pour la première fois.`,
  etapes: [
    'Revois le défaut de tes yeux.',
    nature === 'demarrage'
      ? `Corrige la cause, et écris chaque geste nécessaire sous « Pour l’essayer » dans \`${FICHIER_DU_PROJET}\`.`
      : 'Corrige la cause.',
    'Contrôle : refais le même essai depuis un projet fermé. Le défaut a disparu, le reste marche toujours.'
  ],
  details: DETAILS_D_UNE_REPARATION,
  effort: 'court'
})

export interface RecetteRecue {
  suivi: SuiviDeLaRecette
  /** `PROJET.md` à écrire, seules les lignes des promesses ayant changé. */
  fiche: string
  quetes: QueteDeReparation[]
  /** Ce qui était dit tenu sans que l'app l'ait vu, et pourquoi. */
  refusees: { id: string; raison: string }[]
  /** Les promesses et défauts rendus à l'utilisateur à cette occasion, avec ce qui a été tenté. */
  remises: { id: string; texte: string; tentatives: string[] }[]
}

export function recevoirLaRecette(entree: {
  /** `PROJET.md`, tel qu'il est sur le disque. */
  texte: string
  suivi: SuiviDeLaRecette
  fil: string
  /** Le fil de CETTE recette, neuf : une capture d'un ancien essai compterait pour celui-ci. */
  messages: readonly MessageStockePourLaCarte[]
  /** Les fils qui ont construit le projet. */
  constructeurs: readonly string[]
  /** La date à écrire dans la fiche. */
  le: string
}): RecetteRecue {
  const fiche = lireLaFiche(entree.texte)
  const juge = !entree.constructeurs.includes(entree.fil)
  const rapport = juge ? dernierRapport(entree.messages) : null
  const controles = controlesConstates(entree.messages)
  const passe = entree.suivi.passe + 1
  const recettes = entree.suivi.recettes + 1
  const derniere = recettes >= RECETTES_MAX
  const promesses: SuiviDeLaRecette['promesses'] = {}
  const quetes: QueteDeReparation[] = []
  const refusees: RecetteRecue['refusees'] = []
  const remises: RecetteRecue['remises'] = []
  let capturesLibres = controles.captures

  for (const promesse of fiche.promesses) {
    const avant = suiviDe(entree.suivi, promesse)
    const reponses = rapport?.promesses.filter((r) => r.id === promesse.id) ?? []
    // Citée deux fois : l'écart l'emporte.
    const lu = reponses.find((r) => r.resultat === 'ecart') ?? reponses[0]
    const noter = (etat: EtatEssaye, preuve: string, tentatives: string[] = []): void => {
      promesses[promesse.id] = { texte: promesse.texte, etat, preuve, tentatives }
    }

    let raison = !juge
      ? 'la recette a été faite par le fil qui a construit'
      : !rapport
        ? 'la recette n’a rendu aucun rapport lisible'
        : 'la recette n’en a rien dit'
    if (lu?.resultat === 'tenue') {
      const commande = lu.commande && commandeConstatee(lu.commande, controles)
      if (commande) {
        noter('prouvee', `${redigerTexte(commande)} → code 0, ${entree.le}`)
        continue
      }
      // Une image par promesse : une seule capture ne montre pas trois gestes.
      if (lu.capture && capturesLibres > 0) {
        capturesLibres--
        noter('prouvee', `capture, ${entree.le}${lu.vu ? ` : ${lu.vu}` : ''}`)
        continue
      }
      raison = lu.commande
        ? `l’app n’a pas vu réussir « ${ligne(lu.commande, 120)} »`
        : lu.capture
          ? 'aucune capture réussie ne reste pour elle'
          : 'aucun contrôle n’est cité'
      refusees.push({ id: promesse.id, raison })
    }
    // Ce qui est tenu, ou déjà confié à l'utilisateur, ne se défait que sur un écart vu.
    if (avant?.etat === 'remise' || (avant && avant.etat !== 'ratee' && lu?.resultat !== 'ecart')) {
      promesses[promesse.id] = avant
      continue
    }
    if (lu?.resultat === 'a-essayer') {
      noter(
        'a-essayer',
        [lu.geste, lu.vu].filter(Boolean).join(' ; ') || 'seul un humain peut en juger'
      )
      continue
    }
    const ecart = lu?.resultat === 'ecart'
    const tentative = ecart
      ? [lu.geste, lu.vu].filter(Boolean).join(' → ') || 'la promesse n’est pas tenue'
      : `pas montrée : ${raison}`
    const tentatives = [...(avant?.tentatives ?? []), tentative]
    if (derniere || tentatives.length >= ECHECS_DE_SUITE_MAX) {
      noter('remise', '', tentatives)
      remises.push({ id: promesse.id, texte: promesse.texte, tentatives })
      continue
    }
    noter('ratee', '', tentatives)
    // Sans écart vu, il n'y a rien à réparer : c'est l'essai qui est à refaire.
    if (ecart)
      quetes.push(
        aReparer(`recette-${passe}-${promesse.id.toLowerCase()}`, promesse, lu.geste, lu.vu)
      )
  }

  const trouves = [...(rapport?.defauts ?? [])]
  const { commande, adresse, fichier } = fiche.essai
  if (
    rapport &&
    !commande &&
    !adresse &&
    !fichier &&
    !trouves.some((d) => d.nature === 'demarrage')
  )
    trouves.push({
      nature: 'demarrage',
      titre: 'rien ne dit comment l’ouvrir',
      vu: `La partie « Pour l’essayer » de ${FICHIER_DU_PROJET} est vide`
    })
  const defauts: DefautSuivi[] = []
  for (const ancien of entree.suivi.defauts) {
    const revu = trouves.findIndex((d) => cleDuTexte(d.titre) === cleDuTexte(ancien.titre))
    const disparu = revu < 0 && rapport?.corriges.includes(ancien.id)
    if (disparu) continue
    const encore = revu < 0 ? ancien : { ...ancien, vu: trouves.splice(revu, 1)[0].vu || ancien.vu }
    // Sans rapport, on ne sait rien de sa réparation : il se revoit la fois d'après.
    const remis = ancien.remis || derniere || rapport !== null
    defauts.push({ ...encore, remis })
    if (remis && !ancien.remis)
      remises.push({ id: ancien.id, texte: ancien.titre, tentatives: [ancien.vu, encore.vu] })
  }
  trouves.forEach((trouve, i) => {
    const defaut: DefautSuivi = { id: `D${passe}-${i + 1}`, ...trouve, remis: derniere }
    defauts.push(defaut)
    if (derniere) remises.push({ id: defaut.id, texte: defaut.titre, tentatives: [defaut.vu] })
    else quetes.push(defautAReparer(`recette-${passe}-defaut-${i + 1}`, defaut))
  })

  return {
    suivi: { recettes, passe, promesses, defauts },
    fiche: ecrireLesEtats(entree.texte, promesses),
    quetes,
    refusees,
    remises
  }
}

function dernierRapport(messages: readonly MessageStockePourLaCarte[]): RapportDeRecette | null {
  for (const message of [...filPourLaCarte(messages)].reverse()) {
    if (message.role !== 'assistant') continue
    const parties = message.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('\n')
    const rapport = lireLaRecette(parties)
    if (rapport) return rapport
  }
  return null
}

function ecrireLesEtats(texte: string, promesses: SuiviDeLaRecette['promesses']): string {
  return Object.entries(promesses).reduce((fiche, [id, { etat, preuve, tentatives }]) => {
    const neuve =
      etat === 'prouvee' || etat === 'essayee'
        ? noterUnePreuve(fiche, id, 'prouve', preuve)
        : etat === 'ratee'
          ? noterUnePreuve(fiche, id, 'a-faire', '')
          : noterUnePreuve(
              fiche,
              id,
              'a-essayer',
              etat === 'remise' ? `essais ratés : ${tentatives.join(' ; ')}` : ''
            )
    return neuve ?? fiche
  }, texte)
}

/**
 * L'utilisateur a essayé lui-même. Son oui vaut preuve ; son non ouvre une réparation et rend la main à
 * l'agent, même sur une promesse remise. `undefined` : la fiche n'a pas cette promesse.
 */
export function noterLEssaiDeLUtilisateur(entree: {
  texte: string
  suivi: SuiviDeLaRecette
  id: string
  marche: boolean
  /** Ses mots. */
  vu?: string
  le: string
}): Pick<RecetteRecue, 'suivi' | 'fiche' | 'quetes'> | undefined {
  const promesse = lireLaFiche(entree.texte).promesses.find((p) => p.id === entree.id)
  if (!promesse) return undefined
  const vu = sansPoint(ligne(entree.vu))
  const passe = entree.suivi.passe + 1
  const essayee: PromesseSuivie = entree.marche
    ? {
        texte: promesse.texte,
        etat: 'essayee',
        preuve: `essayé par toi, ${entree.le}`,
        tentatives: []
      }
    : {
        texte: promesse.texte,
        etat: 'ratee',
        preuve: '',
        tentatives: [`essayé par toi → ${vu || 'ça ne marche pas'}`]
      }
  return {
    suivi: {
      ...entree.suivi,
      recettes: 0,
      passe,
      promesses: { ...entree.suivi.promesses, [promesse.id]: essayee }
    },
    fiche: ecrireLesEtats(entree.texte, { [promesse.id]: essayee }),
    quetes: entree.marche
      ? []
      : [aReparer(`recette-${passe}-${promesse.id.toLowerCase()}`, promesse, '', vu)]
  }
}

// ── La remise ────────────────────────────────────────────────────────────────────────────────────

/** Ce que l'utilisateur reçoit quand l'agent n'a plus rien à faire ; `undefined` avant. */
export function remiseFinale(fiche: FicheDuProjet, suivi: SuiviDeLaRecette): string | undefined {
  const { etat, aToi } = etatDuProjet(fiche, suivi)
  if (etat !== 'fini' && etat !== 'a-toi') return undefined
  const nom = fiche.nom || 'Ton projet'
  const { commande, adresse, fichier } = fiche.essai
  const ouvrir = [
    commande && `lance \`${commande.replace(/\s*\n\s*/gu, ' ; ')}\``,
    adresse && `ouvre ${adresse}`,
    fichier && `ouvre \`${fichier}\``
  ].filter(Boolean)
  const surUneLigne = (texte: string): string => sansPoint(ligne(texte))
  const remises = aToi.filter((p) => suiviDe(suivi, p)?.etat === 'remise')
  const aJuger = aToi.filter((p) => !remises.includes(p))
  const defauts = suivi.defauts.filter((d) => d.remis)
  return [
    etat === 'fini'
      ? `**${nom} est fini.** Chaque promesse a été essayée pour de vrai.`
      : `**${nom} n’attend plus que toi.**`,
    '',
    `- Ce qu’il fait : ${surUneLigne(fiche.usage || fiche.idee) || 'rien n’en est écrit'}.`,
    `- Pour l’ouvrir : ${ouvrir.join(', puis ') || `rien n’est écrit dans ${FICHIER_DU_PROJET}`}.`,
    `- À essayer toi-même : ${aJuger.length ? '' : remises.length ? 'rien d’autre que ce qui suit.' : 'rien.'}`.trimEnd(),
    ...aJuger.map((p) => `  - ${p.id} : ${sansPoint(p.texte)} (${suiviDe(suivi, p)!.preuve}).`),
    ...(remises.length ? ['- Je n’ai pas réussi à le montrer, à toi de décider :'] : []),
    ...remises.map(
      (p) =>
        `  - ${p.id} : ${sansPoint(p.texte)}. Essais : ${suiviDe(suivi, p)!.tentatives.join(' ; ')}.`
    ),
    ...(defauts.length ? ['- Défauts connus, encore là après réparation :'] : []),
    ...defauts.map((d) => `  - ${d.titre}${d.vu ? ` : ${d.vu}` : ''}.`),
    `- Exclu : ${surUneLigne(fiche.exclu) || 'rien n’en est écrit'}.`
  ].join('\n')
}
