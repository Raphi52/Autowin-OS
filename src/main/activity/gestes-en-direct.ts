import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { cibleEntiereDe } from '../../shared/chat-turn'
import { gesteDeLaLigne } from '../../shared/gestes-agent'
import type { PilotEvent } from '../agent-pilot/evenements'
import { statusPeutEcrire, statutComplet } from '../chat/chat-turn-messages'

/**
 * QUI ÉCRIT DANS LE DOSSIER PARTAGÉ, PENDANT QUE LES TOURS TOURNENT.
 *
 * Quand la copie d'un fil s'ouvre en plein tour, elle reprend ce que ce tour a déjà écrit dans le dossier
 * partagé (`copies/copie-de-tache.ts`). « Changé depuis le début du tour » ne suffit pas : plusieurs fils y
 * écrivent en même temps, et le brouillon d'un autre fil entrait sous le nom de celui-ci, ou bloquait son
 * entrée. Le journal des fichiers (`conversation-file-trace-spool.ts`) ne peut pas trancher : il ne s'écrit
 * qu'à la FIN d'un appel au modèle, et la copie s'ouvre au milieu.
 *
 * La seule preuve disponible à cet instant est le flux des outils, début et fin, de TOUS les fils : ce qui
 * tournait quand le fichier a été écrit, et ce que la commande nomme. Rien n'est lu ni écrit sur le disque
 * tant qu'aucune copie ne s'ouvre.
 */

interface Geste {
  outil: string
  /** L'appel entier (commande et script qu'elle porte, ou fichier visé), sous la forme de `normaliser`. */
  texte: string
  /** Où le fil travaillait alors : son projet, ou sa copie. */
  dossier?: string
  debut: number
  /** Absente : l'outil tourne encore. */
  fin?: number
  /** Identifiant d'une commande de l'app ; un outil du modèle n'en porte pas. */
  actionId?: string
}

/** Ce que la copie d'un fil fait des fichiers changés dans le dossier partagé depuis le début de son tour. */
export interface AttributionDesBrouillons {
  /** Écrits par ce fil : sa copie les reprend. */
  duFil: string[]
  /** Ce fil a pu les écrire, un autre aussi : ils restent où ils sont, et l'agent en est prévenu. */
  douteux: string[]
}

export interface SuiviDesGestes {
  attribuer: (depot: string, chemins: readonly string[]) => Promise<AttributionDesBrouillons>
  /** À appeler quand la copie est ouverte ou le tour fini : les gestes finis ne sont gardés que pour un suivi. */
  fermer: () => void
}

const gestes = new Map<string, Geste[]>()
/** Le début de chaque suivi ouvert. */
const suivis = new Set<{ depuis: number }>()

/** Le début d'un outil arrive par le flux du modèle : une commande brève a pu écrire juste avant lui. */
const MARGE_DU_DEBUT_MS = 2_000
/** L'heure d'un fichier vient de l'horloge du disque : 2 ms d'avance au pire sur `Date.now`, mesurées sur 3 000 écritures. */
const ECART_DES_HORLOGES_MS = 20

/** Les commandes de l'app qui écrivent des fichiers ; `run` se juge sur sa commande, comme un terminal. */
const COMMANDES_QUI_ECRIVENT = new Set(['edit_file', 'create_file', 'move_file', 'delete_file'])

const DEBUT = /^([A-Za-z][\w-]*)(?: ?[·:] [^]*)?$/
const FIN = /^([A-Za-z][\w-]*) (?:terminé|échoué)(?: - |$)/

/** `D:\Projet\a.ts`, `D:/Projet/a.ts` et `/d/projet/a.ts` (Git Bash) deviennent le même texte. */
const normaliser = (texte: string): string =>
  texte
    .replace(/[\\/]+/g, '/')
    .toLowerCase()
    .replace(/(^|[^\p{L}\p{N}_.~-])\/([a-z])\//gu, '$1$2:/')

function commencer(conversationId: string, geste: Geste): void {
  if (!statusPeutEcrire(geste.texte)) return
  geste.texte = normaliser(geste.texte)
  const siens = gestes.get(conversationId)
  if (siens) siens.push(geste)
  else gestes.set(conversationId, [geste])
}

/** Retire les gestes finis qu'aucun suivi ne peut plus relire. */
function purger(): void {
  const depuis = Math.min(...[...suivis].map((suivi) => suivi.depuis))
  for (const [fil, siens] of gestes) {
    const gardes = siens.filter((geste) => geste.fin === undefined || geste.fin >= depuis)
    if (gardes.length) gestes.set(fil, gardes)
    else gestes.delete(fil)
  }
}

function terminer(geste: Geste | undefined, quand: number): void {
  if (!geste) return
  geste.fin = quand
  if (suivis.size === 0) purger()
}

/**
 * Deux outils du même nom peuvent tourner ensemble, et la ligne de fin ne porte que ce nom et la durée :
 * elle désigne celui dont le début s'en approche le plus.
 */
function gesteFini(siens: readonly Geste[], outil: string, debut?: number): Geste | undefined {
  const ouverts = siens.filter((g) => g.outil === outil && g.fin === undefined && !g.actionId)
  if (debut === undefined) return ouverts[0]
  return ouverts.reduce<Geste | undefined>(
    (choisi, g) =>
      !choisi || Math.abs(g.debut - debut) < Math.abs(choisi.debut - debut) ? g : choisi,
    undefined
  )
}

/** Note le début ou la fin d'un outil, tel que le flux du tour vient de le dire. `dossier` : où ce fil travaille. */
export function noterGesteEnDirect(
  conversationId: string | undefined,
  event: Pick<PilotEvent, 'kind' | 'text' | 'data' | 'name' | 'args' | 'actionId' | 'at'>,
  dossier?: string
): void {
  if (!conversationId) return
  const quand = event.at ?? Date.now()
  if (event.kind === 'command' && event.name) {
    const commande = (event.args as { command?: unknown } | undefined)?.command
    const texte =
      event.name === 'run' && typeof commande === 'string'
        ? `Bash · ${commande}`
        : COMMANDES_QUI_ECRIVENT.has(event.name)
          ? `edit_file · ${JSON.stringify(event.args ?? {})}`
          : undefined
    if (texte)
      commencer(conversationId, {
        outil: event.name,
        texte,
        dossier,
        debut: quand,
        actionId: event.actionId ?? event.name
      })
    return
  }
  const siens = gestes.get(conversationId) ?? []
  if (event.kind === 'result') {
    const actionId = event.actionId ?? event.name
    const geste = siens.find((g) => g.actionId === actionId && g.fin === undefined)
    return terminer(geste, quand)
  }
  if (event.kind !== 'provider-status' || !event.text) return
  const ligne = event.text.trim()
  const fin = FIN.exec(ligne)
  if (fin) {
    const duree = gesteDeLaLigne(ligne)?.dureeMs
    const debut = duree === undefined ? undefined : quand - duree
    return terminer(gesteFini(siens, fin[1], debut), quand)
  }
  const outil = DEBUT.exec(ligne)?.[1]
  if (!outil) return
  // agy redonne le nom de l'outil dans sa cible entière ; les autres n'y mettent que la commande.
  const cible = cibleEntiereDe(event.data)
  const texte = cible?.startsWith(`${outil} : `) ? cible : statutComplet(ligne, cible)
  commencer(conversationId, { outil, texte, dossier, debut: quand })
}

/** Fin d'un tour : ce qui tournait encore ne tourne plus, même coupé sans ligne de fin. */
export function cloreLesGestes(conversationId: string, quand = Date.now()): void {
  for (const geste of gestes.get(conversationId) ?? []) geste.fin ??= quand
  purger()
}

/** `nom` figure dans `texte` en entier : `a.ts` n'est ni dans `aa.ts` ni dans `a.tsx`. */
function porteLeNom(texte: string, nom: string): boolean {
  for (let i = texte.indexOf(nom); i !== -1; i = texte.indexOf(nom, i + 1)) {
    const avant = texte[i - 1] ?? ''
    const apres = texte.slice(i + nom.length, i + nom.length + 2)
    if (!/[\p{L}\p{N}_.-]/u.test(avant) && !/^(?:[\p{L}\p{N}_-]|\.[\p{L}\p{N}])/u.test(apres))
      return true
  }
  return false
}

/** La commande nomme ce fichier : son chemin, ou son nom à côté de celui de son dossier (`cd src/x && … a.ts`). */
function nommeLeFichier(texte: string, chemin: string): boolean {
  if (porteLeNom(texte, chemin)) return true
  const morceaux = chemin.split('/')
  const nom = morceaux.pop() as string
  const parent = morceaux.pop()
  return parent !== undefined && porteLeNom(texte, nom) && porteLeNom(texte, parent)
}

/** Les données de l'app, dont les copies des fils, vivent ici : jamais dans le code du dépôt. */
const DONNEES_DE_L_APP = '/.autowin-data/'

/**
 * Ce geste a-t-il pu écrire dans le dossier partagé `racine` ? Oui s'il y tournait, ou si sa commande le
 * nomme. Un fil déjà dans sa copie, ou ouvert sur un autre projet, écrit ailleurs les mêmes `src/a.ts`.
 */
function atteintLeDepot(geste: Geste, racine: string): boolean {
  if (geste.dossier === undefined) return true
  const dossier = `${normaliser(geste.dossier).replace(/\/$/, '')}/`
  if (dossier.startsWith(`${racine}/`) && !dossier.startsWith(racine + DONNEES_DE_L_APP))
    return true
  return porteLeNom(geste.texte.replaceAll(racine + DONNEES_DE_L_APP, ' '), racine)
}

/*
 * LA PREUVE QU'UN FIL A ÉCRIT UN FICHIER, de la plus forte à la plus faible. Une lecture ne compte jamais.
 */
const NOMME_PENDANT = 3 // une commande qui nomme le fichier tournait quand il a été écrit
const NOMME_AVANT = 2 // elle l'a nommé, mais ne tournait plus : l'a écrit avant, en tâche de fond, ou testé
const TOURNAIT = 1 // une commande tournait, sans le nommer : `node scripts/generer.mjs`
const AUCUNE = 0

interface Ecriture {
  /** Le chemin dans le dépôt, sous la forme de `normaliser`. */
  chemin: string
  racine: string
  /** Absente pour un fichier supprimé : tout geste du tour a pu le supprimer. */
  quand?: number
  depuis: number
}

function preuveDuGeste(geste: Geste, { chemin, racine, quand, depuis }: Ecriture): number {
  if (geste.fin !== undefined && geste.fin < depuis) return AUCUNE
  if (quand !== undefined && quand < geste.debut - MARGE_DU_DEBUT_MS) return AUCUNE
  if (!atteintLeDepot(geste, racine)) return AUCUNE
  const pendant =
    quand === undefined || geste.fin === undefined || quand <= geste.fin + ECART_DES_HORLOGES_MS
  if (nommeLeFichier(geste.texte, chemin)) return pendant ? NOMME_PENDANT : NOMME_AVANT
  return pendant ? TOURNAIT : AUCUNE
}

const preuveDuFil = (siens: readonly Geste[], ecriture: Ecriture): number =>
  siens.reduce((force, geste) => Math.max(force, preuveDuGeste(geste, ecriture)), AUCUNE)

/** L'heure d'écriture d'un fichier ; `cp -p` garde celle de l'original, la date de changement fait alors foi. */
async function dateDEcriture(fichier: string, depuis: number): Promise<number | undefined> {
  const infos = await lstat(fichier).catch(() => undefined)
  if (!infos) return undefined
  return infos.mtimeMs >= depuis ? infos.mtimeMs : infos.ctimeMs
}

/**
 * Suit les gestes de tous les fils à partir de maintenant, pour dire plus tard ce que CE fil a écrit. À ouvrir
 * AVANT de relever les fichiers déjà modifiés du dossier partagé : ce qui change entre les deux serait sinon
 * sans auteur.
 */
export function suivreLesGestes(conversationId: string): SuiviDesGestes {
  const suivi = { depuis: Date.now() }
  suivis.add(suivi)
  return {
    fermer: () => {
      if (suivis.delete(suivi)) purger()
    },
    attribuer: async (depot, chemins) => {
      const attribution: AttributionDesBrouillons = { duFil: [], douteux: [] }
      const racine = normaliser(depot).replace(/\/$/, '')
      for (const chemin of chemins) {
        const ecriture: Ecriture = {
          chemin: normaliser(chemin),
          racine,
          quand: await dateDEcriture(join(depot, chemin), suivi.depuis),
          depuis: suivi.depuis
        }
        const siens = gestes.get(conversationId) ?? []
        // La commande qui fait ouvrir la copie est refusée, et attend ici sans avoir rien écrit : seul un
        // geste FINI prouve que ce fil est l'auteur ; un geste en cours ne fait que rendre le doute possible.
        const prouvee = preuveDuFil(
          siens.filter((geste) => geste.fin !== undefined),
          ecriture
        )
        const possible = preuveDuFil(siens, ecriture)
        let autre = AUCUNE
        for (const [fil, gestesDuFil] of gestes)
          if (fil !== conversationId) autre = Math.max(autre, preuveDuFil(gestesDuFil, ecriture))
        // Nommé par les deux : son contenu peut porter le travail inachevé de l'autre.
        if (
          prouvee === NOMME_PENDANT ? autre < NOMME_AVANT : prouvee === TOURNAIT && autre === AUCUNE
        )
          attribution.duFil.push(chemin)
        else if (possible >= NOMME_AVANT || (possible === TOURNAIT && autre <= TOURNAIT))
          attribution.douteux.push(chemin)
      }
      return attribution
    }
  }
}
