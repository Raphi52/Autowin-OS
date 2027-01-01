import { describe, expect, it } from 'vitest'
import { canauxDuTourEnCours } from './banc-des-canaux.test-helpers'
import { abortFailure, abortReasonText } from '../providers/abort-diagnostic'
import { MOTIF_STOP_DU_CHAT } from '../../shared/arret-par-stop'

/**
 * UNE ANNULATION DIT POURQUOI — jusqu'au message que l'utilisateur lit.
 *
 * Défaut mesuré le 2026-08-22. Un run de 28 min 33 s s'est terminé sur
 * « [abort] claude CLI interrompu : raison non rapportee par l'appelant », l'utilisateur a demandé
 * pourquoi, et l'application ne pouvait pas répondre. Le diagnostic proposait même une hypothèse
 * FAUSSE (« vérifie qu'un second lancement n'a pas interrompu le premier ») que le ledger réfute :
 * une seule commande `orchestrate` ce jour-là à cette heure.
 *
 * La cause était une asymétrie d'une ligne : `os:pilotChat:cancel` passait bien `'user'` au tour de
 * chat, puis appelait `bus.abortOrchestration(convId)` SANS argument — et c'est ce second signal que
 * le provider observe. L'information existait, elle était jetée au passage de frontière.
 *
 * C'est le même défaut que celui raconté par l'en-tête de `providers/abort-diagnostic.ts`
 * (« AbortSignal porte pourtant reason : la réponse était là, personne ne la lisait »), une couche
 * plus haut. Ce test garde les deux bouts : la fonction qui lit la raison, et le fait qu'aucun
 * appelant ne puisse plus l'omettre.
 */
describe('une annulation d orchestration dit pourquoi', () => {
  it('la raison traverse le signal jusqu au message lu par l utilisateur', () => {
    const controller = new AbortController()
    controller.abort("arret demande par l'utilisateur (Stop du chat)")
    const message = abortFailure('claude CLI', controller.signal).message
    expect(message).toContain("arret demande par l'utilisateur")
    // Et surtout : le message qui a laissé l'utilisateur sans réponse ne doit plus apparaître.
    expect(message).not.toContain('raison non rapportee')
  })

  it('un abort SANS raison reste signalé comme tel, il n invente rien', () => {
    // La contrepartie : on ne remplace pas une absence par une cause plausible. C'est exactement
    // l'erreur que le diagnostic a commise en suggérant un second lancement.
    const controller = new AbortController()
    controller.abort()
    expect(abortReasonText(controller.signal)).toBeUndefined()
    expect(abortFailure('claude CLI', controller.signal).message).toContain('raison non rapportee')
  })

  it.each([
    ['os:pilotChat:cancel', MOTIF_STOP_DU_CHAT],
    ['os:orchestrate:cancel', "arret demande par l'utilisateur (Stop de l'orchestration)"]
  ])('%s coupe le run en vol et lui dit pourquoi', async (canal, motif) => {
    const { bus, ecran, fil } = canauxDuTourEnCours()
    const run = bus.registerOrchestration(fil)
    expect(await ecran(canal, fil)).toEqual({ ok: true })
    // Ce que lit le fournisseur, donc ce que l'utilisateur verra.
    expect(abortReasonText(run.signal)).toBe(motif)
    expect(abortFailure('claude CLI', run.signal).message).toContain(motif)
  })

  it('un run remplacé par un second lancement le dit aussi', () => {
    const { bus, fil } = canauxDuTourEnCours()
    const premier = bus.registerOrchestration(fil)
    bus.registerOrchestration(fil)
    expect(abortReasonText(premier.signal)).toMatch(/nouveau lancement/)
  })

  it('le Stop du chat coupe aussi le tour, et rien d’autre que son fil', async () => {
    const { bus, ecran, fil, ouvrirUnTour } = canauxDuTourEnCours()
    const tour = ouvrirUnTour()
    const voisin = bus.registerOrchestration('autre-fil')
    expect(await ecran('os:pilotChat:cancel', fil)).toEqual({ ok: true })
    expect(tour.signal.reason).toBe('user')
    expect(voisin.signal.aborted).toBe(false)
  })

  it('le motif du Stop nomme son auteur et son bouton', () => {
    expect(MOTIF_STOP_DU_CHAT).toMatch(/utilisateur/)
    expect(MOTIF_STOP_DU_CHAT).toMatch(/Stop du chat/)
  })
})
