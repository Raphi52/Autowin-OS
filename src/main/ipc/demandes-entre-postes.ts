/**
 * LES CANAUX DES DEMANDES ENTRE POSTES (plan « Vue Équipe », lot 3).
 *
 * Écrire dans l'Autowin d'un collègue, et répondre à ceux qui écrivent dans le mien, par le partage
 * du Board (`board/demandes-entre-postes.ts`). Sept canaux, gardés dès leur première ligne :
 *  - `os:demandes-postes:envoyer` (compte, texte, cible) : dépose la demande dans MON sous-dossier ;
 *  - `os:demandes-postes:recues` : les demandes qui attendent, et mes réglages de l'accord ;
 *  - `os:demandes-postes:accepter` (compte, id) : lance le tour, puis répond « acceptee » ;
 *  - `os:demandes-postes:refuser` (compte, id) : répond « refusee », rien ne part ;
 *  - `os:demandes-postes:mes-envois` : mes demandes et ce que leurs destinataires en ont fait ;
 *  - `os:demandes-postes:autoriser` (compte, actif) : la liste LOCALE « autoriser sans demander » ;
 *  - `os:demandes-postes:tout-accepter` (actif) : le réglage LOCAL « tout accepter », vrai par défaut.
 * Et un événement vers la vue, `demandes-postes:recues`, quand les demandes en attente changent.
 * Rien ici ne lève sur un partage injoignable : l'erreur est rendue, la vue l'affiche.
 */
import { basename } from 'node:path'
import { BrowserWindow, ipcMain } from 'electron'
import type { DossierDuBoard } from '../board/board-dossier'
import {
  creerDemandesEntrePostes,
  ouvrirUnFilDuProjet,
  type DemandesEntrePostes,
  type EnvoiSuivi,
  type EtatDesDemandesRecues,
  type FilDuMagasin,
  type MagasinOuOuvrirUnFil,
  type ResultatDeDemande
} from '../board/demandes-entre-postes'
import { emitToLiveWindows } from '../app/renderer-emit'
import { assertTrustedRendererSender } from './ipc-senders'

/** Poussé à la vue quand les demandes en attente changent ; porte leur état entier. */
export const CANAL_DES_DEMANDES_RECUES = 'demandes-postes:recues'

export function registerDemandesEntrePostesIpc<R extends FilDuMagasin>(deps: {
  dossierDuBoard: Pick<DossierDuBoard, 'etat' | 'nomDuPoste'>
  /** Le dossier de données du poste : journal des demandes reçues, liste des autorisés. */
  donnees: string
  conversations: MagasinOuOuvrirUnFil<R> & { get: (id: string) => unknown }
  /** Le projet du fil, calculé comme sur le Board : même clé que celle des fils recopiés. */
  groupeDuFil: (fil: R) => { key: string; kind: string }
  /**
   * Lance un vrai tour dans un fil : `bus.lancerDansConversation`, câblé plus tard au démarrage,
   * donc relu à chaque acceptation.
   */
  lancer: (conversationId: string, prompt: string) => Promise<{ ok: boolean; error?: string }>
  /** Résolue quand tous les fils sont chargés : avant, un fil archivé passerait pour absent. */
  filsCharges: Promise<unknown>
  /** Un fil neuf vient d'être ouvert pour une demande : la liste des fils se redessine. */
  filOuvert: () => void
}): DemandesEntrePostes {
  const { dossierDuBoard, conversations } = deps
  const demandes = creerDemandesEntrePostes({
    // Même dossier et même sous-dossier que `board.json` : c'est là que les collègues me lisent.
    ou: () => {
      const { dossier, cible } = dossierDuBoard.etat()
      return dossier && cible ? { dossier, poste: basename(cible) } : null
    },
    nom: () => dossierDuBoard.nomDuPoste().nom,
    donnees: deps.donnees,
    filExiste: (id) => Boolean(conversations.get(id)),
    ouvrirFil: (projet, titre) => {
      const ouvert = ouvrirUnFilDuProjet(conversations, deps.groupeDuFil, projet, titre)
      if (ouvert.ok) deps.filOuvert()
      return ouvert
    },
    lancer: deps.lancer,
    signaler: (etat) =>
      emitToLiveWindows(BrowserWindow.getAllWindows(), CANAL_DES_DEMANDES_RECUES, etat)
  })
  void deps.filsCharges.catch(() => undefined).then(() => demandes.demarrer())

  ipcMain.handle(
    'os:demandes-postes:envoyer',
    (
      event,
      a: unknown,
      texte: unknown,
      cible: unknown
    ): Promise<ResultatDeDemande<{ id: string }>> => {
      assertTrustedRendererSender(event, 'Demandes entre postes')
      // Compte, texte et cible revalidés sur leur forme : aucun chemin ne sort de mon sous-dossier.
      return demandes.envoyer(a, texte, cible)
    }
  )

  ipcMain.handle('os:demandes-postes:recues', (event): Promise<EtatDesDemandesRecues> => {
    assertTrustedRendererSender(event, 'Demandes entre postes')
    return demandes.recues()
  })

  ipcMain.handle(
    'os:demandes-postes:accepter',
    (
      event,
      compte: unknown,
      id: unknown
    ): Promise<ResultatDeDemande<{ conversationId: string }>> => {
      assertTrustedRendererSender(event, 'Demandes entre postes')
      // Seule une demande déjà relue et en attente peut partir : la vue ne fournit aucun texte.
      return demandes.accepter(compte, id)
    }
  )

  ipcMain.handle(
    'os:demandes-postes:refuser',
    (event, compte: unknown, id: unknown): Promise<ResultatDeDemande> => {
      assertTrustedRendererSender(event, 'Demandes entre postes')
      return demandes.refuser(compte, id)
    }
  )

  ipcMain.handle(
    'os:demandes-postes:mes-envois',
    (event): Promise<{ envois: EnvoiSuivi[]; erreur?: string }> => {
      assertTrustedRendererSender(event, 'Demandes entre postes')
      return demandes.mesEnvois()
    }
  )

  ipcMain.handle(
    'os:demandes-postes:autoriser',
    (
      event,
      compte: unknown,
      actif: unknown
    ): Promise<ResultatDeDemande<{ autorises: string[] }>> => {
      assertTrustedRendererSender(event, 'Demandes entre postes')
      return demandes.autoriserSansDemander(compte, actif)
    }
  )

  ipcMain.handle(
    'os:demandes-postes:tout-accepter',
    (event, actif: unknown): Promise<ResultatDeDemande<{ toutAccepter: boolean }>> => {
      assertTrustedRendererSender(event, 'Demandes entre postes')
      // Seul un booléen compte ; n'écrit que le fichier des réglages, dans les données de l'app.
      return demandes.accepterToutSansDemander(actif)
    }
  )

  return demandes
}
