/**
 * LES CANAUX DES FILS PARTAGÉS (plan « Vue Équipe », lot 1).
 *
 * Mes fils partent sur le partage du Board (`board/fils-partages.ts`), ceux des collègues en sont
 * relus. Cinq canaux :
 *  - `os:fils-collegues` : pour chaque collègue, son compte, son nom, l'index de ses fils, son quota
 *    et l'erreur éventuelle ; plus l'état de l'écriture de MES fils (interrupteur, dernier
 *    passage, échec) et mon propre quota ;
 *  - `os:fil-collegue` : un fil entier d'un collègue, `null` s'il est absent ou illisible ;
 *  - `os:fil-collegue:importer` : « Importer chez moi », son fil copié dans MA liste ;
 *  - `os:fil-collegue:regler` : le modèle ou le compte que je choisis pour son fil, déposé pour son
 *    Autowin qui l'applique (`reglages-entre-postes.ts`) ; les choix des collègues pour MES fils
 *    sont relevés et appliqués ici ;
 *  - `os:fils-partage:partager` : l'interrupteur « Partager mes fils », rangé dans le réglage du
 *    Board ; rend l'état du dossier du Board, que les réglages affichent déjà.
 * Rien ici ne lève sur un partage injoignable : l'erreur est rendue, la vue l'affiche.
 */
import { basename } from 'node:path'
import { ipcMain } from 'electron'
import type { EtatDuDossierDuBoard } from '../../shared/board-dossier'
import type {
  FilDeLIndex,
  FilPartage,
  FilsDesCollegues,
  LotDuFilPartage,
  ModeleDuFilPartage,
  ReglagesDuPoste,
  ResultatDeReglage,
  ProjetDuFilPartage,
  QuotaDuPoste,
  ResultatCopieDUnFil
} from '../../shared/fils-partages'
import type { DossierDuBoard } from '../board/board-dossier'
import {
  copierUnFilDeCollegue,
  creerLecteurDesFilsCollegues,
  creerPartageDesFils,
  type CopieDUnFilDeCollegue,
  type PartageDesFils,
  type ResumeDUnFilAPartager,
  type SourceDesFils
} from '../board/fils-partages'
import { creerReglagesEntrePostes } from '../board/reglages-entre-postes'
import { assertTrustedRendererSender } from './ipc-senders'

export function registerFilsPartagesIpc<R extends ResumeDUnFilAPartager>(deps: {
  dossierDuBoard: Pick<DossierDuBoard, 'etat' | 'nomDuPoste' | 'choisirPartageFils'>
  /** Le sous-dossier du poste (`sousDossierDuPoste`), le même que celui de `board.json`. */
  sousDossier: string
  conversations: SourceDesFils<R>
  /** Le projet du fil, calculé comme sur le Board : même clé que les projets partagés. */
  projetDuFil: (resume: R) => ProjetDuFilPartage | undefined
  /** Résolue quand tous les fils sont chargés : avant, un fil archivé passerait pour retiré. */
  filsCharges: Promise<unknown>
  /** Mon quota, tel que ma barre le montre : déposé dans mon index, rendu à ma liste. */
  quota: () => QuotaDuPoste | undefined
  /** Le plan dont le fil est un lot : chez les collègues, ses lots se rangent sous son chef. */
  lotDuFil: (conversationId: string) => LotDuFilPartage | undefined
  /** Le dossier d'un collègue sur ce poste, s'il y est (`dossierIciSansDemander`). */
  dossierIci: (chemin: string) => string | undefined
  /** Le modèle IA d'un fil neuf : celui de l'orchestrateur, comme « Nouveau fil ». */
  fournisseur: () => string
  /** Crée le fil copié dans ma liste (`importerTranscript`) et redessine la liste. */
  importerUnFil: (copie: CopieDUnFilDeCollegue) => { id: string; title: string }
  /** Le modèle et le compte que le fil s'est choisis : l'en-tête de son fil chez un collègue. */
  reglageDuFil: (resume: R) => Pick<FilDeLIndex, 'modele' | 'compte'> | undefined
  /** Mon modèle par défaut, mes comptes Claude (sans adresse) et mes fournisseurs. */
  reglagesDuPoste: () => ReglagesDuPoste
  /** Le dossier de données du poste : le journal des réglages reçus des collègues. */
  donnees: string
  /** Pose le modèle d'un de MES fils, choisi par un collègue ; lève s'il est inconnu ici. */
  appliquerModele: (conversationId: string, modele: ModeleDuFilPartage | null) => Promise<void>
  /** Pose le compte Claude d'un de MES fils, choisi par un collègue ; lève s'il est inconnu ici. */
  appliquerCompte: (conversationId: string, compte: string | null) => void
}): PartageDesFils {
  const { dossierDuBoard } = deps
  const partage = creerPartageDesFils<R>({
    sousDossier: deps.sousDossier,
    source: deps.conversations,
    projetDuFil: deps.projetDuFil,
    quota: deps.quota,
    lotDuFil: deps.lotDuFil,
    reglageDuFil: deps.reglageDuFil,
    reglagesDuPoste: deps.reglagesDuPoste,
    // Relu à chaque passage : un projet coché, un nom ou un dossier changé compte aussitôt.
    reglage: () => {
      const etat = dossierDuBoard.etat()
      const { compte, nom } = dossierDuBoard.nomDuPoste()
      return {
        dossier: etat.dossier,
        projets: etat.projets ?? null,
        partager: etat.partagerFils !== false,
        poste: { compte, nom }
      }
    }
  })
  // Même dossier et même poste que la relecture des Boards : le nôtre est la cible, on ne le relit pas.
  const ou = (): { dossier: string; poste: string } | null => {
    const { dossier, cible } = dossierDuBoard.etat()
    return dossier && cible ? { dossier, poste: basename(cible) } : null
  }
  const lecteur = creerLecteurDesFilsCollegues({ ou })
  // Les choix des collègues pour MES fils : appliqués sans demander, à un fil que je partage.
  const reglages = creerReglagesEntrePostes({
    ou,
    nom: () => dossierDuBoard.nomDuPoste().nom,
    donnees: deps.donnees,
    filPartage: (conversationId) => partage.partageLeFil(conversationId),
    appliquerModele: deps.appliquerModele,
    appliquerCompte: deps.appliquerCompte,
    // Mon index repart : le collègue voit son choix pris dans l'en-tête de mon fil.
    applique: () => partage.reglageChange()
  })
  void deps.filsCharges
    .catch(() => undefined)
    .then(() => {
      partage.demarrer()
      reglages.demarrer()
    })

  ipcMain.handle('os:fils-collegues', async (event): Promise<FilsDesCollegues> => {
    assertTrustedRendererSender(event, 'Fils des collègues')
    // `lireIndex` ne lève jamais : un partage injoignable rend une liste vide avec l'erreur.
    const lu = await lecteur.lireIndex()
    const quota = deps.quota()
    return { ...lu, partage: partage.etat(), ...(quota ? { quota } : {}) }
  })

  ipcMain.handle(
    'os:fil-collegue',
    (event, compte: unknown, conversationId: unknown): Promise<FilPartage | null> => {
      assertTrustedRendererSender(event, 'Fils des collègues')
      // Le compte et l'id sont revalidés sur leur forme : aucun `..` ni chemin absolu ne passe.
      return lecteur.lireFil(compte, conversationId)
    }
  )

  ipcMain.handle(
    'os:fil-collegue:importer',
    (event, compte: unknown, conversationId: unknown): Promise<ResultatCopieDUnFil> => {
      assertTrustedRendererSender(event, 'Fils des collègues')
      return copierUnFilDeCollegue(
        { lecteur, dossierIci: deps.dossierIci, importer: deps.importerUnFil },
        compte,
        conversationId,
        deps.fournisseur()
      )
    }
  )

  ipcMain.handle(
    'os:fil-collegue:regler',
    (
      event,
      compte: unknown,
      conversationId: unknown,
      changement: unknown
    ): Promise<ResultatDeReglage> => {
      assertTrustedRendererSender(event, 'Fils des collègues')
      // Le compte, l'id et le changement sont revalidés : aucun chemin ni champ inconnu ne passe.
      return reglages.envoyer(compte, conversationId, changement)
    }
  )

  ipcMain.handle(
    'os:fils-partage:partager',
    async (event, actif: unknown): Promise<EtatDuDossierDuBoard> => {
      assertTrustedRendererSender(event, 'Fils des collègues')
      if (typeof actif !== 'boolean') return dossierDuBoard.etat()
      const etat = await dossierDuBoard.choisirPartageFils(actif)
      // Coupé : l'index vide part, et mes fils sont retirés, au prochain passage permis.
      partage.reglageChange()
      return etat
    }
  )

  return partage
}
