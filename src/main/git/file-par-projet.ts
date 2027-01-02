import { realpathSync } from 'node:fs'
import { formeDuChemin } from '../fichiers/meme-chemin'
import { avancesDesLots } from './avance-des-lots'
import { depotPrincipalSurDisque } from './depot-git'
import {
  controlerUnGroupeCoupe,
  faireEntrerEnsemble,
  lireLesGroupesNotes,
  type ControleDesGroupes,
  type EntreeAnonyme,
  type EntreeEnGroupe,
  type IssueEnGroupe
} from './entree-groupee'

/**
 * Des gestes qui passent un à un par clé, dans l'ordre des appels. Un geste à plusieurs clés attend que
 * toutes soient libres, puis les retient toutes : les clés se prennent ensemble, sans blocage croisé.
 */
export class FileParCle {
  private readonly derniers = new Map<string, Promise<void>>()

  passer<T>(cles: readonly string[], geste: () => Promise<T>): Promise<T> {
    const resultat = Promise.all(cles.map((cle) => this.derniers.get(cle))).then(geste)
    const fin = resultat.then(
      () => undefined,
      () => undefined
    )
    for (const cle of cles) this.derniers.set(cle, fin)
    void fin.then(() => {
      for (const cle of cles) if (this.derniers.get(cle) === fin) this.derniers.delete(cle)
    })
    return resultat
  }

  occupee(cle: string): boolean {
    return this.derniers.has(cle)
  }
}

export interface TravailAEntrer<T> {
  /** Son contrôle puis son entrée, comme s'il n'y avait que lui. */
  entrerSeul: () => Promise<T>
  /** Absent : il n'entre jamais avec d'autres. */
  groupe?: EntreeEnGroupe<T>
}

interface EnAttente {
  entrerSeul: () => Promise<unknown>
  groupe?: EntreeAnonyme
  rendre: (issue: IssueEnGroupe) => void
}

/** Ce que les plans de lots disent à la file. */
export interface LotsDesPlans {
  /** Ce fil fait-il un lot dont la suite entière se jouera à la fin du plan ? */
  estUnLot: (fil: string) => boolean
  /** Des lots travaillent-ils dans ce projet ? */
  enCours: (cle: string) => boolean
}

/**
 * La file des entrées, où ceux qui attendent entrent ensemble. À son tour, un travail prend avec lui tous ceux
 * déjà arrivés ; il n'en attend aucun autre. Seul, il entre tout de suite. Un groupe rouge, non contrôlé ou
 * interrompu repasse un par un : chacun a alors son propre verdict.
 */
export class EntreesDuProjet extends FileParCle {
  private readonly enAttente = new Map<string, EnAttente[]>()
  /** Les travaux arrivés et pas encore rendus, contrôle compris (`enAttente` se vide dès qu'il commence). */
  private readonly vivants = new Set<EnAttente>()
  private controle: ControleDesGroupes | undefined
  private lots: LotsDesPlans | undefined

  /** Le contrôle commun des runs et des fils de chat. Sans lui, aucun groupe : chacun passe seul. */
  brancherLeControle(controle: ControleDesGroupes | undefined): void {
    this.controle = controle
  }

  /** Sans ce branchement, lots et autres fils entrent mêlés, dans l'ordre des arrivées. */
  brancherLesLots(lots: LotsDesPlans | undefined): void {
    this.lots = lots
  }

  /**
   * Un lot se contrôle toujours avant de prendre la file : rouge, il le sait tout de suite et la laisse aux
   * autres. Un fil hors plan doit la suite entière du projet, parfois plus d'une heure : il fait de même quand
   * des lots attendent derrière lui.
   */
  seJugeAvantLaFile(cle: string, fil: string): boolean {
    return this.lots !== undefined && (this.estUnLot(fil) || this.lots.enCours(cle))
  }

  estUnLot(fil: string): boolean {
    return this.lots?.estUnLot(fil) ?? false
  }

  /**
   * Au démarrage : les groupes que la fermeture de l'app a coupés entre deux entrées. Ce qu'ils ont laissé
   * dans la branche est contrôlé à son tour dans la file, et `annoncer` le dit aux fils concernés s'il n'est
   * pas vert. Les travaux restés dehors n'ont rien perdu : leur copie repasse par la reprise habituelle.
   */
  async reprendreLesGroupesCoupes(annoncer: (fil: string, texte: string) => void): Promise<void> {
    const { controle } = this
    if (!controle) return
    try {
      const notes = await lireLesGroupesNotes(controle.journal)
      await Promise.all(
        notes.map(({ fichier, repo }) =>
          this.passer([cleDuProjet(repo)], () =>
            controlerUnGroupeCoupe(fichier, controle.controler, annoncer)
          )
        )
      )
    } catch (erreur) {
      console.warn('[publication] reprise des entrées groupées impossible :', erreur)
    }
  }

  /** Les fils dont au moins un travail attend encore d'entrer dans son projet. */
  filsEnEntree(): ReadonlySet<string> {
    return new Set([...this.vivants].flatMap(({ groupe }) => groupe?.fil ?? []))
  }

  entrer<T>(cle: string, travail: TravailAEntrer<T>): Promise<T> {
    return new Promise<T>((resoudre, rejeter) => {
      const arrive: EnAttente = {
        entrerSeul: travail.entrerSeul,
        // `T` est effacé dans la file : l'issue d'un travail ne revient qu'à sa propre promesse.
        groupe: travail.groupe as EntreeAnonyme | undefined,
        rendre: (issue) => {
          this.vivants.delete(arrive)
          if ('erreur' in issue) rejeter(issue.erreur)
          else resoudre(issue.resultat as T)
        }
      }
      this.vivants.add(arrive)
      this.enAttente.set(cle, [...(this.enAttente.get(cle) ?? []), arrive])
      // Seul, il entre tout de suite : préparer une avance ne ferait que doubler son contrôle.
      if (this.occupee(cle) && arrive.groupe && this.controle)
        void avancesDesLots.preparer(arrive.groupe, this.controle, () => this.vivants.has(arrive))
      void this.passer([cle], () => this.tour(cle, arrive))
    })
  }

  private async tour(cle: string, arrive: EnAttente): Promise<void> {
    const presents = this.enAttente.get(cle) ?? []
    // Déjà passé avec un travail arrivé avant lui.
    if (!presents.includes(arrive)) return
    this.enAttente.delete(cle)
    const unLot = ({ groupe }: EnAttente): boolean =>
      groupe?.fil !== undefined && this.estUnLot(groupe.fil)
    const lots = presents.filter(unLot)
    if (lots.length === 0 || lots.length === presents.length) return this.passerEnsemble(presents)
    // Mêlés aux autres, les lots devraient eux aussi la suite entière : ils entrent entre eux, et d'abord.
    await this.passerEnsemble(lots)
    // Une seule reprise : un flot de lots ne doit pas laisser les autres fils dehors.
    const arrives = this.enAttente.get(cle) ?? []
    const nouveauxLots = arrives.filter(unLot)
    this.enAttente.set(
      cle,
      arrives.filter((present) => !nouveauxLots.includes(present))
    )
    await this.passerEnsemble(nouveauxLots)
    await this.passerEnsemble(presents.filter((present) => !lots.includes(present)))
  }

  /** En un seul groupe si possible, sinon un par un. */
  private async passerEnsemble(presents: readonly EnAttente[]): Promise<void> {
    const faits = new Map<EntreeAnonyme, IssueEnGroupe>()
    const groupables = presents.flatMap(({ groupe }) => (groupe ? [groupe] : []))
    if (this.controle && groupables.length > 1) {
      try {
        await faireEntrerEnsemble(groupables, this.controle, faits)
      } catch (erreur) {
        console.warn('[publication] entrée groupée impossible, un par un :', erreur)
      }
      for (const { groupe, rendre } of presents) {
        const issue = groupe && faits.get(groupe)
        if (issue) rendre(issue)
      }
    }
    for (const { groupe, entrerSeul, rendre } of presents) {
      if (groupe && faits.has(groupe)) continue
      await entrerSeul().then(
        (resultat) => rendre({ resultat }),
        (erreur: unknown) => rendre({ erreur })
      )
    }
  }
}

/**
 * Les entrées dans la branche d'un projet, contrôles compris : celles des fils de chat et celles des runs.
 * Une seule file pour les deux, car chaque entrée fait avancer la branche et périmerait les contrôles en
 * cours de toutes les autres, qui se rejoueraient en entier.
 */
export const entreesParProjet = new EntreesDuProjet()

/**
 * Ce qui désigne le projet d'un dossier : son dépôt git principal. Une copie de fil partage les branches de
 * son dépôt, elle a donc la même clé ; un dossier sans git lisible se désigne lui-même.
 */
export function cleDuProjet(dossier: string): string {
  const depot = depotPrincipalSurDisque(dossier) ?? dossier
  try {
    return formeDuChemin(realpathSync.native(depot))
  } catch {
    return formeDuChemin(depot)
  }
}
