import { afterEach, describe, expect, it, vi } from 'vitest'
import { bancTourDeChat } from '../chat/banc-tour-de-chat.test-helpers'
import { motifInactivite, terminalDuTour } from '../chat/chat-turn-arret'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resteADire } from './turn-closing'
import { appendTurnEvent, listUnfinishedTurns, readTurnJournal } from './turn-journal'
import { EvenementsDuPilote, JournalDuTour, ParoleDuPilote } from '../chat/pilot-evenements'
import type { ChatTurnEvent } from '../../shared/chat-turn'
import type { PilotEvent } from '../agent-pilot/agent-pilot'

vi.mock('electron', () => ({
  BrowserWindow: { getAllWindows: () => [] },
  app: { getPath: () => '', isPackaged: false, getVersion: () => '0.0.0' }
}))
vi.mock('../app/renderer-emit', () => ({ emitToLiveWindows: () => undefined }))
vi.mock('../activity/conv-activity', async (charger) => ({
  ...(await charger<typeof import('../activity/conv-activity')>()),
  appendConvActivity: () => undefined
}))

/**
 * TOUR ZOMBIE — un tour qui échoue doit se CONCLURE, jamais disparaître.
 *
 * Constaté en réel le 2026-07-29 : une erreur d'API répétée (filtre de contenu) fait jeter le pilote
 * après 2 tentatives. Le `catch` de `os:pilotChat` écrivait alors l'état terminal dans le STORE mais
 * PAS dans le journal fichier — le tour restait « inachevé » indéfiniment et la reprise automatique le
 * rejouait à chaque démarrage. Journal observé : ['delta','stream-reset','delta'], aucun terminal.
 *
 * Deuxième piège, attrapé en vérifiant : le store dit `failed`, le journal listait `error` parmi ses
 * kinds terminaux. Écrire `failed` sans l'ajouter à cette liste aurait donné un correctif INOPÉRANT.
 */
let root = mkdtempSync(join(tmpdir(), 'turn-terminal-'))
afterEach(() => {
  rmSync(root, { recursive: true, force: true })
  root = mkdtempSync(join(tmpdir(), 'turn-terminal-'))
})

const started = (conv: string, turn: string): void => {
  appendTurnEvent(root, conv, turn, { kind: 'delta', text: 'début…', at: 1 })
}

/** Le vrai répartiteur d'évènements du tour et le vrai journal ; `recus` = le fil enregistré, `diffuses` = le fil vivant. */
function tourObserve(racine: string): {
  evenements: EvenementsDuPilote
  recus: ChatTurnEvent[]
  diffuses: PilotEvent[]
} {
  const recus: ChatTurnEvent[] = []
  const diffuses: PilotEvent[] = []
  const cible: Partial<ConstructorParameters<typeof EvenementsDuPilote>[0]> = {
    conversationId: 'conv-1',
    turnId: 'turn-x',
    turnStartedAtMs: 0,
    journal: new JournalDuTour(racine, 'conv-1', 'turn-x'),
    parole: new ParoleDuPilote(''),
    memoire: {
      recevoir: (pilotEvent) => ({ pilotEvent, versLeDecodage: false }),
      vider: () => undefined,
      raisonnement: ''
    },
    trace: { traceActionIndex: 0, conclure: () => undefined, recevoir: () => undefined } as never,
    depenses: {} as never,
    incidents: {
      activeChatTurns: { wasDeliberatelyStopped: () => false } as never,
      notifyWatchdogWorkflowIncident: () => undefined
    },
    actif: () => true,
    appliquer: (evenement) => void recus.push(evenement),
    diffuser: (evenement) => void diffuses.push(evenement),
    signeDeVie: () => 1,
    noterGeste: () => undefined,
    relancer: () => undefined
  }
  return { evenements: new EvenementsDuPilote(cible as never), recus, diffuses }
}

describe('un tour ÉCHOUÉ n’est plus zombie', () => {
  it('sans événement terminal, le tour est bien signalé inachevé (le symptôme)', () => {
    started('conv-1', 'turn-a')
    appendTurnEvent(root, 'conv-1', 'turn-a', { kind: 'stream-reset', at: 2 })
    expect(listUnfinishedTurns(root).map((t) => t.turnId)).toEqual(['turn-a'])
  })

  it('`failed` CLÔTURE le tour (vocabulaire du store)', () => {
    started('conv-1', 'turn-b')
    appendTurnEvent(root, 'conv-1', 'turn-b', { kind: 'failed', error: 'API Error', at: 3 })
    expect(listUnfinishedTurns(root)).toEqual([])
  })

  it('`error` CLÔTURE aussi (vocabulaire du flux d’événements)', () => {
    started('conv-1', 'turn-c')
    appendTurnEvent(root, 'conv-1', 'turn-c', { kind: 'error', at: 3 })
    expect(listUnfinishedTurns(root)).toEqual([])
  })

  it('`cancelled` et `done` restent terminaux (non-régression)', () => {
    started('conv-1', 'turn-d')
    appendTurnEvent(root, 'conv-1', 'turn-d', { kind: 'cancelled', at: 3 })
    started('conv-1', 'turn-e')
    appendTurnEvent(root, 'conv-1', 'turn-e', { kind: 'done', at: 3 })
    expect(listUnfinishedTurns(root)).toEqual([])
  })

  it('un tour échoué et un tour vivant coexistent sans confusion', () => {
    started('conv-1', 'turn-mort')
    appendTurnEvent(root, 'conv-1', 'turn-mort', { kind: 'failed', error: 'boom', at: 3 })
    started('conv-1', 'turn-vivant')
    expect(listUnfinishedTurns(root).map((t) => t.turnId)).toEqual(['turn-vivant'])
  })
})

/**
 * Contrat de CÂBLAGE : le `catch` du handler doit écrire dans les DEUX destinations. Sans l'écriture
 * fichier, la détection ci-dessus ne verrait jamais l'état terminal.
 */
describe('câblage — le catch de pilotChat écrit l’état terminal au journal', () => {
  it('écrit dans le store ET dans le journal fichier', () => {
    started('conv-1', 'turn-x')
    const { evenements, recus } = tourObserve(root)
    evenements.interrompre({ kind: 'failed', error: 'API Error' }, true)
    expect(recus).toEqual([{ kind: 'failed', error: 'API Error' }])
    expect(listUnfinishedTurns(root)).toEqual([])
  })

  it('l’écriture de trace ne masque JAMAIS l’erreur d’origine', async () => {
    // Un FICHIER à la place du dossier des journaux : toute écriture y échoue.
    const impossible = join(root, 'pas-un-dossier')
    writeFileSync(impossible, '')
    const { evenements, recus } = tourObserve(impossible)
    expect(() => evenements.interrompre({ kind: 'failed', error: 'boom' }, true)).not.toThrow()
    expect(recus).toEqual([{ kind: 'failed', error: 'boom' }])
    // Le tour entier, joué par le vrai code : l'erreur du modèle remonte quand même à l'appelant.
    const { resultat } = await bancTourDeChat(impossible).jouer('Relis le bilan', () => {
      throw new Error('panne du modèle')
    })
    expect(resultat).toMatchObject({ ok: false, cancelled: false })
    expect(resultat.error).toContain('panne du modèle')
  })

  it('distingue une ANNULATION d’un ÉCHEC', async () => {
    // Le tour rend et enregistre le verdict de ce juge, qu'il soit arrêté ou qu'il casse.
    const banc = bancTourDeChat(root)
    const arrete = await banc.jouer('Relis le bilan', () => {
      banc.actifs.abort(banc.fil, 'user')
      throw new Error('coupé par l’arrêt')
    })
    expect(arrete.resultat).toMatchObject({ ok: true, cancelled: true })
    expect(arrete.lignes().at(-1)).toMatchObject({ kind: 'cancelled' })
    const casse = await banc.jouer('Relis le bilan', () => {
      throw new Error('boum')
    })
    expect(casse.resultat).toMatchObject({ ok: false, cancelled: false })
    expect(casse.lignes().at(-1)).toMatchObject({ kind: 'failed', error: 'boum' })
    // Un stop VOULU par l'utilisateur reste une annulation.
    expect(terminalDuTour({ aborted: true, reason: 'user' })).toEqual({ kind: 'cancelled' })
    // Une coupure qui porte une cause machine est un ECHEC, et voyage AVEC son motif.
    // Depuis la suppression du plafond de cout du tour (2026-09-16), cette cause est le veilleur.
    const motif = motifInactivite(1_200_000)
    expect(terminalDuTour({ aborted: true, reason: motif })).toEqual({
      kind: 'failed',
      error: motif
    })
    // Une erreur ordinaire (pas d'abort) est un echec qui porte son message.
    expect(
      terminalDuTour({ aborted: false, reason: undefined, erreur: new Error('boum') })
    ).toEqual({ kind: 'failed', error: 'boum' })
  })
})

/**
 * TEXTE DE CLOTURE — produire l'information puis la perdre a la frontiere de persistance.
 *
 * Constate en essai reel (2026-07-29) : le chemin direct `orchestrate` emet sa carte de livraison
 * (statut, cout, run, resultat) UNIQUEMENT dans le `done`. Comme seul `sessionId` etait persiste, la
 * carte etait calculee puis JETEE et le fil ne gardait que « [a execute orchestrate] ». Le meme
 * patron que le cout jete : l'information existe, elle n'arrive jamais a l'utilisateur.
 */
describe('cablage — le texte du `done` atterrit dans le message', () => {
  it('persiste le texte de cloture quand rien n’a ete streame', () => {
    const { evenements, recus, diffuses } = tourObserve(root)
    evenements.recevoir({ kind: 'done', text: 'Carte de livraison' })
    const carte = expect.objectContaining({ kind: 'delta', text: 'Carte de livraison' })
    expect(recus).toContainEqual(carte)
    // Le fil vivant ne lit pas le texte d'un `done` : sans ce delta, il reste muet jusqu'à une relecture.
    expect(diffuses).toContainEqual(carte)
    expect(recus.at(-1)?.kind).toBe('done')
  })

  /*
   * L'ANCIEN VETO EST PARTI, et c'est le fond du correctif du 2026-09-11.
   * `shouldPersistClosingText` refusait tout texte final des qu'un delta avait ete vu dans le tour.
   * Un tour qui parle ENTRE ses appels d'outils perdait donc son compte-rendu. La decision se prend
   * desormais sur le CONTENU : on publie ce qui n'a pas encore ete dit, et rien d'autre.
   */
  it('conserve une cloture structuree meme apres un preambule deja diffuse', () => {
    expect(resteADire('preambule\n\nverdict final', 'preambule')).toBe('verdict final')
  })

  it('ne duplique pas le done conversationnel ordinaire deja diffuse', () => {
    expect(resteADire('deja dit', 'deja dit')).toBe('')
    expect(resteADire('texte neuf', '')).toBe('texte neuf')
  })

  it('ecrit aussi au journal du tour (une reprise doit retrouver la conclusion)', () => {
    const { evenements } = tourObserve(root)
    evenements.recevoir({ kind: 'done', text: 'Carte de livraison' })
    const lignes = readTurnJournal(root, 'conv-1', 'turn-x')
    const conclusion = lignes.findIndex(
      (l) => l.kind === 'delta' && l.text === 'Carte de livraison'
    )
    expect(conclusion).toBeGreaterThan(-1)
    // La conclusion AVANT le terminal : une coupure entre les deux garde le texte.
    expect(lignes.findIndex((l) => l.kind === 'done')).toBeGreaterThan(conclusion)
  })
})
