import { existsSync } from 'node:fs'
import { Worker } from 'node:worker_threads'
import { resoudreCheminWorker } from '../store/worktree-manager-outils'
import type { DemandeDeTimeline, PageDeTimeline } from '../../shared/timeline-multi-fils'

/**
 * LE CÔTÉ MOTEUR DE LA TIMELINE : il transmet les demandes au fil séparé, sans jamais lire lui-même.
 *
 * Le fil naît à la première demande et s'arrête quand la vue ne demande plus rien : ses index n'ont pas
 * à occuper la mémoire toute la journée. Une panne rejette la demande en cours — l'écran l'affiche — et
 * la demande suivante repart d'un fil neuf.
 */
export interface DemandeAuFil {
  numero: number
  demande: DemandeDeTimeline
}
export type ReponseDuFil =
  { numero: number; page: PageDeTimeline } | { numero: number; erreur: string }

export interface FilDeTimeline {
  on(evenement: 'message', suite: (message: ReponseDuFil) => void): unknown
  on(evenement: 'error', suite: (erreur: Error) => void): unknown
  on(evenement: 'exit', suite: (code: number) => void): unknown
  postMessage(message: DemandeAuFil): void
  terminate(): Promise<number>
  unref(): void
}

const DELAI_MS = 30_000
const REPOS_MS = 5 * 60_000

export class TimelineHorsFil {
  private fil: FilDeTimeline | undefined
  private numero = 0
  private repos: NodeJS.Timeout | undefined
  private readonly attentes = new Map<
    number,
    { finir: (page: PageDeTimeline) => void; echouer: (e: Error) => void; minuteur: NodeJS.Timeout }
  >()
  private readonly creer: () => FilDeTimeline
  private readonly delaiMs: number
  private readonly reposMs: number

  constructor(
    dossier: string,
    options: { creer?: () => FilDeTimeline; delaiMs?: number; reposMs?: number } = {}
  ) {
    this.creer =
      options.creer ??
      (() =>
        new Worker(resoudreCheminWorker(__dirname, existsSync, 'timeline-worker.js'), {
          workerData: { dossier }
        }))
    this.delaiMs = options.delaiMs ?? DELAI_MS
    this.reposMs = options.reposMs ?? REPOS_MS
  }

  page(demande: DemandeDeTimeline): Promise<PageDeTimeline> {
    return new Promise((resolve, reject) => {
      try {
        const fil = (this.fil ??= this.demarrer())
        const numero = ++this.numero
        const minuteur = setTimeout(
          () => this.tomber(fil, new Error(`aucune réponse après ${this.delaiMs} ms`)),
          this.delaiMs
        )
        this.attentes.set(numero, { finir: resolve, echouer: reject, minuteur })
        fil.postMessage({ numero, demande })
        this.reporterLeRepos()
      } catch (erreur) {
        reject(erreur instanceof Error ? erreur : new Error(String(erreur)))
      }
    })
  }

  private demarrer(): FilDeTimeline {
    const fil = this.creer()
    fil.unref()
    fil.on('message', (reponse) => {
      const attente = this.attentes.get(reponse.numero)
      if (!attente) return
      this.attentes.delete(reponse.numero)
      clearTimeout(attente.minuteur)
      if ('page' in reponse) attente.finir(reponse.page)
      else attente.echouer(new Error(reponse.erreur))
    })
    fil.on('error', (erreur) => this.tomber(fil, erreur))
    fil.on('exit', (code) => this.tomber(fil, new Error(`lecteur arrêté (code ${code})`)))
    return fil
  }

  private tomber(fil: FilDeTimeline, erreur: Error): void {
    if (this.fil !== fil) return
    this.fil = undefined
    clearTimeout(this.repos)
    for (const { echouer, minuteur } of this.attentes.values()) {
      clearTimeout(minuteur)
      echouer(erreur)
    }
    this.attentes.clear()
    void fil.terminate().catch(() => undefined)
  }

  private reporterLeRepos(): void {
    clearTimeout(this.repos)
    this.repos = setTimeout(() => {
      if (!this.fil) return
      if (this.attentes.size) this.reporterLeRepos()
      else this.tomber(this.fil, new Error('repos'))
    }, this.reposMs)
    this.repos.unref?.()
  }
}
