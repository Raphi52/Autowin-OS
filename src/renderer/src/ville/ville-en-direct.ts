/**
 * LA VILLE EN DIRECT — les fichiers que les agents lisent et écrivent EN CE MOMENT.
 *
 * Le journal des écritures ne s'écrit qu'en fin d'appel au modèle : l'attendre ferait sortir les
 * étages d'un coup, une fois le travail fini. Le flux des tours, lui, nomme chaque fichier au moment
 * où l'agent y touche. L'étage posé ici est provisoire : la relecture qui suit la fin du tour le
 * remplace par celui du journal.
 */
import type { DemandeDeVille, ProjetDeVille, VilleDuPoste } from '../../../shared/ville'
import { cheminDuGeste } from '../../../shared/ville'

export interface EvenementDeTour {
  kind: string
  conversationId?: string
  text?: string
  data?: unknown
}

export interface GesteDeFichier {
  chemins: string[]
  ecrit: boolean
}

export interface GestesDUnFil {
  /** Les fichiers écrits depuis la dernière relecture, tels que l'agent les nomme. */
  ecrits: readonly string[]
  /** Son dernier geste sur un fichier : c'est là qu'il se tient. */
  dernier: { chemin: string; ecrit: boolean } | null
}

const LIGNE = /^([\w-]+) [·:] (.+)$/su
const ECRIT =
  /^(edit|write|multiedit|notebookedit|edit_file|write_file|write_to_file|replace_file_content|file_change|apply_patch)$/i
const LIT = /^(read|read_file|view_file)$/i
const SHELL = /^(bash|shell|run|powershell|command_execution|run_command)$/i
/** `> fichier`, `>> fichier`, `tee fichier` : une écriture que la commande nomme. */
const REDIRECTION = /(?:>>?\s*|\btee\s+(?:-a\s+)?)["']?([\w@.:~/\\-]*[\w-]\.[a-z][\w]{0,7})\b/gi

/** Ce que dit une ligne d'activité d'un tour : les fichiers touchés, ou `null`. */
export function gesteDeFichier(evenement: EvenementDeTour): GesteDeFichier | null {
  if (evenement.kind !== 'provider-status' || !evenement.text) return null
  const ligne = LIGNE.exec(evenement.text.trim())
  if (!ligne) return null
  const [, outil, courte] = ligne
  // La cible entière voyage à part quand la ligne affichée l'a coupée.
  const entiere = (evenement.data as { target?: unknown } | undefined)?.target
  const cible = (typeof entiere === 'string' && entiere ? entiere : courte).trim()
  if (ECRIT.test(outil)) return { chemins: [cible], ecrit: true }
  if (LIT.test(outil)) return { chemins: [cible], ecrit: false }
  if (!SHELL.test(outil)) return null
  const chemins = [...cible.matchAll(REDIRECTION)].map((r) => r[1])
  return chemins.length ? { chemins, ecrit: true } : null
}

const gestes = new Map<string, GestesDUnFil>()
const abonnes = new Set<() => void>()
const finDeTour = new Set<() => void>()
let instantane: ReadonlyMap<string, GestesDUnFil> = new Map()

function publier(): void {
  instantane = new Map(gestes)
  abonnes.forEach((fn) => fn())
}

export function noterEvenement(evenement: EvenementDeTour): void {
  const id = evenement.conversationId
  if (!id) return
  if (evenement.kind === 'done') {
    finDeTour.forEach((fn) => fn())
    return
  }
  const geste = gesteDeFichier(evenement)
  if (!geste) return
  const avant = gestes.get(id)
  const ecrits = new Set(avant?.ecrits)
  if (geste.ecrit) for (const chemin of geste.chemins) ecrits.add(chemin)
  gestes.set(id, {
    ecrits: [...ecrits],
    dernier: { chemin: geste.chemins.at(-1) as string, ecrit: geste.ecrit }
  })
  publier()
}

let debrancher: (() => void) | null = null
/** L'écoute reste ouverte une fois l'Accueil vu : revenir en ville montre ce qui s'y est bâti entre-temps. */
export function ecouterLesTours(): void {
  const ecouter = typeof window === 'undefined' ? undefined : window.api?.onPilotEvent
  if (debrancher || typeof ecouter !== 'function') return
  debrancher = ecouter((e) => noterEvenement(e))
}

export function lireLeDirect(): ReadonlyMap<string, GestesDUnFil> {
  return instantane
}

export function abonnerAuDirect(fn: () => void): () => void {
  abonnes.add(fn)
  return () => abonnes.delete(fn)
}

export function auxFinsDeTour(fn: () => void): () => void {
  finDeTour.add(fn)
  return () => finDeTour.delete(fn)
}

/** Une relecture du journal remplace les écritures provisoires des fils dont le tour est fini. */
export function oublierLesEcritures(enCours: ReadonlySet<string>): void {
  let change = false
  for (const [id, g] of gestes)
    if (!enCours.has(id) && g.ecrits.length) {
      gestes.set(id, { ...g, ecrits: [] })
      change = true
    }
  if (change) publier()
}

/** Pour les tests. */
export function reinitialiserLeDirect(): void {
  debrancher?.()
  debrancher = null
  gestes.clear()
  publier()
}

/**
 * Les demandes du projet, plus ce que les tours en cours viennent d'écrire : les fichiers rejoignent la
 * demande en cours de leur fil, ou une demande provisoire quand le journal ne la connaît pas encore.
 */
export function demandesAvecLeDirect(
  projet: ProjetDeVille,
  ville: VilleDuPoste,
  direct: ReadonlyMap<string, GestesDUnFil>
): DemandeDeVille[] {
  const demandes = [...projet.demandes]
  for (const [id, { ecrits }] of direct) {
    const fil = ville.fils[id]
    if (fil?.projet !== projet.cle || !ecrits.length) continue
    const chemins = [
      ...new Set(ecrits.flatMap((chemin) => cheminDuGeste(chemin, fil.dossier) ?? []))
    ]
    if (!chemins.length) continue
    const rang = demandes.findLastIndex((d) => !d.collegue && d.conversationId === id)
    const derniere = demandes[rang]
    if (derniere?.statut === 'en-cours') {
      demandes[rang] = { ...derniere, fichiers: [...new Set([...derniere.fichiers, ...chemins])] }
      continue
    }
    demandes.push({
      cle: `direct/${id}`,
      conversationId: id,
      titreDuFil: fil.titre,
      titre: fil.titre,
      statut: 'en-cours',
      debut: Date.now(),
      personne: demandes.find((d) => !d.collegue)?.personne ?? { cle: 'moi', nom: '' },
      fichiers: chemins
    })
  }
  return demandes
}

/** Une clé qui tient de l'étage provisoire à celui du journal : le même étage ne tombe pas deux fois. */
export function clesDEtage(demandes: readonly DemandeDeVille[]): string[] {
  const parFil = new Map<string, number>()
  return demandes.map((d) => {
    const fil = `${d.collegue ?? ''}/${d.conversationId}`
    const n = parFil.get(fil) ?? 0
    parFil.set(fil, n + 1)
    return `${fil}#${n}`
  })
}
