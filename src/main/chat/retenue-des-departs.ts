import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { RoleBinding } from '../profil/roles'
import type { RunPilotChat } from './run-pilot-chat'

/**
 * LES DÉPARTS RETENUS AVANT UN REDÉMARRAGE.
 *
 * Un redémarrage en file attend que plus aucun agent ne tourne : des agents qui se relaient sans
 * pause l'empêchaient d'arriver. Passé un délai (`relance-auto-moteur.ts`), les tours en cours
 * finissent et les nouveaux départs d'AGENTS attendent ici. Ce qu'une personne envoie n'y passe pas
 * (`ipc/chat.ts`, ou `pourUnePersonne` quand un script l'a dictée pour elle) : elle resterait sans réponse tant que le plus long tour en cours n'a pas fini.
 *
 * Un message retenu n'est encore écrit dans aucun fil : il est donc posé sur le DISQUE avant
 * d'attendre, et rejoué à l'ouverture suivante si l'app s'est relancée entre-temps, quelle que soit
 * la façon dont elle s'est arrêtée.
 */
export interface DepartRetenu {
  conversationId: string
  messages: Parameters<RunPilotChat>[1]
  modele?: RoleBinding
  /** Envoyé depuis l'écran (suite du mode auto), et non par l'agent d'un autre fil. */
  depuisLEcran?: true
}

interface Attente {
  conversationId: string | undefined
  reprendre: (parti: boolean) => void
}

export class RetenueDesDeparts {
  #active = false
  #dossier: string | undefined
  #ecrits = new Set<string>()
  readonly #attentes = new Set<Attente>()
  readonly #personnes = new Set<string>()

  /** `dossier` : où poser les messages retenus. Sans lui, rien n'est retenu : un message se perdrait. */
  brancher(dossier: string): void {
    this.#dossier = dossier
  }

  get active(): boolean {
    return this.#active
  }

  /** Les fils dont un départ attend, chacun une fois. */
  fils(): string[] {
    return [...new Set([...this.#attentes].flatMap((a) => a.conversationId ?? []))]
  }

  retient(conversationId: string): boolean {
    return [...this.#attentes].some((a) => a.conversationId === conversationId)
  }

  retenir(): void {
    this.#active = this.#dossier !== undefined
  }

  /** Le redémarrage n'aura pas lieu : tout ce qui attendait part. */
  relacher(): void {
    this.#active = false
    for (const attente of [...this.#attentes]) attente.reprendre(true)
  }

  /** L'utilisateur arrête un message qui n'est pas encore parti. */
  annuler(conversationId: string): boolean {
    const visees = [...this.#attentes].filter((a) => a.conversationId === conversationId)
    for (const attente of visees) attente.reprendre(false)
    return visees.length > 0
  }

  /**
   * Un envoi fait au nom d'une personne (dictée à Alexa) : son départ dans ce fil n'attend pas, comme
   * un message tapé. Le laissez-passer tombe dès que l'envoi a rendu la main.
   */
  async pourUnePersonne<T>(conversationId: string, envoyer: () => Promise<T>): Promise<T> {
    this.#personnes.add(conversationId)
    try {
      return await envoyer()
    } finally {
      this.#personnes.delete(conversationId)
    }
  }

  /**
   * Laisse passer un départ, ou le fait attendre. Rend `false` s'il a été annulé entre-temps.
   * Sans `depart`, rien n'est posé sur le disque : l'appelant sait déjà le retrouver au démarrage.
   */
  async passer(depart?: DepartRetenu): Promise<boolean> {
    if (!this.#active) return true
    if (depart && this.#personnes.has(depart.conversationId)) return true
    let fichier: string | undefined
    if (depart) {
      try {
        fichier = this.#poser(depart)
      } catch (e) {
        // Retenu sans copie, il se perdrait au redémarrage : mieux vaut le laisser partir.
        console.warn('[départs retenus] message non enregistré, il part tout de suite :', e)
        return true
      }
    }
    return new Promise<boolean>((resolve) => {
      const attente: Attente = {
        conversationId: depart?.conversationId,
        reprendre: (parti) => {
          this.#attentes.delete(attente)
          if (fichier) rmSync(fichier, { force: true })
          resolve(parti)
        }
      }
      this.#attentes.add(attente)
    })
  }

  #poser(depart: DepartRetenu): string {
    const dossier = this.#dossier as string
    mkdirSync(dossier, { recursive: true })
    // L'horodatage en tête : la relecture par nom rend l'ordre des envois.
    const fichier = join(dossier, `${Date.now()}-${randomUUID()}.json`)
    this.#ecrits.add(fichier)
    writeFileSync(fichier, JSON.stringify(depart), 'utf8')
    return fichier
  }

  /**
   * Les messages retenus par le processus PRÉCÉDENT, dans l'ordre des envois. `retirer` s'appelle
   * juste avant le départ : une app relancée avant garde le message.
   */
  heritage(): Array<{ depart: DepartRetenu; retirer: () => void }> {
    const dossier = this.#dossier
    if (!dossier) return []
    let noms: string[]
    try {
      noms = readdirSync(dossier).filter((nom) => nom.endsWith('.json'))
    } catch {
      // Le dossier ne naît qu'au premier message retenu.
      return []
    }
    return noms.sort().flatMap((nom) => {
      const fichier = join(dossier, nom)
      if (this.#ecrits.has(fichier)) return []
      const retirer = (): void => rmSync(fichier, { force: true })
      try {
        const depart = JSON.parse(readFileSync(fichier, 'utf8')) as DepartRetenu
        if (typeof depart.conversationId === 'string' && Array.isArray(depart.messages))
          return [{ depart, retirer }]
      } catch (e) {
        console.warn(`[départs retenus] ${fichier} illisible :`, e)
      }
      retirer()
      return []
    })
  }
}
