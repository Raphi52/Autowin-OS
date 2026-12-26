import { closeSync, fstatSync, openSync, readdirSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { IndexDeFil } from './timeline-regle'
import type { DemandeDeTimeline, PageDeTimeline } from '../../shared/timeline-multi-fils'

/**
 * LECTURE DES TRACES DE TOUTES LES CONVERSATIONS, à n'exécuter QUE dans `timeline-worker.ts` : elle est
 * bloquante, et une première passe relit tout (146 Mo, 3 s mesurées).
 *
 * Chaque fichier garde sa position : une passe suivante ne lit que les octets ajoutés. Une page rend la
 * main au bout d'un budget de temps, même au milieu d'un gros fichier, pour que les fils les plus
 * récents s'affichent sans attendre les plus lourds.
 */
interface FilSuivi {
  index: IndexDeFil
  position: number
  empreinte: string
}

const MORCEAU = 4 * 1024 * 1024
const BUDGET_MS = 250
const ACTIONS_PAR_PAGE = 1_500

export class LecteurDeTraces {
  private readonly suivis = new Map<string, FilSuivi>()
  private generation = 0
  /** Exposé pour la preuve : après un ajout, seuls les octets ajoutés sont lus. */
  octetsLus = 0

  constructor(
    private readonly dossier: string,
    private readonly options: { budgetMs?: number; actionsParPage?: number; morceau?: number } = {}
  ) {}

  page(demande: DemandeDeTimeline): PageDeTimeline {
    const limite = performance.now() + (this.options.budgetMs ?? BUDGET_MS)
    const max = this.options.actionsParPage ?? ACTIONS_PAR_PAGE
    const nouvelle = demande.reste === undefined
    const ids = demande.reste ?? this.filsParActivite()
    const page: PageDeTimeline = {
      fils: [],
      erreurs: [],
      reste: [],
      ...(nouvelle && { presents: ids })
    }
    let envoyees = 0
    ids.forEach((id, i) => {
      // Le premier fil avance toujours : sans cela, un budget nul tournerait sans fin.
      if (i > 0 && (envoyees >= max || performance.now() >= limite)) {
        page.reste.push(id)
        return
      }
      try {
        const alire = this.avancer(id, limite)
        const suivi = this.suivis.get(id)
        if (!suivi) return
        const extrait = suivi.index.extraire(
          demande.connus[id],
          demande.debut,
          demande.fin,
          max - envoyees
        )
        if (extrait) {
          page.fils.push(extrait.paquet)
          envoyees += extrait.paquet.actions.length
        }
        if (alire || extrait?.tronque) page.reste.push(id)
      } catch (erreur) {
        page.erreurs.push({
          id,
          message: erreur instanceof Error ? erreur.message : String(erreur)
        })
      }
    })
    return page
  }

  /** Les fils qui ont une trace, le plus récemment écrit d'abord. */
  private filsParActivite(): string[] {
    let noms: string[]
    try {
      noms = readdirSync(this.dossier)
    } catch (erreur) {
      if (absent(erreur)) return []
      throw erreur
    }
    const dates = noms
      .filter((nom) => !nom.startsWith('.') && nom.endsWith('.jsonl'))
      .flatMap((nom) => {
        try {
          return [
            { id: nom.slice(0, -'.jsonl'.length), le: statSync(join(this.dossier, nom)).mtimeMs }
          ]
        } catch {
          return [] // supprimé entre la liste et la mesure
        }
      })
    const presents = new Set(dates.map(({ id }) => id))
    for (const id of this.suivis.keys()) if (!presents.has(id)) this.suivis.delete(id)
    return dates.sort((a, b) => b.le - a.le).map(({ id }) => id)
  }

  /** Lit les octets ajoutés. Rend vrai s'il en reste à lire quand le budget est épuisé. */
  private avancer(id: string, limite: number): boolean {
    let descripteur: number
    try {
      descripteur = openSync(join(this.dossier, `${id}.jsonl`), 'r')
    } catch (erreur) {
      if (!absent(erreur)) throw erreur
      this.suivis.delete(id)
      return false
    }
    try {
      const infos = fstatSync(descripteur)
      if (!infos.isFile()) throw new Error('trace illisible : pas un fichier')
      const empreinte = `${infos.ino}`
      let suivi = this.suivis.get(id)
      if (!suivi || suivi.empreinte !== empreinte || infos.size < suivi.position) {
        this.generation += 1
        suivi = { index: new IndexDeFil(id, this.generation), position: 0, empreinte }
        this.suivis.set(id, suivi)
      }
      let taille = this.options.morceau ?? MORCEAU
      while (suivi.position < infos.size) {
        const tampon = Buffer.allocUnsafe(Math.min(taille, infos.size - suivi.position))
        const lus = readSync(descripteur, tampon, 0, tampon.length, suivi.position)
        this.octetsLus += lus
        const saut = tampon.subarray(0, lus).lastIndexOf(0x0a)
        if (saut < 0) {
          // Dernière ligne encore en cours d'écriture : on la reprendra entière.
          if (suivi.position + lus >= infos.size || lus === 0) return false
          taille *= 2
          continue
        }
        for (const ligne of tampon.toString('utf8', 0, saut).split('\n'))
          suivi.index.ajouterLigne(ligne)
        suivi.position += saut + 1
        if (performance.now() >= limite) return suivi.position < infos.size
      }
      return false
    } finally {
      closeSync(descripteur)
    }
  }
}

const absent = (erreur: unknown): boolean => (erreur as NodeJS.ErrnoException)?.code === 'ENOENT'
