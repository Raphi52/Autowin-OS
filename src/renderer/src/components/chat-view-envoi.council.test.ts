// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { chargeDuTour, recevoirLeRefus } from './chat-view-envoi-etapes'
import { patchLast } from './chat-view-fil'
import { deciderRelanceAuto } from './chat-auto-mode'
import { agent, humain, monterLeBanc, piece } from './chat-view-envoi.harness'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

const council = [
  { provider: 'claude', model: 'claude-opus-4-8' },
  { provider: 'agy', model: 'gemini-4-hydrogen' },
  { provider: 'codex', model: 'gpt-6-luna' }
]
const question = '/council Que retenir de ce document ?'
const pieces = [piece('projet.txt')]

it('bloque au point d’envoi même si le bouton ne connaît pas encore la lecture', async () => {
  const pilotChat = vi.fn()
  const b = monterLeBanc({ saisie: question, api: { pilotChat } })
  try {
    await b.monter()
    b.brouillon('c1').lectures = 1
    await b.hook.send(undefined, { council })
    expect(pilotChat).not.toHaveBeenCalled()
    expect(b.brouillon('c1').input).toBe(question)
    expect(b.releve().join('\n')).toMatch(/setDraftError.*lecture/i)
  } finally {
    await b.demonter()
  }
})

it('rattache une seule fois la suite reçue par patchLast au calcul repris pendant le refus', async () => {
  const reprise = { status: 'streaming', done: false, turnId: 'repris' }
  const file = [{ id: 1, text: 'Ensuite' }]
  const drainerApresVerrou = vi.fn()
  const b = monterLeBanc({
    saisie: question,
    fils: { c1: [humain('Calcul'), agent('En cours', reprise)] },
    ctx: { drainerApresVerrou },
    api: {
      pilotChatActive: async () => ({ active: true }),
      pilotChat: async () => {
        patchLast(b.ctx, 'c1', (m) => {
          m.parts.push({ kind: 'text', text: 'Suite du calcul' })
        })
        b.ctx.queueRef.current.set('c1', file)
        b.ctx.drainApresVerrouRef.current.add('c1')
        return { ok: false, councilNonEnregistre: true, turnId: 'refus', error: 'Indisponible' }
      }
    }
  })
  try {
    await b.monter()
    await b.hook.send(undefined, { council })
    const fil = b.ctx.liveMessagesRef.current.get('c1')
    expect(fil).toHaveLength(2)
    expect(fil).toEqual([
      humain('Calcul'),
      agent('En cours', {
        ...reprise,
        parts: [
          { kind: 'text', text: 'En cours' },
          { kind: 'text', text: 'Suite du calcul' }
        ]
      })
    ])
    expect(b.ctx.busyConversationsRef.current.has('c1')).toBe(true)
    expect(b.ctx.queueRef.current.get('c1')).toEqual(file)
    expect(drainerApresVerrou).not.toHaveBeenCalled()
    expect(b.ctx.sendLocksRef.current.size).toBe(0)
  } finally {
    await b.demonter()
  }
})

it('garde une vraie demande identique et sa réponse si le fil a été remplacé', async () => {
  const vraiFil = [humain(question), agent('Réponse enregistrée', { turnId: 'existant' })]
  const b = monterLeBanc({
    saisie: question,
    api: {
      pilotChat: async () => {
        b.ctx.liveMessagesRef.current.set('c1', structuredClone(vraiFil))
        return { ok: false, councilNonEnregistre: true, turnId: 'refus' }
      }
    }
  })
  try {
    await b.monter()
    await b.hook.send(undefined, { council })
    expect(b.ctx.liveMessagesRef.current.get('c1')).toEqual(vraiFil)
  } finally {
    await b.demonter()
  }
})

it('rend le conseil si la préparation échoue après création et avant ouverture du fil', async () => {
  const pilotChat = vi.fn()
  const setDraftInput = vi.fn()
  const poserCompteArme = vi.fn().mockRejectedValue(new Error('Compte indisponible'))
  const b = monterLeBanc({
    actif: null,
    saisie: question + '  ',
    ctx: { poserCompteArme, setDraftInput },
    api: { pilotChat }
  })
  try {
    await b.monter()
    const origine = b.ctx.composerDraftKeyRef.current
    await b.hook.send(undefined, { council })
    expect(poserCompteArme).toHaveBeenCalledWith('neuf')
    expect(setDraftInput).toHaveBeenLastCalledWith(origine, question + '  ', {
      refus: {
        membres: council,
        turnId: expect.any(String),
        motif: expect.stringContaining('Compte indisponible')
      }
    })
    expect(b.ctx.liveMessagesRef.current.has('neuf')).toBe(false)
    expect(b.ctx.sendLocksRef.current.size).toBe(0)
    expect(pilotChat).not.toHaveBeenCalled()
  } finally {
    await b.demonter()
  }
})

it('retire uniquement la tentative refusée même si le fil a été relu avant la réponse', async () => {
  const precedents = [
    humain('Demande ordinaire'),
    agent('Réponse terminée', { status: 'completed', done: true })
  ]
  const avant = structuredClone(precedents)
  const markResponseDisplayed = vi.fn()
  const b = monterLeBanc({
    saisie: question,
    fils: { c1: precedents },
    api: {
      markResponseDisplayed,
      pilotChat: async () => {
        b.ctx.liveMessagesRef.current.set('c1', precedents)
        return { ok: false, councilNonEnregistre: true, error: 'Catalogue indisponible' }
      }
    }
  })
  try {
    await b.monter()
    await b.hook.send(undefined, { council })
    expect(b.ctx.liveMessagesRef.current.get('c1')).toEqual(avant)
    expect(b.brouillon('c1').input).toBe(question)
    expect(markResponseDisplayed).not.toHaveBeenCalled()
    expect(b.ctx.busyConversationsRef.current.size).toBe(0)
    expect(b.ctx.sendLocksRef.current.size).toBe(0)
  } finally {
    await b.demonter()
  }
})

it('garde le tour repris et ses messages arrivés pendant le refus, sans le clore ni vider la file', async () => {
  const enCours = [
    humain('Travail en cours'),
    agent('Suite reçue', {
      status: 'streaming',
      done: false,
      turnId: 'repris'
    }),
    agent('Récapitulatif de reprise')
  ]
  const markResponseDisplayed = vi.fn()
  const drainerApresVerrou = vi.fn()
  const pilotChat = vi.fn(async () => {
    b.ctx.liveMessagesRef.current.set('c1', enCours)
    b.ctx.drainApresVerrouRef.current.add('c1')
    return {
      ok: false,
      cancelled: false,
      councilNonEnregistre: true,
      error: 'Indisponible',
      turnId: 'refus'
    }
  })
  const b = monterLeBanc({
    saisie: question,
    ctx: { drainerApresVerrou },
    api: { pilotChat, markResponseDisplayed, pilotChatActive: async () => ({ active: true }) }
  })
  try {
    await b.monter()
    await b.hook.send(undefined, { council })
    expect.soft(b.ctx.liveMessagesRef.current.get('c1')).toEqual(enCours)
    expect.soft(b.ctx.busyConversationsRef.current.has('c1')).toBe(true)
    expect.soft(drainerApresVerrou).not.toHaveBeenCalled()
    expect(b.brouillon('c1').input).toBe(question)
    expect(pilotChat).toHaveBeenCalledTimes(1)
    expect(markResponseDisplayed).not.toHaveBeenCalled()
    expect(b.ctx.sendLocksRef.current.size).toBe(0)
  } finally {
    await b.demonter()
  }
})

it('refuse avant création du fil et effacement si une indication du run fait dépasser la limite', async () => {
  const saisie = '/council ' + 'x'.repeat(7965) + ' @run:a'
  const pilotChat = vi.fn().mockResolvedValue({ ok: true })
  const conversationsCreate = vi.fn().mockResolvedValue({ id: 'neuf' })
  const b = monterLeBanc({ actif: null, saisie, api: { pilotChat, conversationsCreate } })
  try {
    await b.monter()
    b.ctx.mentionSourcesRef.current.runs.push({ kind: 'run', id: 'a', label: 'A', hint: 'vert' })
    await b.hook.send(undefined, { council })
    expect(conversationsCreate).not.toHaveBeenCalled()
    expect(pilotChat).not.toHaveBeenCalled()
    expect(b.brouillon('__nouveau__').input).toBe(saisie)
    expect(b.ctx.sendLocksRef.current.size).toBe(0)
    expect(b.releve().join('\n')).toMatch(/setDraftError.*8\s?000/)
  } finally {
    await b.demonter()
  }
})

it('envoie une seule fois les indications validées même si les sources changent à la création du fil', async () => {
  const saisie = '/council Décider @run:a @fichier:note.txt'
  const run = { kind: 'run' as const, id: 'a', label: 'A', hint: 'vert' }
  const pilotChat = vi.fn().mockResolvedValue({ ok: true })
  const b = monterLeBanc({
    actif: null,
    saisie,
    api: {
      pilotChat,
      conversationsCreate: async () => {
        run.hint = 'nouveau'.repeat(1200)
        return { id: 'neuf' }
      }
    }
  })
  try {
    await b.monter()
    b.ctx.mentionSourcesRef.current.runs.push(run)
    await b.hook.send(undefined, { council })
    expect(pilotChat.mock.calls).toHaveLength(1)
    const [messages, id] = pilotChat.mock.calls[0]
    expect(id).toBe('neuf')
    expect(messages[0].content).toBe(
      saisie + '\n\n[contexte désigné]\n- run a (vert)\n- fichier note.txt'
    )
    expect(messages[0].council).toEqual(council)
    expect(b.ctx.liveMessagesRef.current.get('neuf')?.[0]).toMatchObject({ content: saisie })
  } finally {
    await b.demonter()
  }
})

it('joint le conseil au dernier message uniquement, sans le recopier dans le fil', () => {
  const fil = [humain('Premier avis'), agent('Voici.'), humain(question), agent('')]
  const mentions = { files: [], runs: [] }
  expect(chargeDuTour(fil, pieces, mentions, council)).toEqual([
    { role: 'user', content: 'Premier avis' },
    { role: 'assistant', content: 'Voici.' },
    { role: 'user', content: question, attachments: pieces, council }
  ])
  expect(fil[2]).not.toHaveProperty('council')
  const suite = [...fil, humain('Merci'), agent('')]
  expect(chargeDuTour(suite, [], mentions).some((m) => m.council)).toBe(false)
})

it('ne programme aucune reprise du conseil sur une surcharge', () => {
  const erreur = { ok: false, error: 'API Error: 529 Overloaded' }
  const ctx = { patchLast: vi.fn() }
  expect(recevoirLeRefus(ctx, 'A', erreur, 0, undefined)).not.toBeNull()
  expect(recevoirLeRefus(ctx, 'A', erreur, null, undefined)).toBeNull()
})

it('même réouvert en mode auto, le conseil reste consultatif', () => {
  const fil = [
    humain(question),
    agent('👉 Recommandé\nRelis le code\nAUTOWIN_PROMPT_V1: [95] Relis le code')
  ]
  const decision = deciderRelanceAuto({
    fil,
    actif: true,
    occupe: false,
    dernierTourTraite: null,
    dernierPromptEnvoye: null,
    brouillonPresent: false
  })
  expect(decision.action).toBe('attendre')
})
