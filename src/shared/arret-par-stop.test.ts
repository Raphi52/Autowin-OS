import { describe, expect, it } from 'vitest'
import {
  MOTIF_STOP_DU_CHAT,
  constatTourArrete,
  estArretParStop,
  interruptionSansDefaut,
  motifArretDuTour,
  motifArreterUnFil
} from './arret-par-stop'

describe('estArretParStop — un appel coupé par le bouton Stop du chat', () => {
  it('reconnaît l’erreur d’abort réelle de conv-955, même enveloppée par la phase', () => {
    expect(
      estArretParStop(
        "Phase clean — appel du rôle subagent INTERROMPU avant sa fin : [abort] claude CLI interrompu : arret demande par l'utilisateur (Stop du chat)\nlast-event=none\nstderr=none."
      )
    ).toBe(true)
    expect(estArretParStop(`[abort] codex exec interrompu : ${MOTIF_STOP_DU_CHAT}`)).toBe(true)
  })

  it('ne prend pas un autre arrêt pour un Stop', () => {
    expect(
      estArretParStop(
        '[abort] claude CLI interrompu : remplacee par un nouveau lancement sur la meme conversation'
      )
    ).toBe(false)
    expect(
      estArretParStop(
        '[abort] claude CLI interrompu : filet de crash : exception non catchee dans le process principal'
      )
    ).toBe(false)
    expect(
      estArretParStop("[abort] claude CLI interrompu : raison non rapportee par l'appelant")
    ).toBe(false)
  })

  it('en parallèle, ne dit Stop que si CHAQUE modèle a été coupé par le Stop', () => {
    const tete = "Fan-out build (rôle subagent) : aucun modèle n'a produit de sortie"
    const coupe = (modele: string) =>
      `• ${modele} : [abort] ${modele} interrompu : ${MOTIF_STOP_DU_CHAT}\nlast-event=none\nstderr=none`
    expect(estArretParStop([tete, coupe('claude'), coupe('codex')].join('\n'))).toBe(true)
    expect(
      estArretParStop([tete, coupe('claude'), '• codex (gpt-5.6) : usage limit reached'].join('\n'))
    ).toBe(false)
  })

  it('ne prend pas une citation du motif pour un Stop — il faut la signature de l’émetteur', () => {
    expect(estArretParStop(`Le grep trouve « ${MOTIF_STOP_DU_CHAT} » dans index.ts`)).toBe(false)
    expect(
      estArretParStop(`[abort] claude CLI interrompu : ${MOTIF_STOP_DU_CHAT} puis autre chose`)
    ).toBe(false)
    expect(estArretParStop(`• codex : quota\n• claude : ${MOTIF_STOP_DU_CHAT}`)).toBe(false)
    expect(estArretParStop(undefined)).toBe(false)
    expect(estArretParStop('')).toBe(false)
  })
})

/**
 * UN RUN COUPÉ PAR UNE LIMITE D'USAGE OU PAR UN ARRÊT VOULU N'A RIEN DE DÉFECTUEUX.
 *
 * Relevé du 05 au 07/11/2026 : dix demandes notées « refusé — échec : Fan-out build (rôle subagent) :
 * aucun modèle n'a produit de sortie ». Aucune n'était une panne : huit butaient sur la limite de
 * 5 heures du compte Claude, deux avaient été coupées par un autre fil (`arreter_un_fil`). Les textes
 * ci-dessous sont recopiés des journaux de tour de ces demandes.
 */
describe('interruptionSansDefaut — limite d’usage ou arrêt voulu, pas une panne', () => {
  const tete = "Fan-out build (rôle subagent) : aucun modèle n'a produit de sortie"
  const QUOTA_REEL = `${tete}\n• claude (claude-opus-5-5) : Claude a interrompu l'appel : You've hit your 5-hour limit · resets 12:50pm (Europe/Paris)`
  const ARRET_PAR_UN_FIL_HISTORIQUE = `${tete}\n• claude (claude-opus-5-5) : arret demande par conv-1667 (arreter_un_fil) : Lot 2 parti sans le code du lot 1 (resté dans sa copie, bloqué par le contrôle final) : il le referait en double et serait bloqué pareil.`

  it('la limite d’usage réelle d’un fan-out', () => {
    expect(interruptionSansDefaut(QUOTA_REEL)).toBe('limite-d-usage')
  })

  it('l’arrêt d’un fil par un autre, sous sa forme historique sans signature', () => {
    expect(interruptionSansDefaut(ARRET_PAR_UN_FIL_HISTORIQUE)).toBe('arret-voulu')
  })

  it('l’arrêt d’un fil par un autre, signé par l’émetteur d’abort, même enveloppé par la phase', () => {
    const motif = motifArreterUnFil('conv-1667', 'Lot 5 parti sans le pont IPC du lot 1')
    expect(
      interruptionSansDefaut(`[abort] appel provider interrompu : ${motif}\nlast-event=none`)
    ).toBe('arret-voulu')
    expect(
      interruptionSansDefaut(
        `Phase build — appel du rôle subagent INTERROMPU avant sa fin : [abort] claude CLI interrompu : ${motif}\nlast-event=none\nstderr=none.`
      )
    ).toBe('arret-voulu')
    expect(
      interruptionSansDefaut(
        `${tete}\n• claude (claude-opus-5-5) : [abort] appel provider interrompu : ${motif}`
      )
    ).toBe('arret-voulu')
  })

  it('le bouton Stop du chat est aussi un arrêt voulu', () => {
    expect(
      interruptionSansDefaut(
        `${tete}\n• claude (opus) : [abort] claude CLI interrompu : ${MOTIF_STOP_DU_CHAT}`
      )
    ).toBe('arret-voulu')
  })

  it('un modèle sur sa limite et l’autre coupé par Stop : rien de défectueux', () => {
    expect(
      interruptionSansDefaut(
        `${QUOTA_REEL}\n• codex (gpt-5.6) : [abort] codex exec interrompu : ${MOTIF_STOP_DU_CHAT}`
      )
    ).toBe('limite-d-usage')
  })

  it('une vraie panne reste une panne — discriminants', () => {
    expect(
      interruptionSansDefaut(
        `${tete}\n• codex (gpt-5.6) : codex non authentifié — lance \`codex login\``
      )
    ).toBeUndefined()
    expect(
      interruptionSansDefaut(
        `${tete}\n• claude (claude-opus-5-5) : Claude a interrompu l'appel : error_during_execution · 0.0000 USD`
      )
    ).toBeUndefined()
    // Un modèle en panne à côté d'un modèle sur sa limite : la panne ne se cache pas.
    expect(
      interruptionSansDefaut(`${QUOTA_REEL}\n• codex (gpt-5.6) : codex CLI exit 1`)
    ).toBeUndefined()
    // Un abort pour une autre raison (relance, filet de crash) n'est pas un arrêt voulu.
    expect(
      interruptionSansDefaut(
        `${tete}\n• claude (opus) : [abort] claude CLI interrompu : remplacee par un nouveau lancement sur la meme conversation`
      )
    ).toBeUndefined()
    expect(interruptionSansDefaut(undefined)).toBeUndefined()
    expect(interruptionSansDefaut('')).toBeUndefined()
  })

  it('une CITATION du motif d’arrêt n’est pas un arrêt — il faut l’émetteur', () => {
    expect(
      interruptionSansDefaut(
        `${tete}\n• claude (opus) : le test cherche « arret demande par conv-1 (arreter_un_fil) : x » et échoue`
      )
    ).toBeUndefined()
    expect(
      interruptionSansDefaut(
        'Le grep trouve « arret demande par conv-1 (arreter_un_fil) : x » dans un fichier'
      )
    ).toBeUndefined()
  })
})

describe('motifArretDuTour — sépare fermeture app, bouton Stop, quota et erreur modèle', () => {
  it('classe fermeture/redémarrage de l’app distinctement', () => {
    expect(motifArretDuTour({ status: 'interrupted' })).toBe('fermeture-app')
    expect(
      motifArretDuTour({
        status: 'interrupted',
        texte: 'run f0c2b4ec interrompu — l’application a été fermée'
      })
    ).toBe('fermeture-app')
    expect(
      motifArretDuTour({
        status: 'interrupted',
        error: "[abort] claude CLI interrompu : fermeture de l'application"
      })
    ).toBe('fermeture-app')
    expect(constatTourArrete('fermeture-app')).toBe('tour arrêté avant la fin (fermeture de l’app)')
  })

  it('classe le clic Arrêter (bouton Stop) et arreter_un_fil distinctement', () => {
    expect(motifArretDuTour({ status: 'cancelled' })).toBe('bouton-stop')
    expect(
      motifArretDuTour({
        status: 'interrupted',
        error: `[abort] claude CLI interrompu : ${MOTIF_STOP_DU_CHAT}`
      })
    ).toBe('bouton-stop')
    expect(
      motifArretDuTour({
        status: 'interrupted',
        texte: 'Tour arrêté (bouton Stop) avant toute réponse — rien n’a été exécuté.'
      })
    ).toBe('bouton-stop')
    expect(constatTourArrete('bouton-stop')).toBe('tour arrêté avant la fin (bouton Stop)')
  })

  it('classe une limite de quota/usage distinctement (compte, modèle ou agy)', () => {
    expect(
      motifArretDuTour({
        status: 'interrupted',
        error: 'agy : Individual quota reached. Please upgrade your subscription.'
      })
    ).toBe('limite-quota')
    expect(
      motifArretDuTour({
        status: 'cancelled',
        erreursActions: ["You've hit your 5-hour limit · resets 11pm (Europe/Paris)"]
      })
    ).toBe('limite-quota')
    expect(
      motifArretDuTour({
        status: 'failed',
        error: "You've reached your Opus limit. Switch to another model."
      })
    ).toBe('limite-quota')
    expect(constatTourArrete('limite-quota')).toBe('tour arrêté avant la fin (limite de quota)')
  })

  it('classe une coupure ou erreur du modèle distinctement', () => {
    expect(
      motifArretDuTour({
        status: 'interrupted',
        error: 'agy : entrée ACP vide'
      })
    ).toBe('erreur-modele')
    expect(
      motifArretDuTour({
        status: 'interrupted',
        erreursActions: [
          "Fan-out build (rôle subagent) : aucun modèle n'a produit de sortie\n• agy : entrée ACP vide"
        ]
      })
    ).toBe('erreur-modele')
    expect(motifArretDuTour({ status: 'failed', error: 'Claude CLI exit 1' })).toBe('erreur-modele')
    expect(constatTourArrete('erreur-modele')).toBe('tour arrêté avant la fin (erreur du modèle)')
  })

  it('discriminants : la prose du modèle citant quota ou Stop ne masque pas une fermeture app, et un tour completed n’a aucun motif', () => {
    expect(
      motifArretDuTour({
        status: 'interrupted',
        texte:
          'Analyse en cours : le bouton Stop et les messages quota exceeded doivent être traités.'
      })
    ).toBe('fermeture-app')
    expect(motifArretDuTour({ status: 'completed' })).toBeUndefined()
  })
})
