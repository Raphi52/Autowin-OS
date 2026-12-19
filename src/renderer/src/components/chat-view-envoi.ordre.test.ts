// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { CandidatsPickPanel } from './CandidatsPickPanel'
import { enqueueMessage } from './chat-view-file-attente'
import { brancherLeChatAuMontage } from './chat-view-montage'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agent, humain, monterLeBanc, piece, type BancDeLEnvoi } from './chat-view-envoi.harness'

/**
 * L'ORDRE DE L'ENVOI, FIGÉ. Écrit sur le code d'avant le découpage de `chat-view-envoi.ts`, rejoué
 * tel quel après : effets posés dans le même ordre, refs lues au dernier moment, mêmes gestes dans la
 * même suite, aucun rendu de plus. Un écart ici se relit comme un comportement changé, pas comme une
 * trace à mettre à jour.
 */
const SUITE = '✅ Fait\n1. Lecteur relu.\n\nAUTOWIN_PROMPT_V1: [90] Relance les tests du lecteur'
const ATTENTE =
  '✅ Fait\n1. Lancé.\n\nAUTOWIN_PROMPT_V1: [90] Quand D:\\Projet\\bilan.json existe, relis le bilan'

let banc: BancDeLEnvoi
beforeEach(() => {
  vi.useFakeTimers({
    toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval']
  })
  vi.setSystemTime(new Date('2026-12-17T08:00:00Z'))
  window.localStorage.clear()
})
afterEach(async () => {
  await banc?.demonter()
  vi.restoreAllMocks()
  vi.useRealTimers()
})

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const laisserFinir = (): Promise<void> =>
  act(async () => {
    for (let i = 0; i < 30; i++) await Promise.resolve()
  })

describe('montage', () => {
  it('pose et retire ses effets dans le même ordre, en un seul rendu', async () => {
    banc = monterLeBanc({ fils: { c1: [humain('Relis'), agent(SUITE)] }, occupes: ['c2'] })
    await banc.monter()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "addEventListener("autowin:lancer-en-fils")",
        "setInterval(4000)",
        "filesGelees.delete("c1", false)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "api.repriseEnAttente()",
      ]
    `)
    expect(banc.rendus).toBe(1)
    await banc.demonter()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "removeEventListener("autowin:lancer-en-fils")",
        "clearInterval()",
        "clearInterval()",
      ]
    `)
  })

  it('un rendu qui réveille tout : file, boucle, quota, autres fils, lots, dans cet ordre', async () => {
    const fini = (tour: string): ReturnType<typeof humain>[] => [
      humain('Relis le lecteur'),
      agent(SUITE, { turnId: tour })
    ]
    const entree = (text: string): never => ({ id: 1, text }) as never
    banc = monterLeBanc({
      fils: { c1: fini('t1'), c2: fini('t2'), c3: [] },
      armes: ['c1', 'c2'],
      occupes: ['c1', 'c2', 'c3'],
      files: { c1: [entree('En file')], c3: [entree('Lot 2')] }
    })
    await banc.monter()
    banc.hook.filsAvecLotsRef.current.add('c3')
    await banc.redessiner()
    for (const id of ['c1', 'c2', 'c3']) banc.ctx.busyConversationsRef.current.delete(id)
    banc.releve()
    await banc.redessiner()
    await laisserFinir()
    expect(
      banc.releve().filter((l) => /Interval|filesGelees|essais|suivies|verrous|modelQuotas/.test(l))
    ).toMatchInlineSnapshot(`
      [
        "clearInterval()",
        "clearInterval()",
        "filesGelees.delete("c1", false)",
        "verrous.add("c1")",
        "api.modelQuotas()",
        "setInterval(60000)",
        "suivies.delete("c1", true)",
        "suivies.delete("c2", true)",
        "essais.delete("c2", false)",
        "verrous.add("c2")",
        "verrous.add("c3")",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "verrous.delete("c2", true)",
        "verrous.delete("c2", false)",
        "verrous.delete("c3", true)",
        "verrous.delete("c3", false)",
      ]
    `)
  })

  it('garde les mêmes rappels d’un rendu à l’autre', async () => {
    banc = monterLeBanc()
    await banc.monter()
    const avant = { ...banc.hook }
    await banc.redessiner()
    const stables = Object.entries(banc.hook)
      .filter(([cle, valeur]) => valeur === avant[cle as keyof typeof avant])
      .map(([cle]) => cle)
    expect(stables.sort()).toMatchInlineSnapshot(`
      [
        "annulerEnvoi",
        "answerAsk",
        "doitAutoLancerCandidats",
        "filsAvecLotsRef",
        "handleFork",
        "handleModifier",
        "handleRevenir",
        "ouvrirLogin",
        "pickSuggestion",
        "planSelection",
        "refineResumeDraft",
        "sendRef",
        "submitBtw",
        "submitBtwRef",
      ]
    `)
    expect(Object.keys(banc.hook).sort()).toMatchInlineSnapshot(`
      [
        "annulerEnvoi",
        "answerAsk",
        "basculerModeAuto",
        "basculerModeAutoPour",
        "doitAutoLancerCandidats",
        "filsAvecLotsRef",
        "handleBtw",
        "handleFork",
        "handleModifier",
        "handleRevenir",
        "ouvrirLogin",
        "pickSuggestion",
        "planSelection",
        "queueCurrentMessage",
        "refineResumeDraft",
        "rendreLaFileAuComposer",
        "send",
        "sendRef",
        "stopPilotTurn",
        "submitBtw",
        "submitBtwRef",
        "tourEncoreVivant",
      ]
    `)
    expect(banc.rendus).toBe(2)
  })
})

describe('envoi d’un message tapé', () => {
  it('dans un fil existant : affiché d’abord, envoyé ensuite, clos en dernier', async () => {
    banc = monterLeBanc({
      fils: { c1: [humain('Avant'), agent('Répondu.', { messageId: 'm0' })] },
      saisie: 'Relis le lecteur',
      pieces: [piece('note.txt')]
    })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send())
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "verrous.add("c1")",
        "annulerRelanceProgrammee("c1")",
        "programmees.delete("c1", false)",
        "toursAuto.delete("c1", false)",
        "effacerArretAuto("c1")",
        "stopDemandes.delete("c1", false)",
        "journaliserSaisie("c1", "Relis le lecteur", "message")",
        "fils.set("c1", [U:"Avant", A:completed/fini text="Répondu.", U:"Relis le lecteur"+note.txt, A:streaming])",
        "publierFil("c1", [U:"Avant", A:completed/fini text="Répondu.", U:"Relis le lecteur"+note.txt, A:streaming])",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}])",
        "setConvs(fn)",
        "setDraftInput("c1", "")",
        "setDraftAttachments("c1", fn)",
        "  pièces du brouillon("c1", [])",
        "setDraftError("c1", null)",
        "followTailRef =(true)",
        "gesteLecteurRef =(false)",
        "dernierScrollTopRef =(42)",
        "setHasNewActivity(false)",
        "setScrolledAwayFromTail(false)",
        "positionARestaurerRef =(null)",
        "setAtterrissageDemande(fn)",
        "setConversationBusy("c1", true)",
        "fils.set("c1", [U:"Avant", A:completed/fini text="Répondu.", U:"Relis le lecteur"+note.txt, A:streaming])",
        "publierFil("c1", [U:"Avant", A:completed/fini text="Répondu.", U:"Relis le lecteur"+note.txt, A:streaming])",
        "setConversationBusy("c1", true)",
        "api.pilotChat([U:"Avant", A:sans-statut "Répondu.", U:"Relis le lecteur"+note.txt*], "c1")",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c1")",
        "patchLast("c1", A:interrupted/fini)",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
    expect(banc.rendus).toBe(1)
  })

  it('lit le fil courant AU DÉPART, pas celui du dernier rendu', async () => {
    banc = monterLeBanc({ fils: { c1: [], c2: [] } })
    await banc.monter()
    banc.ctx.activeRef.current = 'c2'
    banc.ctx.composerDraftKeyRef.current = 'c2'
    banc.releve()
    await act(async () => banc.hook.send('Relis'))
    expect(banc.releve().filter((l) => l.startsWith('api.pilotChat('))).toMatchInlineSnapshot(`
      [
        "api.pilotChat([U:"Relis"], "c2")",
      ]
    `)
  })

  it('dans un fil neuf : crée, règle, adopte, puis envoie', async () => {
    banc = monterLeBanc({ actif: null, fils: {}, saisie: 'Relis le lecteur' })
    banc.ctx.autoNouveauFilRef.current = true
    banc.ctx.dossierNouveauFilRef.current = 'D:\\Projet'
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send())
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "verrous.add("__new__")",
        "journaliserSaisie("nouvelle-conversation", "Relis le lecteur", "message")",
        "publierFil(null, [U:"Relis le lecteur", A:streaming])",
        "setDraftInput("__nouveau__", "")",
        "setDraftAttachments("__nouveau__", fn)",
        "  pièces du brouillon("__nouveau__", [])",
        "setDraftError("__nouveau__", null)",
        "followTailRef =(true)",
        "gesteLecteurRef =(false)",
        "dernierScrollTopRef =(42)",
        "setHasNewActivity(false)",
        "setScrolledAwayFromTail(false)",
        "positionARestaurerRef =(null)",
        "setAtterrissageDemande(fn)",
        "refreshRuntimeIdentity()",
        "choixDeCreationDuFil()",
        "api.conversationsCreate({title: "Relis le lecteur", category: "claude", provider: "claude"})",
        "api.conversationsSetProject("neuf", "D:\\\\Projet")",
        "poserModeleArme({id: "neuf"}, {})",
        "poserCompteArme("neuf")",
        "poserPageArmee("neuf")",
        "setConvs(fn)",
        "verrous.add("neuf")",
        "verrous.delete("__new__", true)",
        "activeRef =("neuf")",
        "setActiveId("neuf")",
        "composerDraftKeyRef =("neuf")",
        "brouillons.set("neuf", {input: "", attachments: [], error: null})",
        "adopterPanneauDuFilNeuf("neuf")",
        "setAutoConvs(fn)",
        "autoNouveauFilRef =(false)",
        "setAutoNouveauFil(false)",
        "fils.set("neuf", [U:"Relis le lecteur", A:streaming])",
        "publierFil("neuf", [U:"Relis le lecteur", A:streaming])",
        "setConversationBusy("neuf", true)",
        "api.pilotChat([U:"Relis le lecteur"], "neuf")",
        "verrous.delete("__new__", false)",
        "verrous.delete("neuf", true)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("neuf")",
        "patchLast("neuf", A:interrupted/fini)",
        "setConversationBusy("neuf", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
  })

  it.each([
    ['absent de la liste', []],
    ['déjà rafraîchi dans la liste', [{ id: 'neuf', title: 'Relis', projectPath: 'D:\\Projet' }]]
  ])('fil neuf %s : ses deux modèles et son dossier y sont avant l’envoi', async (_, depart) => {
    const choix = {
      modeleChoisi: { provider: 'claude', model: 'opus' },
      modeleSousAgents: { provider: 'codex', model: 'mini' }
    }
    let liste = [...depart, { id: 'ancien', title: 'Ancien' }] as never[]
    const auDepart: unknown[] = []
    banc = monterLeBanc({
      actif: null,
      fils: {},
      saisie: 'Relis',
      api: {
        pilotChat: async () => {
          auDepart.push(...liste)
          return { ok: true }
        }
      },
      ctx: {
        choixDeCreationDuFil: () => choix,
        dossierNouveauFilRef: { current: 'D:\\Projet' },
        setConvs: ((maj: (avant: never[]) => never[]) => {
          liste = maj(liste)
        }) as never
      }
    })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send())
    expect(banc.releve()).toContain(
      'api.conversationsCreate({title: "Relis", category: "claude", provider: "claude", ' +
        'modeleChoisi: {provider: "claude", model: "opus"}, modeleSousAgents: {provider: "codex", model: "mini"}})'
    )
    expect(auDepart).toEqual([
      expect.objectContaining({ id: 'neuf', projectPath: 'D:\\Projet', ...choix }),
      { id: 'ancien', title: 'Ancien' }
    ])
  })

  it('fil neuf quitté pendant sa création : le message part, l’écran ne suit pas', async () => {
    banc = monterLeBanc({
      actif: null,
      fils: {},
      saisie: 'Relis',
      api: {
        conversationsCreate: async () => {
          banc.ctx.composerSelectionGenerationRef.current += 1
          return { id: 'neuf' }
        }
      }
    })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send())
    const trace = banc.releve()
    expect(trace.some((l) => l.startsWith('api.pilotChat('))).toBe(true)
    expect(trace.filter((l) => /setActiveId|activeRef =|adopter/.test(l))).toEqual([])
  })

  it('création impossible : le brouillon et ses pièces reviennent', async () => {
    banc = monterLeBanc({
      actif: null,
      fils: {},
      saisie: 'Relis',
      pieces: [piece('note.txt')],
      api: { conversationsCreate: () => Promise.reject(new Error('disque plein')) }
    })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send())
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "verrous.add("__new__")",
        "journaliserSaisie("nouvelle-conversation", "Relis", "message")",
        "publierFil(null, [U:"Relis"+note.txt, A:streaming])",
        "setDraftInput("__nouveau__", "")",
        "setDraftAttachments("__nouveau__", fn)",
        "  pièces du brouillon("__nouveau__", [])",
        "setDraftError("__nouveau__", null)",
        "followTailRef =(true)",
        "gesteLecteurRef =(false)",
        "dernierScrollTopRef =(42)",
        "setHasNewActivity(false)",
        "setScrolledAwayFromTail(false)",
        "positionARestaurerRef =(null)",
        "setAtterrissageDemande(fn)",
        "refreshRuntimeIdentity()",
        "choixDeCreationDuFil()",
        "api.conversationsCreate({title: "Relis", category: "claude", provider: "claude"})",
        "publierFil(null, [])",
        "setDraftInput("__nouveau__", "Relis")",
        "setDraftAttachments("__nouveau__", fn)",
        "  pièces du brouillon("__nouveau__", ["note.txt"])",
        "setDraftError("__nouveau__", "Envoi impossible : disque plein")",
        "verrous.delete("__new__", true)",
      ]
    `)
    expect(banc.brouillon('__nouveau__')).toMatchObject({
      input: 'Relis',
      attachments: [{ name: 'note.txt' }]
    })
  })

  it('verrou tenu, fil occupé ou saisie vide : rien ne part', async () => {
    banc = monterLeBanc({ fils: { c1: [], c2: [] }, occupes: ['c2'] })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send('  '))
    await act(async () => banc.hook.send('Relis', { targetConversationId: 'c2' }))
    banc.ctx.sendLocksRef.current.add('c1')
    await act(async () => banc.hook.send('Relis'))
    expect(banc.releve()).toEqual(['verrous.add("c1")'])
  })
})

describe('fin d’un envoi', () => {
  const apresLeTour = (trace: string[]): string[] =>
    trace.slice(trace.findIndex((l) => l.startsWith('api.pilotChat(')) + 1)
  const envoyer = async (reglage: Parameters<typeof monterLeBanc>[0]): Promise<string[]> => {
    banc = monterLeBanc({
      fils: { c1: [humain('Avant'), agent('Répondu.', { messageId: 'm0' })] },
      ...reglage
    })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send('Relis'))
    return apresLeTour(banc.releve())
  }

  it('refus du tour : la cause s’affiche dans le fil', async () => {
    const trace = await envoyer({
      api: { pilotChat: async () => ({ ok: false, error: 'modèle absent' }) }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "patchLast("c1", A:failed/fini error="modèle absent")",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "patchLast("c1", A:failed/fini error="modèle absent")",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
  })

  it('arrêt demandé : annulé, sans erreur ni réponse inventée', async () => {
    const trace = await envoyer({
      api: { pilotChat: async () => ({ ok: false, cancelled: true }) }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "patchLast("c1", A:cancelled/fini)",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "patchLast("c1", A:cancelled/fini)",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
  })

  it('panne pendant l’envoi : l’erreur reste dans le fil, le brouillon ne revient pas', async () => {
    const trace = await envoyer({
      api: { pilotChat: () => Promise.reject(new Error('lien coupé')) }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "patchLast("c1", A:failed/fini error="lien coupé")",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "patchLast("c1", A:failed/fini error="lien coupé")",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
  })

  it('tour encore vivant côté app : rien n’est clos', async () => {
    const trace = await envoyer({ api: { pilotChatActive: async () => ({ active: true }) } })
    expect(trace).toMatchInlineSnapshot(`
      [
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c1")",
      ]
    `)
  })

  it('compaction et file retenues par le verrou partent après la clôture', async () => {
    const trace = await envoyer({
      ctx: {
        compactionEnAttenteRef: { current: new Set(['c1']) },
        drainApresVerrouRef: { current: new Set(['c1']) }
      }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c1")",
        "patchLast("c1", A:interrupted/fini)",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
        "lancerCompactionAuto("c1")",
        "drainerApresVerrou("c1")",
      ]
    `)
  })

  it('surcharge du modèle : attend, copie le fil avant la demande, rejoue avec son origine', async () => {
    let essais = 0
    banc = monterLeBanc({
      fils: { c1: [humain('Avant'), agent('Répondu.', { messageId: 'm0' })], copie: [] },
      armes: ['c1'],
      api: {
        pilotChat: async () =>
          essais++ ? { ok: true } : { ok: false, error: 'API Error: 529 Overloaded' }
      }
    })
    await banc.monter()
    banc.releve()
    const options = { automatique: true, suiteDuModeAuto: true, keepComposerDraft: true }
    await act(async () => banc.hook.send('Relis', options))
    expect(apresLeTour(banc.releve())).toMatchInlineSnapshot(`
      [
        "patchLast("c1", A:failed/fini error="API Error: 529 Overloaded — Reprise 1/3 après surcharge du modèle.")",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "patchLast("c1", A:failed/fini error="API Error: 529 Overloaded — Reprise 1/3 après surcharge du modèle.")",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
        "setTimeout(30000)",
      ]
    `)
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_000)))
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "api.conversationsFork("c1", "m0")",
        "api.conversations()",
        "setConvs([{id: "c1", title: "c1", provider: "claude", category: ""}, {id: "copie", title: "copie", provider: "claude", category: ""}])",
        "loadConv({id: "copie", title: "copie", provider: "claude", category: ""})",
        "verrous.add("copie")",
        "annulerRelanceProgrammee("copie")",
        "programmees.delete("copie", false)",
        "journaliserSaisie("copie", "Relis", "message", "mode-auto")",
        "fils.set("copie", [U:"Relis"(auto), A:streaming])",
        "publierFil("copie", [U:"Relis"(auto), A:streaming])",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}, {id: "copie", title: "copie", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}])",
        "setConvs(fn)",
        "followTailRef =(true)",
        "setConversationBusy("copie", true)",
        "fils.set("copie", [U:"Relis"(auto), A:streaming])",
        "publierFil("copie", [U:"Relis"(auto), A:streaming])",
        "setConversationBusy("copie", true)",
        "api.pilotChat([U:"Relis"], "copie")",
        "verrous.delete("copie", true)",
        "verrous.delete("copie", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("copie")",
        "patchLast("copie", A:interrupted/fini)",
        "setConversationBusy("copie", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
  })

  it('surcharge rendue comme une réponse : même reprise, jugée sur le texte affiché', async () => {
    const trace = await envoyer({
      api: {
        pilotChat: async () => {
          banc.ctx.patchLast('c1', (m) => {
            m.status = 'completed'
            m.parts.push({ kind: 'text', text: 'API Error: 529 Overloaded' } as never)
          })
          return { ok: true }
        }
      }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "patchLast("c1", A:completed text="API Error: 529 Overloaded")",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "patchLast("c1", A:completed/fini text="API Error: 529 Overloaded")",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
        "api.markResponseDisplayed("c1", "API Error: 529 Overloaded")",
        "patchLast("c1", A:failed/fini text="API Error: 529 Overloaded"|error="API Error: 529 Overloaded — Reprise 1/3 après surcharge du modèle.")",
        "setTimeout(30000)",
      ]
    `)
  })

  it('surcharge répétée : renonce au plafond et le dit', async () => {
    banc = monterLeBanc({
      fils: { c1: [] },
      api: { pilotChat: async () => ({ ok: false, error: 'API Error: 529 Overloaded' }) }
    })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send('Relis', { repriseSurcharge: 3 }))
    expect(banc.releve().filter((l) => /patchLast|setTimeout/.test(l))).toMatchInlineSnapshot(`
      [
        "patchLast("c1", A:failed/fini error="API Error: 529 Overloaded — Modèle surchargé : 3 reprises automatiques…")",
        "patchLast("c1", A:failed/fini error="API Error: 529 Overloaded — Modèle surchargé : 3 reprises automatiques…")",
      ]
    `)
  })
})

describe('origine de chaque envoi', () => {
  const tenue = async (
    options?: Parameters<BancDeLEnvoi['hook']['send']>[1]
  ): Promise<string[]> => {
    banc = monterLeBanc({ fils: { c1: [humain('Avant'), agent('Répondu.')] } })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.send('Relis', options))
    return banc
      .releve()
      .filter((l) => /journaliser|toursAuto|effacerArret|stopDemandes|annulerRelance/.test(l))
  }
  it('une frappe remet la série à zéro', async () => {
    expect(await tenue()).toMatchInlineSnapshot(`
      [
        "annulerRelanceProgrammee("c1")",
        "toursAuto.delete("c1", false)",
        "effacerArretAuto("c1")",
        "stopDemandes.delete("c1", false)",
        "journaliserSaisie("c1", "Relis", "message")",
      ]
    `)
  })
  it('une suite du mode auto compte un tour', async () => {
    expect(await tenue({ automatique: true, suiteDuModeAuto: true })).toMatchInlineSnapshot(`
      [
        "annulerRelanceProgrammee("c1")",
        "toursAuto.set("c1", 1)",
        "journaliserSaisie("c1", "Relis", "message", "mode-auto")",
      ]
    `)
  })
  it('une reprise après redémarrage dit qui l’a écrite', async () => {
    expect(await tenue({ automatique: true, redemarrage: 'simple' })).toMatchInlineSnapshot(`
      [
        "annulerRelanceProgrammee("c1")",
        "journaliserSaisie("c1", "Relis", "message", "redemarrage")",
      ]
    `)
  })
  it('un rejeu après surcharge garde l’origine du premier envoi', async () => {
    const trace = await tenue({ automatique: true, origineRejouee: 'redemarrage' })
    expect(trace).toMatchInlineSnapshot(`
      [
        "annulerRelanceProgrammee("c1")",
        "journaliserSaisie("c1", "Relis", "message", "redemarrage")",
      ]
    `)
  })
})

describe('mode auto', () => {
  const fils = (): Record<string, ReturnType<typeof humain>[]> => ({
    c1: [humain('Relis le lecteur'), agent(SUITE, { turnId: 't1' })],
    c2: [humain('Relis le lecteur'), agent(SUITE, { turnId: 't2' })]
  })
  const gestes = (trace: string[]): string[] =>
    trace.filter((l) => /annuler|journaliser|api\.pilotChat\(|essais|suivies|setAppNotice/.test(l))

  it('fil affiché : le tour déjà là attend, le suivant part une seule fois', async () => {
    banc = monterLeBanc({ fils: fils(), armes: ['c1'] })
    await banc.monter()
    expect(gestes(banc.releve())).toEqual([])
    const suite = [...fils().c1, humain('Continue'), agent(SUITE, { turnId: 't3' })]
    banc.ctx.liveMessagesRef.current.set('c1', suite)
    banc.releve()
    await banc.redessiner({ messages: suite })
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "clearInterval()",
        "essais.delete("c1", false)",
        "differees.delete("c1", false)",
        "verrous.add("c1")",
        "annulerRelanceProgrammee("c1")",
        "programmees.delete("c1", false)",
        "toursAuto.set("c1", 1)",
        "journaliserSaisie("c1", "Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…", "message", "mode-auto")",
        "fils.set("c1", [U:"Relis le lecteur", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Continue", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"(auto), A:streaming])",
        "publierFil("c1", [U:"Relis le lecteur", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Continue", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"(auto), A:streaming])",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}, {id: "c2", title: "c2", provider: "claude", category: ""}])",
        "setConvs(fn)",
        "followTailRef =(true)",
        "gesteLecteurRef =(false)",
        "dernierScrollTopRef =(42)",
        "setHasNewActivity(false)",
        "setScrolledAwayFromTail(false)",
        "positionARestaurerRef =(null)",
        "setAtterrissageDemande(fn)",
        "setConversationBusy("c1", true)",
        "fils.set("c1", [U:"Relis le lecteur", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Continue", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"(auto), A:streaming])",
        "publierFil("c1", [U:"Relis le lecteur", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Continue", A:completed/fini text="✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"(auto), A:streaming])",
        "setConversationBusy("c1", true)",
        "api.pilotChat([U:"Relis le lecteur", A:sans-statut "✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Continue", A:sans-statut "✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"], "c1")",
        "api.modelQuotas()",
        "setInterval(60000)",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c1")",
        "patchLast("c1", A:interrupted/fini)",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
    await banc.redessiner({ messages: [...suite] })
    await laisserFinir()
    expect(gestes(banc.releve())).toEqual([])
  })

  it('allumage à la main : la suite sous les yeux part tout de suite', async () => {
    banc = monterLeBanc({ fils: fils(), armes: ['c1'] })
    banc.ctx.autoAllumageManuelRef.current = true
    await banc.monter()
    await laisserFinir()
    expect(gestes(banc.releve())).toMatchInlineSnapshot(`
      [
        "essais.delete("c1", false)",
        "annulerRelanceProgrammee("c1")",
        "journaliserSaisie("c1", "Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…", "message", "mode-auto")",
        "api.pilotChat([U:"Relis le lecteur", A:sans-statut "✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"], "c1")",
      ]
    `)
  })

  it('fil en arrière-plan : même texte, même origine, fil nommé', async () => {
    banc = monterLeBanc({ fils: fils(), armes: ['c2'], occupes: ['c2'] })
    await banc.monter()
    expect(gestes(banc.releve())).toMatchInlineSnapshot(`
      [
        "suivies.add("c2")",
      ]
    `)
    banc.ctx.busyConversationsRef.current.delete('c2')
    await banc.redessiner()
    await laisserFinir()
    expect(gestes(banc.releve())).toMatchInlineSnapshot(`
      [
        "suivies.delete("c2", true)",
        "essais.delete("c2", false)",
        "annulerRelanceProgrammee("c2")",
        "journaliserSaisie("c2", "Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…", "message", "mode-auto")",
        "api.pilotChat([U:"Relis le lecteur", A:sans-statut "✅ Fait\\n1. Lecteur relu.\\n\\nAUTOWIN_PROMPT_V1: [90] Relance les tests du …", U:"Relance les tests du lecteur\\n\\n(Mode auto — dernière demande de l'utili…"], "c2")",
      ]
    `)
  })

  it('fil en arrière-plan sans texte complet : repasse 5 fois, puis se tait', async () => {
    banc = monterLeBanc({
      fils: { c1: [], c2: [humain('Relis')] },
      armes: ['c2'],
      occupes: ['c2']
    })
    await banc.monter()
    banc.ctx.busyConversationsRef.current.delete('c2')
    banc.releve()
    for (let tic = 1; tic <= 7; tic++) {
      await banc.redessiner({ autoTic: tic })
      await act(async () => void (await vi.advanceTimersByTimeAsync(400)))
    }
    const trace = banc.releve()
    expect(trace.filter((l) => l === 'setAutoTic(fn)')).toHaveLength(5)
    expect(trace.filter((l) => l === 'setTimeout(400)')).toHaveLength(5)
  })

  it('une attente programmée cède à l’envoi suivant du même fil', async () => {
    banc = monterLeBanc({
      fils: { c1: [humain('Relis'), agent(ATTENTE, { turnId: 't1' })] },
      armes: ['c1'],
      api: { fichierExiste: async () => false }
    })
    banc.ctx.autoAllumageManuelRef.current = true
    await banc.monter()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "autoAllumageManuelRef =(true)",
        "addEventListener("autowin:lancer-en-fils")",
        "filesGelees.delete("c1", false)",
        "autoFilAmorceRef =("c1")",
        "autoAllumageManuelRef =(false)",
        "autoRepriseApresRedemarrageRef =(false)",
        "essais.delete("c1", false)",
        "annulerRelanceProgrammee("c1")",
        "programmees.delete("c1", false)",
        "differees.set("c1", 1)",
        "programmees.set("c1", {minuteur: 0})",
        "setTimeout(300000)",
        "setAppNotice({text: "Mode auto : la suite proposée attend D:\\\\Projet\\\\bilan.json. Je vérifie …"})",
        "api.modelQuotas()",
        "setInterval(60000)",
        "api.repriseEnAttente()",
      ]
    `)
    await act(async () => banc.hook.send('Autre demande'))
    expect(banc.releve().slice(0, 6)).toMatchInlineSnapshot(`
      [
        "verrous.add("c1")",
        "annulerRelanceProgrammee("c1")",
        "clearTimeout()",
        "programmees.delete("c1", true)",
        "toursAuto.delete("c1", false)",
        "effacerArretAuto("c1")",
      ]
    `)
    expect(banc.ctx.autoProgrammeesRef.current.size).toBe(0)
  })

  it('attente échue : le fichier est là, la suite part une fois', async () => {
    banc = monterLeBanc({
      fils: { c1: [humain('Relis'), agent(ATTENTE, { turnId: 't1' })] },
      armes: ['c1'],
      api: { fichierExiste: async () => true }
    })
    banc.ctx.autoAllumageManuelRef.current = true
    await banc.monter()
    banc.releve()
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    await laisserFinir()
    expect(gestes(banc.releve())).toMatchInlineSnapshot(`
      [
        "suivies.add("c1")",
        "annulerRelanceProgrammee("c1")",
        "journaliserSaisie("c1", "Quand D:\\\\Projet\\\\bilan.json existe, relis le bilan\\n\\n(Mode auto — derniè…", "message", "mode-auto")",
        "api.pilotChat([U:"Relis", A:sans-statut "✅ Fait\\n1. Lancé.\\n\\nAUTOWIN_PROMPT_V1: [90] Quand D:\\\\Projet\\\\bilan.json e…", U:"Quand D:\\\\Projet\\\\bilan.json existe, relis le bilan\\n\\n(Mode auto — derniè…"], "c1")",
      ]
    `)
  })

  it('attente échue mais personne a écrit entre-temps : rien ne part', async () => {
    banc = monterLeBanc({
      fils: { c1: [humain('Relis'), agent(ATTENTE, { turnId: 't1' })] },
      armes: ['c1'],
      api: { fichierExiste: async () => true }
    })
    banc.ctx.autoAllumageManuelRef.current = true
    await banc.monter()
    await banc.redessiner({ brouillonPresent: true })
    banc.releve()
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    expect(gestes(banc.releve())).toEqual([])
    expect(banc.ctx.autoProgrammeesRef.current.size).toBe(0)
  })

  it('attente échue mais quota atteint entre-temps : le fil s’éteint et le dit', async () => {
    let quotaHebdoPct = 10
    banc = monterLeBanc({
      fils: { c1: [humain('Relis'), agent(ATTENTE, { turnId: 't1' })] },
      armes: ['c1'],
      api: { fichierExiste: async () => true },
      ctx: {
        gardeChaine: () => ({
          quotaHebdoPct,
          toursAutoDAffilee: 0,
          seuilsChaine: { quotaHebdoPct: 80, toursAutoMax: 6 }
        })
      }
    })
    banc.ctx.autoAllumageManuelRef.current = true
    await banc.monter()
    quotaHebdoPct = 95
    banc.releve()
    await act(async () => void (await vi.advanceTimersByTimeAsync(5 * 60_000)))
    expect(banc.releve().filter((l) => !l.startsWith('api.modelQuotas'))).toEqual([
      'essais.delete("c1", false)',
      'suivies.delete("c1", false)',
      'desarmerAuto("c1")',
      'setArretsAuto(fn)',
      'programmees.delete("c1", true)'
    ])
  })

  it('fil en arrière-plan avec une file : elle passe avant la suite proposée', async () => {
    banc = monterLeBanc({
      fils: fils(),
      armes: ['c2'],
      occupes: ['c2'],
      files: { c2: [{ id: 1, text: 'Écrit pendant le tour' } as never] }
    })
    await banc.monter()
    banc.ctx.busyConversationsRef.current.delete('c2')
    banc.releve()
    await banc.redessiner()
    await laisserFinir()
    expect(gestes(banc.releve())).toEqual(['suivies.delete("c2", true)'])
  })

  it('suite réservée à la personne : s’éteint, et le dit', async () => {
    const publie = '✅ Fait\n1. Relu.\n\nAUTOWIN_PROMPT_V1: [90] Publie le résultat'
    banc = monterLeBanc({
      fils: { c1: [humain('Relis'), agent(publie, { turnId: 't1' })] },
      armes: ['c1']
    })
    banc.ctx.autoAllumageManuelRef.current = true
    await banc.monter()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "autoAllumageManuelRef =(true)",
        "addEventListener("autowin:lancer-en-fils")",
        "filesGelees.delete("c1", false)",
        "autoFilAmorceRef =("c1")",
        "autoAllumageManuelRef =(false)",
        "autoRepriseApresRedemarrageRef =(false)",
        "essais.delete("c1", false)",
        "suivies.delete("c1", false)",
        "desarmerAuto("c1")",
        "setArretsAuto(fn)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "api.repriseEnAttente()",
      ]
    `)
  })

  it('bascule : éteint, rallume, ou garde l’intention sans fil', async () => {
    banc = monterLeBanc({ armes: ['c1'] })
    await banc.monter()
    banc.releve()
    banc.hook.basculerModeAuto()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "autoAllumageManuelRef =(false)",
        "suivies.delete("c1", false)",
        "essais.delete("c1", false)",
        "desarmerAuto("c1")",
      ]
    `)
    banc.hook.basculerModeAuto()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "suivies.delete("c1", false)",
        "essais.delete("c1", false)",
        "autoFilAmorceRef =(null)",
        "autoAllumageManuelRef =(true)",
        "effacerArretAuto("c1")",
        "setAutoConvs(fn)",
      ]
    `)
    banc.hook.basculerModeAutoPour(null)
    expect(banc.releve()).toEqual(['setAutoNouveauFil(fn)'])
  })

  it('le quota relevé sert au garde-fou, à chaque fin de tour', async () => {
    let rendre!: (v: unknown) => void
    banc = monterLeBanc({
      api: { modelQuotas: () => new Promise((suite) => (rendre = suite)) }
    })
    await banc.monter()
    banc.releve()
    await act(async () => rendre({ services: [] }))
    expect(banc.releve()).toEqual([])
    await banc.redessiner()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "clearInterval()",
        "api.modelQuotas()",
        "setInterval(60000)",
      ]
    `)
  })
})

describe('file d’attente', () => {
  const entree = (id: number, text: string, plus = {}): never => ({ id, text, ...plus }) as never

  it('fin de tour : un message par tour, sans prendre le brouillon', async () => {
    banc = monterLeBanc({
      occupes: ['c1'],
      saisie: 'mon brouillon',
      files: { c1: [entree(1, 'Un', { attachments: [piece('a.txt')] }), entree(2, 'Deux')] }
    })
    await banc.monter()
    banc.ctx.busyConversationsRef.current.delete('c1')
    banc.ctx.interruptingConversationsRef.current.add('c1')
    banc.releve()
    await banc.redessiner()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "clearInterval()",
        "clearInterval()",
        "setConversationInterrupting("c1", false)",
        "filesGelees.delete("c1", false)",
        "setConversationQueue("c1", [{id: 2, text: "Deux"}])",
        "verrous.add("c1")",
        "annulerRelanceProgrammee("c1")",
        "programmees.delete("c1", false)",
        "journaliserSaisie("c1", "Un", "message")",
        "fils.set("c1", [U:"Un"(auto)+a.txt, A:streaming])",
        "publierFil("c1", [U:"Un"(auto)+a.txt, A:streaming])",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}])",
        "setConvs(fn)",
        "followTailRef =(true)",
        "gesteLecteurRef =(false)",
        "dernierScrollTopRef =(42)",
        "setHasNewActivity(false)",
        "setScrolledAwayFromTail(false)",
        "positionARestaurerRef =(null)",
        "setAtterrissageDemande(fn)",
        "setConversationBusy("c1", true)",
        "fils.set("c1", [U:"Un"(auto)+a.txt, A:streaming])",
        "publierFil("c1", [U:"Un"(auto)+a.txt, A:streaming])",
        "setConversationBusy("c1", true)",
        "api.pilotChat([U:"Un"+a.txt*], "c1")",
        "api.modelQuotas()",
        "setInterval(60000)",
        "verrous.delete("c1", true)",
        "verrous.delete("c1", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c1")",
        "patchLast("c1", A:interrupted/fini)",
        "setConversationBusy("c1", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
    expect(banc.brouillon('c1').input).toBe('mon brouillon')
  })

  it('après un arrêt, la file gèle une fois', async () => {
    banc = monterLeBanc({ occupes: ['c1'], files: { c1: [entree(1, 'Un')] } })
    await banc.monter()
    banc.ctx.busyConversationsRef.current.delete('c1')
    banc.ctx.stoppedQueueDrainRef.current.add('c1')
    banc.releve()
    await banc.redessiner()
    expect(banc.releve().filter((l) => /filesGelees|pilotChat/.test(l))).toEqual([
      'filesGelees.delete("c1", true)'
    ])
    expect(banc.ctx.queueRef.current.get('c1')).toHaveLength(1)
  })

  it('lots d’un fil quitté : le suivant part à la fin du tour VU', async () => {
    banc = monterLeBanc({
      fils: { c1: [], c2: [] },
      occupes: ['c1'],
      files: { c2: [entree(1, 'Lot 2', { lot: true, redemarrage: 'simple' }), entree(2, 'Lot 3')] }
    })
    await banc.monter()
    banc.hook.filsAvecLotsRef.current.add('c2')
    await banc.redessiner()
    expect(banc.releve().filter((l) => l.startsWith('setConversationQueue'))).toEqual([])
    banc.ctx.busyConversationsRef.current.add('c2')
    await banc.redessiner()
    banc.ctx.busyConversationsRef.current.delete('c2')
    banc.releve()
    await banc.redessiner()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "clearInterval()",
        "clearInterval()",
        "setInterval(4000)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "setConversationQueue("c2", [{id: 2, text: "Lot 3"}])",
        "verrous.add("c2")",
        "annulerRelanceProgrammee("c2")",
        "programmees.delete("c2", false)",
        "journaliserSaisie("c2", "Lot 2", "message", "redemarrage")",
        "fils.set("c2", [U:"Lot 2"(auto), A:streaming])",
        "publierFil("c2", [U:"Lot 2"(auto), A:streaming])",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: ""}, {id: "c2", title: "c2", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}])",
        "setConvs(fn)",
        "followTailRef =(true)",
        "setConversationBusy("c2", true)",
        "fils.set("c2", [U:"Lot 2"(auto), A:streaming])",
        "publierFil("c2", [U:"Lot 2"(auto), A:streaming])",
        "setConversationBusy("c2", true)",
        "api.pilotChat([U:"Lot 2"], "c2")",
        "verrous.delete("c2", true)",
        "verrous.delete("c2", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c2")",
        "patchLast("c2", A:interrupted/fini)",
        "setConversationBusy("c2", false)",
        "image suivante()",
        "image suivante()",
      ]
    `)
  })
})

describe('orientation pendant un tour', () => {
  it('une fenêtre ouverte avant la confirmation ne diffère que le message du bon fil', async () => {
    const enqueueMessage = vi.fn()
    const injectDirective = vi.fn().mockResolvedValue({ ok: true, messageId: 'm1' })
    banc = monterLeBanc({
      occupes: ['c1', 'c2'],
      ctx: { enqueueMessage },
      api: { injectDirective }
    })
    await banc.monter()
    const depuisLaFenetre = banc.hook.submitBtw
    await banc.redessiner({ conseilsActifs: new Set(['c2']) })
    await depuisLaFenetre('  Note  ', 'normal', false, 'c2')
    expect(enqueueMessage).toHaveBeenCalledExactlyOnceWith('c2', '  Note  ', undefined, [], {
      apresConseil: true
    })
    expect(injectDirective).not.toHaveBeenCalled()
    await depuisLaFenetre('Ordinaire', 'normal', false, 'c1')
    expect(injectDirective).toHaveBeenCalledExactlyOnceWith('c1', 'Ordinaire')
  })

  const orienter = async (
    reglage: Parameters<typeof monterLeBanc>[0],
    agir = (): void => banc.hook.queueCurrentMessage()
  ): Promise<string[]> => {
    banc = monterLeBanc({ occupes: ['c1'], saisie: 'Pense aux tests', ...reglage })
    await banc.monter()
    banc.releve()
    await act(async () => agir())
    await laisserFinir()
    return banc.releve()
  }

  it('acceptée et écrite : le reçu provisoire s’efface', async () => {
    expect(await orienter({})).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Pense aux tests", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "sending", false)",
        "api.injectDirective("c1", "Pense aux tests")",
        "retirerDirectiveReceipt("c1", 100)",
      ]
    `)
  })

  it('acceptée sans message écrit, travail en cours : différée', async () => {
    const trace = await orienter({
      api: { injectDirective: async () => ({ ok: true }) },
      ctx: { liveRuns: { c1: { status: 'running' } } as never }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Pense aux tests", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "sending", false)",
        "api.injectDirective("c1", "Pense aux tests")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "differee", false, {})",
      ]
    `)
  })

  it('refusée exprès : en file, le reçu dit pourquoi', async () => {
    const trace = await orienter({
      api: { injectDirective: async () => ({ ok: false, motif: 'commande', commande: '/git' }) }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Pense aux tests", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "sending", false)",
        "api.injectDirective("c1", "Pense aux tests")",
        "enqueueMessage("c1", "Pense aux tests")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "attente", false, {attenteMotif: "commande", commande: "/git"})",
      ]
    `)
  })

  it('en panne : en file, le reçu dit l’échec', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const trace = await orienter({
      api: { injectDirective: () => Promise.reject(new Error('lien coupé')) }
    })
    expect(trace).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Pense aux tests", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "sending", false)",
        "api.injectDirective("c1", "Pense aux tests")",
        "enqueueMessage("c1", "Pense aux tests")",
        "setDirectiveReceipt("c1", {id: 100, text: "Pense aux tests"}, "failed", false, {})",
      ]
    `)
  })

  it('avec une pièce jointe : elle part dans le tour, sinon en file avec elle', async () => {
    expect(await orienter({ pieces: [piece('a.txt')] })).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Pense aux tests", "orientation")",
        "setDraftInput("c1", "")",
        "setDraftAttachments("c1", fn)",
        "  pièces du brouillon("c1", [])",
        "api.injectDirective("c1", "Pense aux tests", [{name: "a.txt", mimeType: "text/plain", size: 3, kind: "text", content: "abc"}])",
      ]
    `)
    await banc.demonter()
    const refusee = await orienter({
      pieces: [piece('a.txt')],
      api: { injectDirective: async () => ({ ok: false }) }
    })
    expect(refusee).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Pense aux tests", "orientation")",
        "setDraftInput("c1", "")",
        "setDraftAttachments("c1", fn)",
        "  pièces du brouillon("c1", [])",
        "api.injectDirective("c1", "Pense aux tests", [{name: "a.txt", mimeType: "text/plain", size: 3, kind: "text", content: "abc"}])",
        "enqueueMessage("c1", "Pense aux tests", undefined, [{name: "a.txt", mimeType: "text/plain", size: 3, kind: "text", content: "abc"}])",
      ]
    `)
  })

  it('/btw seul nettoie la saisie ; sans tour en cours, il part en message', async () => {
    const btw = (): void => void banc.hook.handleBtw()
    expect(await orienter({ saisie: '/btw' }, btw)).toEqual(['setDraftInput("c1", "")'])
    await banc.demonter()
    const trace = await orienter({ saisie: '/btw Relis', occupes: [] }, btw)
    expect(trace.filter((l) => l.startsWith('api.'))).toMatchInlineSnapshot(`
      [
        "api.pilotChat([U:"Relis"], "c1")",
        "api.pilotChatActive("c1")",
      ]
    `)
  })
})

describe('arrêt', () => {
  it('gèle la file, rend ses textes à la saisie, éteint le mode auto du fil', async () => {
    banc = monterLeBanc({
      occupes: ['c1'],
      armes: ['c1'],
      saisie: 'brouillon',
      files: { c1: [{ id: 1, text: 'Un' } as never] }
    })
    await banc.monter()
    banc.releve()
    banc.hook.stopPilotTurn()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "filesGelees.add("c1")",
        "stopDemandes.add("c1")",
        "setDraftInput("c1", "brouillon\\n\\nUn")",
        "setConversationQueue("c1", [])",
        "suivies.delete("c1", true)",
        "essais.delete("c1", false)",
        "desarmerAuto("c1")",
        "setConversationInterrupting("c1", true)",
        "api.cancelPilotChat("c1")",
        "setTimeout(10000)",
      ]
    `)
    await act(async () => void (await vi.advanceTimersByTimeAsync(60_000)))
    expect(banc.releve().filter((l) => l.startsWith('setConversationInterrupting'))).toEqual([
      'setConversationInterrupting("c1", false)'
    ])
  })

  it('aucun tour à couper : le fil est rendu tout de suite', async () => {
    banc = monterLeBanc({
      occupes: ['c1'],
      fils: { c1: [humain('Relis'), agent('', { status: 'streaming', done: false, parts: [] })] },
      api: { cancelPilotChat: async () => ({ ok: false }) }
    })
    await banc.monter()
    banc.releve()
    banc.hook.stopPilotTurn()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "filesGelees.add("c1")",
        "stopDemandes.add("c1")",
        "suivies.delete("c1", false)",
        "essais.delete("c1", false)",
        "desarmerAuto("c1")",
        "setConversationInterrupting("c1", true)",
        "api.cancelPilotChat("c1")",
        "setConversationInterrupting("c1", false)",
        "setConversationBusy("c1", false)",
        "verrous.delete("c1", false)",
        "patchLast("c1", A:interrupted/fini)",
      ]
    `)
  })

  it('veille : deux sondes négatives de suite libèrent un tour mort', async () => {
    banc = monterLeBanc({ occupes: ['c1'] })
    await banc.monter()
    const pas = Number(/setInterval\((\d+)\)/.exec(banc.releve().join())?.[1])
    await act(async () => void (await vi.advanceTimersByTimeAsync(pas)))
    expect(banc.releve()).toEqual(['api.pilotChatActive("c1")'])
    await act(async () => void (await vi.advanceTimersByTimeAsync(pas)))
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "api.pilotChatActive("c1")",
        "setConversationInterrupting("c1", false)",
        "setConversationBusy("c1", false)",
        "verrous.delete("c1", false)",
        "patchLast("c1", "sans réponse")",
      ]
    `)
  })
})

describe('reprise après un redémarrage', () => {
  const demande = (): Record<string, () => Promise<unknown>> => {
    let rendue = false
    return {
      repriseEnAttente: async () => {
        if (rendue) return null
        rendue = true
        return { conversationId: 'c2', consigne: 'Relance les tests du lecteur', poseeA: 0 }
      }
    }
  }
  const filC2 = (texte: string): ReturnType<typeof humain>[] => [
    humain('Relis le lecteur'),
    agent(texte, { turnId: 't2' })
  ]

  it('mode auto éteint : la consigne part avec son origine', async () => {
    banc = monterLeBanc({ fils: { c1: [], c2: filC2('Je relance l’app.') }, api: demande() })
    await banc.monter()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "addEventListener("autowin:lancer-en-fils")",
        "filesGelees.delete("c1", false)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "api.repriseEnAttente()",
        "loadConv({id: "c2", title: "c2", provider: "claude", category: ""})",
        "api.pilotChatActive("c2")",
        "autoRepriseApresRedemarrageRef =(true)",
        "verrous.add("c2")",
        "annulerRelanceProgrammee("c2")",
        "programmees.delete("c2", false)",
        "journaliserSaisie("c2", "Relance les tests du lecteur", "message", "redemarrage")",
        "fils.set("c2", [U:"Relis le lecteur", A:completed/fini text="Je relance l’app.", U:"Relance les tests du lecteur"(auto), A:streaming])",
        "publierFil("c2", [U:"Relis le lecteur", A:completed/fini text="Je relance l’app.", U:"Relance les tests du lecteur"(auto), A:streaming])",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: ""}, {id: "c2", title: "c2", provider: "claude", category: "", lastUserMessageAt: …, updatedAt: …}])",
        "setConvs(fn)",
        "followTailRef =(true)",
        "setConversationBusy("c2", true)",
        "fils.set("c2", [U:"Relis le lecteur", A:completed/fini text="Je relance l’app.", U:"Relance les tests du lecteur"(auto), A:streaming])",
        "publierFil("c2", [U:"Relis le lecteur", A:completed/fini text="Je relance l’app.", U:"Relance les tests du lecteur"(auto), A:streaming])",
        "setConversationBusy("c2", true)",
        "api.pilotChat([U:"Relis le lecteur", A:sans-statut "Je relance l’app.", U:"Relance les tests du lecteur"], "c2")",
        "verrous.delete("c2", true)",
        "verrous.delete("c2", false)",
        "image suivante()",
        "image suivante()",
        "api.pilotChatActive("c2")",
        "patchLast("c2", A:interrupted/fini)",
        "setConversationBusy("c2", false)",
        "image suivante()",
        "image suivante()",
        "api.repriseEnAttente()",
      ]
    `)
  })

  it('mode auto allumé : recontrôlée au départ, retenue si la personne doit répondre', async () => {
    const gestes = (): string[] =>
      banc
        .releve()
        .filter((l) => /journaliser|api\.pilotChat\(|desarmer|setArretsAuto|loadConv/.test(l))
    banc = monterLeBanc({
      fils: { c1: [], c2: filC2('Je relance l’app.') },
      armes: ['c2'],
      api: demande()
    })
    await banc.monter()
    await laisserFinir()
    expect(gestes()).toMatchInlineSnapshot(`
      [
        "loadConv({id: "c2", title: "c2", provider: "claude", category: ""})",
        "journaliserSaisie("c2", "Relance les tests du lecteur", "message", "redemarrage")",
        "api.pilotChat([U:"Relis le lecteur", A:sans-statut "Je relance l’app.", U:"Relance les tests du lecteur"], "c2")",
      ]
    `)
    await banc.demonter()

    banc = monterLeBanc({
      fils: { c1: [], c2: filC2('✅ Fait\n1. Relu.\n❓ À éclaircir\n1. Quel nom choisir ?') },
      armes: ['c2'],
      api: demande()
    })
    await banc.monter()
    await laisserFinir()
    expect(gestes()).toMatchInlineSnapshot(`
      [
        "loadConv({id: "c2", title: "c2", provider: "claude", category: ""})",
        "desarmerAuto("c2")",
        "setArretsAuto(fn)",
      ]
    `)
  })

  it('tour encore en cours : la consigne attend, visible, derrière lui', async () => {
    banc = monterLeBanc({
      fils: { c1: [], c2: filC2('…') },
      api: { ...demande(), pilotChatActive: async () => ({ active: true }) }
    })
    await banc.monter()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "addEventListener("autowin:lancer-en-fils")",
        "filesGelees.delete("c1", false)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "api.repriseEnAttente()",
        "loadConv({id: "c2", title: "c2", provider: "claude", category: ""})",
        "api.pilotChatActive("c2")",
        "setConversationBusy("c2", true)",
        "enqueueMessage("c2", "Relance les tests du lecteur", undefined, undefined, {redemarrage: "simple"})",
        "setDirectiveReceipt("c2", {id: 100, text: "Relance les tests du lecteur"}, "attente")",
        "api.repriseEnAttente()",
      ]
    `)
  })

  it('attente de fichier d’un fil armé non affiché : sa surveillance repart', async () => {
    banc = monterLeBanc({
      fils: { c1: [], c2: [] },
      armes: ['c2'],
      api: {
        conversation: async (id: string) => ({
          id,
          messages: [
            { role: 'user', content: 'Relis', ts: Date.now() },
            { role: 'assistant', content: ATTENTE, turnId: 't2', status: 'completed' }
          ]
        })
      }
    })
    await banc.monter()
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "addEventListener("autowin:lancer-en-fils")",
        "filesGelees.delete("c1", false)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "api.conversation("c2")",
        "api.repriseEnAttente()",
        "fils.set("c2", [U:"Relis", A:completed/fini text="✅ Fait\\n1. Lancé.\\n\\nAUTOWIN_PROMPT_V1: [90] Quand D:\\\\Projet\\\\bilan.json e…"])",
        "annulerRelanceProgrammee("c2")",
        "programmees.delete("c2", false)",
        "differees.set("c2", 1)",
        "programmees.set("c2", {minuteur: 0})",
        "setTimeout(300000)",
      ]
    `)
    expect(banc.ctx.autoProgrammeesRef.current.size).toBe(1)
  })
})

describe('reprise d’une attente déjà en mémoire', () => {
  it('sa surveillance repart dans le même rendu, avant la consigne de redémarrage', async () => {
    const connu = [{ ...humain('Relis'), ts: Date.now() }, agent(ATTENTE, { turnId: 't2' })]
    banc = monterLeBanc({ fils: { c1: [], c2: connu as never }, armes: ['c2'] })
    await banc.monter()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "addEventListener("autowin:lancer-en-fils")",
        "filesGelees.delete("c1", false)",
        "api.modelQuotas()",
        "setInterval(60000)",
        "annulerRelanceProgrammee("c2")",
        "programmees.delete("c2", false)",
        "differees.set("c2", 1)",
        "programmees.set("c2", {minuteur: 0})",
        "setTimeout(300000)",
        "api.repriseEnAttente()",
      ]
    `)
  })

  it('déjà surveillée : pas de deuxième minuteur', async () => {
    const connu = [{ ...humain('Relis'), ts: Date.now() }, agent(ATTENTE, { turnId: 't2' })]
    banc = monterLeBanc({ fils: { c1: [], c2: connu as never }, armes: ['c2'] })
    banc.ctx.autoProgrammeesRef.current.set('c2', { minuteur: 1 })
    await banc.monter()
    expect(banc.releve().filter((l) => /setTimeout|annulerRelance/.test(l))).toEqual([])
  })

  it('fil illisible, devenu occupé ou désarmé pendant la lecture : rien ne repart', async () => {
    const lire = async (pendant: () => void, echec = false): Promise<number> => {
      banc = monterLeBanc({
        fils: { c1: [], c2: [] },
        armes: ['c2'],
        api: {
          conversation: async () => {
            pendant()
            if (echec) throw new Error('illisible')
            return {
              messages: [
                { role: 'user', content: 'Relis', ts: Date.now() },
                { role: 'assistant', content: ATTENTE, turnId: 't2', status: 'completed' }
              ]
            }
          }
        }
      })
      await banc.monter()
      await laisserFinir()
      const programmees = banc.ctx.autoProgrammeesRef.current.size
      await banc.demonter()
      return programmees
    }
    expect(await lire(() => undefined)).toBe(1)
    expect(await lire(() => undefined, true)).toBe(0)
    expect(await lire(() => banc.ctx.busyConversationsRef.current.add('c2'))).toBe(0)
    expect(await lire(() => banc.ctx.desarmerAuto('c2'))).toBe(0)
  })
})

describe('choix dans le fil', () => {
  // Le panneau reçoit ici le résultat du contrôle de mandat. ChatView teste ce contrôle séparément.
  async function panneau(autoLancer: boolean, plusieurs = false): Promise<void> {
    const conteneur = document.createElement('div')
    const racine = createRoot(conteneur)
    const candidats = (plusieurs ? ['Un', 'Deux', 'Trois', 'Quatre'] : ['Un']).map((titre) => ({
      titre
    }))
    await act(async () =>
      racine.render(
        createElement(CandidatsPickPanel, {
          candidats,
          autoLancer,
          texteScout: plusieurs ? 'CIBLES: 1, 2, 3, 4' : 'CIBLE: 1',
          onPick: banc.hook.pickSuggestion,
          onPlan: banc.hook.planSelection
        })
      )
    )
    if (!autoLancer)
      await act(async () =>
        conteneur.querySelector<HTMLButtonElement>('[data-testid="cpick-lancer"]')!.click()
      )
    await laisserFinir()
    await act(async () => racine.unmount())
  }

  async function preparerPanneau(
    occupe: boolean,
    refus = false
  ): Promise<ReturnType<typeof vi.fn>> {
    const journal = vi.fn()
    banc = monterLeBanc({
      occupes: occupe ? ['c1'] : [],
      api: refus
        ? {
            injectDirective: async () => ({ ok: false, motif: 'hors-tour' }),
            plansDeLots: async () => ({ ok: false, erreur: 'fil de lot', repli: true })
          }
        : {},
      ctx: {
        journaliserSaisie: journal,
        enqueueMessage: (...args) => enqueueMessage(banc.ctx, ...args)
      }
    })
    banc.ctx.toursAutoRef.current.set('c1', 3)
    await banc.monter()
    return journal
  }

  it.each([true, false])('même piste en envoi direct, clic automatique %s', async (auto) => {
    const journal = await preparerPanneau(false)
    await panneau(auto)
    expect(journal).toHaveBeenCalledExactlyOnceWith(
      'c1',
      expect.stringContaining('Un'),
      'message',
      auto ? 'mode-auto' : undefined
    )
    expect(banc.ctx.toursAutoRef.current.get('c1')).toBe(auto ? 4 : undefined)
  })

  it.each([true, false])('orientation acceptée, clic automatique %s', async (auto) => {
    const journal = await preparerPanneau(true)
    const injection = vi.spyOn(window.api, 'injectDirective')
    await panneau(auto)
    expect(journal.mock.calls).toHaveLength(1)
    expect(journal.mock.calls[0].slice(0, 3)).toEqual([
      'c1',
      expect.stringContaining('Un'),
      'orientation'
    ])
    expect(journal.mock.calls[0][3]).toBe(auto ? 'mode-auto' : undefined)
    expect(injection.mock.calls[0][3]).toBe(auto ? 'mode-auto' : undefined)
    expect(banc.ctx.queueRef.current.has('c1')).toBe(false)
  })

  it.each([true, false])('orientation refusée puis file, clic automatique %s', async (auto) => {
    const journal = await preparerPanneau(true, true)
    await panneau(auto)
    expect(banc.ctx.queueRef.current.get('c1')).toHaveLength(1)
    banc.ctx.busyConversationsRef.current.delete('c1')
    await banc.redessiner()
    const texte = journal.mock.calls[0][1]
    const origine = auto ? 'mode-auto' : undefined
    expect(journal.mock.calls).toEqual([
      ['c1', texte, 'orientation', origine],
      ['c1', texte, 'message', origine]
    ])
    expect(banc.ctx.toursAutoRef.current.get('c1')).toBe(auto ? 4 : 3)
  })

  it('sélection automatique acceptée en plan : une seule trace, aucun message de repli', async () => {
    const journal = await preparerPanneau(false)
    await panneau(true, true)
    expect(banc.releve().filter((l) => l.startsWith('api.plansDeLots('))).toHaveLength(1)
    expect(journal).toHaveBeenCalledExactlyOnceWith(
      'c1',
      expect.stringContaining('4 pistes'),
      'message',
      'mode-auto'
    )
    expect(banc.ctx.queueRef.current.has('c1')).toBe(false)
  })

  it('plan lancé à la main : aucun envoi automatique', async () => {
    const journal = await preparerPanneau(false)
    await panneau(false, true)
    expect(banc.releve().filter((l) => l.startsWith('api.plansDeLots('))).toHaveLength(1)
    expect(journal).not.toHaveBeenCalled()
    expect(banc.ctx.queueRef.current.has('c1')).toBe(false)
  })

  it.each([true, false])('repli du plan puis sortie de file, clic automatique %s', async (auto) => {
    const journal = await preparerPanneau(false, true)
    await panneau(auto, true)
    expect(banc.ctx.queueRef.current.get('c1')).toHaveLength(1)
    await banc.redessiner({ busy: true })
    await banc.redessiner({ busy: false })
    const origine = auto ? 'mode-auto' : undefined
    expect(journal.mock.calls.map((appel) => appel.slice(2))).toEqual([
      ['message', origine],
      ['message', origine]
    ])
    expect(banc.ctx.toursAutoRef.current.get('c1')).toBe(auto ? 5 : undefined)
  })

  type Ecoute = Parameters<typeof window.api.onAppEvent>[0]
  function ecouterLeRetour(): { recevoir: Ecoute; retirer: () => void } {
    let recevoir!: Ecoute
    Object.assign(window.api, {
      appState: async () => ({}),
      onAppEvent: (ecoute: typeof recevoir) => {
        recevoir = ecoute
        return vi.fn()
      }
    })
    // fix-ok: la sortie immédiate sur directives-orphelines perdait le mode auto du lot en tête.
    const retirer = brancherLeChatAuMontage({
      ...banc.ctx,
      recevoirElementCibleRef: { current: null },
      refreshConvs: async () => {},
      refreshFiches: async () => {},
      refreshRuns: async () => {},
      relirePlansRef: { current: vi.fn() },
      rendreLaFileAuComposer: vi.fn(),
      repriseDemarrageRef: { current: null },
      runDuCadrageRef: { current: {} },
      setCadrageReplie: vi.fn(),
      setComptesClaude: vi.fn(),
      setDefaultWorkspace: vi.fn(),
      setFilDuMontagePose: vi.fn(),
      setHypothesesCadrage: vi.fn(),
      setLiveRuns: vi.fn(),
      send: banc.hook.sendRef.current
    })
    return { recevoir, retirer }
  }

  // fix-ok: deux orientations identiques rendues sans leur rang donnaient deux frappes au journal.
  it('même texte rendu deux fois, seule la première orientation vient du clic automatique', async () => {
    const journal = await preparerPanneau(true)
    await panneau(true)
    const texte = journal.mock.calls[0][1]
    banc.ctx.busyConversationsRef.current.delete('c1')
    await banc.redessiner()
    const { recevoir, retirer } = ecouterLeRetour()
    try {
      await act(async () =>
        recevoir({
          type: 'directives-orphelines',
          convId: 'c1',
          textes: [texte, texte],
          rangsModeAuto: [0]
        })
      )
      await banc.redessiner({ busy: true })
      await banc.redessiner({ busy: false })
      expect(journal.mock.calls).toEqual([
        ['c1', texte, 'orientation', 'mode-auto'],
        ['c1', texte, 'message', 'mode-auto'],
        ['c1', texte, 'message', undefined]
      ])
    } finally {
      retirer()
    }
  })

  it('une orientation rendue par le pilote libère aussi la tête automatique avec son origine', async () => {
    const journal = await preparerPanneau(false, true)
    await panneau(true, true)
    const { recevoir, retirer } = ecouterLeRetour()
    try {
      await act(async () =>
        recevoir({ type: 'directives-orphelines', convId: 'c1', textes: ['Autre demande'] })
      )
      expect(journal.mock.calls.map((appel) => appel.slice(2))).toEqual([
        ['message', 'mode-auto'],
        ['message', 'mode-auto']
      ])
      expect(banc.ctx.queueRef.current.get('c1')?.map((e) => e.text)).toEqual(['Autre demande'])
    } finally {
      retirer()
    }
  })

  it('sélection en lots : le premier part, les suivants attendent en vue', async () => {
    banc = monterLeBanc()
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.pickSuggestion('Lot 1', ['Lot 2']))
    const trace = banc.releve()
    expect(trace.filter((l) => /enqueue|setDirectiveReceipt|api\.pilotChat\(/.test(l)))
      .toMatchInlineSnapshot(`
      [
        "api.pilotChat([U:"Lot 1"], "c1")",
        "setDirectiveReceipt("c1", {id: 100, text: "Lot 2"}, "attente", undefined, {attenteMotif: "lot"})",
        "enqueueMessage("c1", "Lot 2", undefined, undefined, {lot: true})",
      ]
    `)
    expect([...banc.hook.filsAvecLotsRef.current]).toEqual(['c1'])
  })

  it('pendant un tour : un choix oriente, une sélection attend en entier', async () => {
    banc = monterLeBanc({ occupes: ['c1'] })
    await banc.monter()
    banc.releve()
    await act(async () => banc.hook.pickSuggestion('Seul'))
    await act(async () => banc.hook.pickSuggestion('Lot 1', ['Lot 2']))
    await act(async () => banc.hook.answerAsk('Oui'))
    await act(async () => banc.hook.submitBtwRef.current('Oui', 'c1'))
    await laisserFinir()
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "journaliserSaisie("c1", "Seul", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 100, text: "Seul"}, "sending", false)",
        "api.injectDirective("c1", "Seul")",
        "retirerDirectiveReceipt("c1", 100)",
        "setDirectiveReceipt("c1", {id: 101, text: "Lot 1"}, "attente", undefined, {attenteMotif: "lot"})",
        "enqueueMessage("c1", "Lot 1", undefined, undefined, {lot: true})",
        "setDirectiveReceipt("c1", {id: 102, text: "Lot 2"}, "attente", undefined, {attenteMotif: "lot"})",
        "enqueueMessage("c1", "Lot 2", undefined, undefined, {lot: true})",
        "journaliserSaisie("c1", "Oui", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 103, text: "Oui"}, "sending", true)",
        "api.injectDirective("c1", "Oui")",
        "retirerDirectiveReceipt("c1", 103)",
        "journaliserSaisie("c1", "Oui", "orientation")",
        "setDraftInput("c1", "")",
        "setDirectiveReceipt("c1", {id: 104, text: "Oui"}, "sending", true)",
        "api.injectDirective("c1", "Oui")",
        "retirerDirectiveReceipt("c1", 104)",
      ]
    `)
  })

  it('plan de la sélection : solde le tour affiché, rend l’issue', async () => {
    banc = monterLeBanc({ fils: { c1: [humain('Scoute'), agent('Voilà.', { turnId: 't1' })] } })
    await banc.monter()
    banc.releve()
    expect(await banc.hook.planSelection({ lots: [] } as never)).toEqual({ ok: true })
    expect(banc.releve()).toMatchInlineSnapshot(`
      [
        "api.plansDeLots("lancer-selection", "c1", undefined, undefined, {lots: []})",
      ]
    `)
    expect(banc.ctx.autoEtatsRef.current.get('c1')).toEqual({ tour: 'tour:t1', prompt: null })
  })

  it('reconnexion : le service que l’erreur nomme', async () => {
    banc = monterLeBanc({
      fils: { c1: [humain('Relis'), agent('', { error: 'agy : session expirée' })] }
    })
    await banc.monter()
    banc.releve()
    banc.hook.ouvrirLogin()
    expect(banc.releve()).toEqual(['api.providerLogin("agy")'])
  })
})

describe('lancer en fils', () => {
  const tache = (titre: string): Record<string, unknown> => ({
    titre,
    demande: `${titre} la page`,
    fichiers: []
  })
  const lancer = async (detail: Record<string, unknown>, api = {}): Promise<string[]> => {
    banc = monterLeBanc({
      api: {
        conversation: async () => ({
          messages: [
            { role: 'user', messageId: 'm1' },
            { role: 'assistant', messageId: 'm2', turnId: 't1' },
            { role: 'user', messageId: 'm3' }
          ]
        }),
        ...api
      }
    })
    const ecoute = (e: Event): void => banc.note('reçu', (e as CustomEvent).detail)
    window.addEventListener('autowin:fils-lances', ecoute)
    await banc.monter()
    banc.releve()
    const plan = [{ taches: [tache('Range')] }, { taches: [tache('Teste'), tache('Relis')] }]
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent('autowin:lancer-en-fils', {
          detail: {
            cle: 'carte',
            mode: 'fils',
            conversationId: 'c1',
            turnId: 't1',
            plan,
            ...detail
          }
        })
      )
    })
    await laisserFinir()
    const trace = banc.releve()
    window.removeEventListener('autowin:fils-lances', ecoute)
    return trace
  }

  it('une branche par groupe, depuis la demande qui précède la carte', async () => {
    expect(await lancer({})).toMatchInlineSnapshot(`
      [
        "api.conversation("c1")",
        "api.conversationsFork("c1", "m1")",
        "api.conversationsRename("copie", "Range")",
        "api.conversationsFork("c1", "m1")",
        "api.conversationsRename("copie", "Teste + Relis")",
        "api.conversations()",
        "convsRef =([{id: "c1", title: "c1", provider: "claude", category: ""}])",
        "setConvs([{id: "c1", title: "c1", provider: "claude", category: ""}])",
        "setConvViewMode("mosaic")",
        "ouvrirDansMosaique("c1")",
        "ouvrirDansMosaique("copie")",
        "envoyerALaSuite("copie", ["Range la page\\n\\n(Ce fil ne traite que cette tâche. Les autres tâches de…"])",
        "ouvrirDansMosaique("copie")",
        "envoyerALaSuite("copie", ["Teste la page\\n\\n(Ce fil ne traite que cette tâche. Les autres tâches de…", "Relis la page\\n\\n(Ce fil ne traite que cette tâche. Les autres tâches de…"])",
        "reçu({cle: "carte", mode: "fils", fils: [{id: "copie", titre: "Range"}, {id: "copie", titre: "Teste + Relis"}]})",
        "setAppNotice(fn)",
      ]
    `)
  })

  it('une branche refusée, une liste en panne : le reste part et se dit', async () => {
    let n = 0
    const trace = await lancer(
      {},
      {
        conversationsFork: () =>
          n++ ? Promise.resolve({ id: 'b2' }) : Promise.reject(new Error('disque plein')),
        conversationsRename: () => Promise.reject(new Error('non')),
        conversations: () => Promise.reject(new Error('liste'))
      }
    )
    expect(trace).toMatchInlineSnapshot(`
      [
        "api.conversation("c1")",
        "api.conversationsFork("c1", "m1")",
        "api.conversationsFork("c1", "m1")",
        "api.conversationsRename("b2", "Teste + Relis")",
        "api.conversations()",
        "setConvViewMode("mosaic")",
        "ouvrirDansMosaique("c1")",
        "ouvrirDansMosaique("b2")",
        "envoyerALaSuite("b2", ["Teste la page\\n\\n(Ce fil ne traite que cette tâche. Les autres tâches de…", "Relis la page\\n\\n(Ce fil ne traite que cette tâche. Les autres tâches de…"])",
        "reçu({cle: "carte", mode: "fils", fils: [{id: "b2", titre: "Teste + Relis"}], refus: ["fil 1 « Range » (disque plein)"]})",
        "setAppNotice(fn)",
      ]
    `)
  })

  it('rien ne part : aucune branche, fil illisible, réponse ou message introuvable', async () => {
    const recu = async (detail: Record<string, unknown>, api = {}): Promise<string[]> => {
      const trace = await lancer(detail, api)
      await banc.demonter()
      return trace.filter((l) => /reçu|setAppNotice|envoyerALaSuite/.test(l))
    }
    expect({
      aucuneBranche: await recu({}, { conversationsFork: async () => undefined }),
      illisible: await recu({}, { conversation: () => Promise.reject(new Error('illisible')) }),
      reponseAbsente: await recu({ turnId: 'absent' }),
      messageAbsent: await recu({ messageId: 'm1' }),
      planVide: await recu({ plan: [] }),
      ici: await recu({ mode: 'ici' })
    }).toMatchInlineSnapshot(`
      {
        "aucuneBranche": [
          "reçu({cle: "carte", mode: "fils", fils: [], refus: ["fil 1 « Range » (branche refusée)", "fil 2 « Teste + Relis » (branche refusée)"], rienNestParti: true})",
          "setAppNotice(fn)",
        ],
        "ici": [
          "envoyerALaSuite("c1", ["Range la page", "Teste la page", "Relis la page"])",
          "reçu({cle: "carte", mode: "ici", fils: []})",
          "setAppNotice(fn)",
        ],
        "illisible": [
          "reçu({cle: "carte", mode: "fils", fils: [], refus: ["fil d’origine illisible (illisible)"], rienNestParti: true})",
        ],
        "messageAbsent": [
          "reçu({cle: "carte", mode: "fils", fils: [], refus: ["message d’origine introuvable dans le fil"], rienNestParti: true})",
        ],
        "planVide": [
          "reçu({cle: "carte", mode: "fils", fils: [], refus: ["fil d’origine introuvable"], rienNestParti: true})",
        ],
        "reponseAbsente": [
          "reçu({cle: "carte", mode: "fils", fils: [], refus: ["réponse de la carte introuvable dans le fil enregistré"], rienNestParti: true})",
        ],
      }
    `)
  })
})
