/**
 * LES FICHIERS QU'UNE DEMANDE A ÉCRITS — le lien entre la carte des besoins et le journal des écritures.
 *
 * Le journal (`conversation-file-trace-spool.ts`) range chaque écriture sous son fil et son tour ; une
 * demande va du message de l'utilisateur au suivant, elle réunit donc les tours de ses réponses.
 *
 * SEULES LES ÉCRITURES PROUVÉES comptent : un outil d'édition, ou une commande qui nomme le fichier.
 * Plusieurs fils travaillent dans le même dossier, et la photo avant/après d'un tour y voit aussi ce
 * qu'un AUTRE fil écrit : la compter donnerait à une demande la brique d'une autre. Dans la copie de
 * travail d'un fil, lui seul écrit : la photo suffit.
 *
 * L'archive dépasse 16 Mo : lue hors du fil de la fenêtre, analysée par paquets, et gardée tant que le
 * fichier ne bouge pas.
 */
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import type { ConversationFileTrace } from '../activity/conversation-file-trace-spool'
import { estDansLesDonneesDeLApp } from '../../shared/copie-du-fil'
import type { CarteDesBesoins } from '../../shared/carte-des-besoins'
import { cheminDansLeProjet } from '../../shared/ville'

/** Une écriture : le dossier où le tour travaillait, et les chemins qu'il y a écrits. */
export interface EcritureDuTour {
  racine: string
  chemins: string[]
  /** Les empreintes courtes des lignes écrites, par chemin ; absentes quand l'outil ne les dit pas. */
  lignes?: Record<string, number[]>
}

export type EcrituresParTour = ReadonlyMap<string, readonly EcritureDuTour[]>

/** Au-delà, une demande a reformaté le projet plus qu'elle ne l'a bâti ; la carte reste légère. */
export const FICHIERS_MAX_PAR_DEMANDE = 200
const JOURNAUX = ['events.archive.jsonl', 'events.previous.jsonl', 'events.jsonl']
const LIGNES_PAR_PAQUET = 200

/** Une empreinte de ligne tient dans un nombre exact : le journal en garde des centaines de milliers. */
export function empreinteCourte(sha256: string): number {
  return Number.parseInt(sha256.slice(0, 12), 16)
}

export function cleDuTour(conversationId: string, turnId: string): string {
  return `${conversationId}\0${turnId}`
}

function ecritureProuvee(trace: ConversationFileTrace): boolean {
  return (
    trace.source !== 'chat_tool' ||
    trace.nommeParCommande === true ||
    Object.keys(trace.pathLineFingerprints ?? {}).length > 0 ||
    estDansLesDonneesDeLApp(trace.workspaceRoot)
  )
}

export function creerLecteurDesEcritures(deps: {
  /** Le dossier de données de l'app. */
  racine: string
  ceder?: () => Promise<void>
}): { lire: () => Promise<EcrituresParTour> } {
  const ceder = deps.ceder ?? (() => new Promise<void>((resolve) => setImmediate(resolve)))
  const lus = new Map<string, { signature: string; tours: EcrituresParTour }>()

  async function lireUnJournal(nom: string): Promise<EcrituresParTour> {
    const chemin = join(deps.racine, 'conversation-file-trace-spool', nom)
    const infos = await stat(chemin).catch(() => null)
    if (!infos) return new Map()
    const signature = `${infos.size}:${infos.mtimeMs}`
    const connu = lus.get(nom)
    if (connu?.signature === signature) return connu.tours
    const tours = new Map<string, EcritureDuTour[]>()
    const lignes = (await readFile(chemin, 'utf8')).split('\n')
    for (let i = 0; i < lignes.length; i += 1) {
      if (i > 0 && i % LIGNES_PAR_PAQUET === 0) await ceder()
      if (!lignes[i].trim()) continue
      let trace: ConversationFileTrace
      try {
        trace = JSON.parse(lignes[i]) as ConversationFileTrace
      } catch {
        // Une dernière ligne coupée par un arrêt brutal n'a rien à dire.
        continue
      }
      if (!trace.turnId || !trace.workspaceRoot || !Array.isArray(trace.paths)) continue
      if (!ecritureProuvee(trace)) continue
      const cle = cleDuTour(trace.conversationId, trace.turnId)
      const empreintesParChemin = Object.entries(trace.pathLineFingerprints ?? {}).map(
        ([chemin, empreintes]) => [chemin, empreintes.map(empreinteCourte)] as const
      )
      const ecriture: EcritureDuTour = {
        racine: trace.workspaceRoot,
        chemins: trace.paths,
        ...(empreintesParChemin.length ? { lignes: Object.fromEntries(empreintesParChemin) } : {})
      }
      const deja = tours.get(cle)
      if (deja) deja.push(ecriture)
      else tours.set(cle, [ecriture])
    }
    lus.set(nom, { signature, tours })
    return tours
  }

  return {
    async lire() {
      const reunis = new Map<string, readonly EcritureDuTour[]>()
      for (const nom of JOURNAUX)
        for (const [cle, ecritures] of await lireUnJournal(nom))
          reunis.set(cle, [...(reunis.get(cle) ?? []), ...ecritures])
      return reunis
    }
  }
}

interface FilLu {
  id: string
  messages: readonly { role: string; orientation?: boolean; turnId?: string }[]
}

/** Chaque écriture de la demande au rang `rang` dans le projet, dans l'ordre. */
function* ecrituresDeLaDemande(
  conversation: FilLu,
  rang: number,
  ecritures: EcrituresParTour,
  projet: string
): Generator<{ chemin: string; lignes?: readonly number[] }> {
  for (let i = rang + 1; i < conversation.messages.length; i += 1) {
    const message = conversation.messages[i]
    // Une consigne envoyée pendant le tour ne ferme pas la demande.
    if (message.role === 'user' && !message.orientation) return
    if (!message.turnId) continue
    for (const { racine, chemins, lignes } of ecritures.get(
      cleDuTour(conversation.id, message.turnId)
    ) ?? [])
      for (const brut of chemins) {
        const chemin = cheminDansLeProjet(racine, brut, projet)
        if (chemin) yield { chemin, ...(lignes?.[brut] ? { lignes: lignes[brut] } : {}) }
      }
  }
}

/** Les fichiers du projet que la demande au rang `rang` a écrits, sans doublon, dans l'ordre. */
export function fichiersDeLaDemande(
  conversation: FilLu,
  rang: number,
  ecritures: EcrituresParTour,
  projet: string
): string[] {
  const fichiers = new Map<string, string>()
  for (const { chemin } of ecrituresDeLaDemande(conversation, rang, ecritures, projet)) {
    // Windows ne distingue pas la casse : `App.tsx` et `app.tsx` sont le même immeuble.
    if (!fichiers.has(chemin.toLowerCase())) fichiers.set(chemin.toLowerCase(), chemin)
    if (fichiers.size >= FICHIERS_MAX_PAR_DEMANDE) break
  }
  return [...fichiers.values()]
}

/** Les empreintes des lignes que la demande a écrites, par fichier (chemin en minuscules). */
export function lignesDeLaDemande(
  conversation: FilLu,
  rang: number,
  ecritures: EcrituresParTour,
  projet: string
): Map<string, Set<number>> {
  const lignes = new Map<string, Set<number>>()
  for (const ecriture of ecrituresDeLaDemande(conversation, rang, ecritures, projet)) {
    if (!ecriture.lignes) continue
    const cle = ecriture.chemin.toLowerCase()
    const deja = lignes.get(cle) ?? new Set()
    for (const empreinte of ecriture.lignes) deja.add(empreinte)
    lignes.set(cle, deja)
  }
  return lignes
}

const PRESENCE_MS = 60_000
/** Assez pour remplir la file du disque, trop peu pour affamer les autres lectures de l'app. */
const SONDES_ENSEMBLE = 32

/**
 * Ne garde, dans une carte, que les fichiers qui EXISTENT : dans le projet, ou dans la copie de travail
 * du fil tant qu'elle n'est pas rapatriée. Le journal prend aussi pour des fichiers des bouts de
 * commande (`console.log`, `id.startsWith`), et des brouillons effacés depuis ; la ville montre le
 * projet tel qu'il est.
 */
export function creerTriDesPresents(deps: {
  /** Le dossier de données de l'app, où vivent les copies de travail des fils. */
  racine: string
  existe?: (chemin: string) => Promise<boolean>
  maintenant?: () => number
}): (carte: CarteDesBesoins) => Promise<CarteDesBesoins> {
  const maintenant = deps.maintenant ?? Date.now
  const existe =
    deps.existe ??
    ((chemin: string) =>
      stat(chemin).then(
        (s) => s.isFile(),
        () => false
      ))
  const connus = new Map<string, { present: boolean; vuA: number }>()

  async function sonder(chemins: Iterable<string>): Promise<void> {
    const limite = maintenant() - PRESENCE_MS
    const file = [...chemins].filter((c) => (connus.get(c)?.vuA ?? -Infinity) < limite)
    const travailler = async (): Promise<void> => {
      for (let c = file.pop(); c !== undefined; c = file.pop())
        connus.set(c, { present: await existe(c), vuA: maintenant() })
    }
    await Promise.all(Array.from({ length: SONDES_ENSEMBLE }, travailler))
  }

  return async (carte) => {
    const lieux = (projet: string, fil: string, fichier: string): [string, string] => [
      join(projet, fichier),
      join(deps.racine, 'copies-de-taches', fil, fichier)
    ]
    const tous = carte.projets.flatMap((p) =>
      p.demandes.flatMap((d) => (d.fichiers ?? []).map((f) => lieux(p.cle, d.conversationId, f)))
    )
    await sonder(new Set(tous.map(([dansLeProjet]) => dansLeProjet)))
    // La copie ne se sonde que pour ce que le projet n'a pas : presque toujours rien.
    await sonder(
      new Set(tous.flatMap(([projet, copie]) => (connus.get(projet)?.present ? [] : [copie])))
    )
    return {
      ...carte,
      projets: carte.projets.map((p) => ({
        ...p,
        demandes: p.demandes.map((d) => {
          if (!d.fichiers) return d
          const { fichiers, ...reste } = d
          const presents = fichiers.filter((f) =>
            lieux(p.cle, d.conversationId, f).some((c) => connus.get(c)?.present)
          )
          return presents.length ? { ...reste, fichiers: presents } : reste
        })
      }))
    }
  }
}
