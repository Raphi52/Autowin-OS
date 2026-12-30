import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { outilsDuChat } from '../chat/chat-mcp'
import { AppCommandBus, CATALOG } from './commands'
import {
  cheminJournalMessagesFils,
  messagesAAfficher
} from '../conversations/messages-entre-fils-app'
import { lignesDuJournal } from '../../shared/messages-entre-fils'

/*
 * Les deux outils du chat qui remplacent `chat_send` comme canal ENTRE agents. Ce qui
 * est verrouillé ici : l'expéditeur vient du tour (fil + tour de l'appel), et l'envoi ne lance
 * JAMAIS de tour chez le destinataire — sauf un ORDRE vers un fil inactif, qui le réveille
 * (2026-10-25).
 */
let base: string
const maintenant = Date.now()

interface OptionsBus {
  /** Fils où un tour tourne déjà. */
  occupes?: string[]
  /** `false` : `tourDeChatActif` n'est pas câblé. */
  sonde?: boolean
  lancement?: () => Promise<{ ok: boolean; turnId?: string; error?: string }>
}

function bus(opts: OptionsBus = {}): {
  bus: AppCommandBus
  lances: string[]
  prompts: string[]
  evenements: unknown[]
} {
  const depot = process.cwd()
  const fils = [
    { id: 'conv-A', projectPath: depot, updatedAt: maintenant, messages: [] },
    { id: 'conv-B', projectPath: depot, updatedAt: maintenant, messages: [] },
    // Inactif depuis plus que le seuil d'archivage : n'est plus un destinataire.
    {
      id: 'conv-vieux',
      projectPath: depot,
      updatedAt: maintenant - 30 * 24 * 3_600_000,
      messages: []
    }
  ]
  const os = {
    executionWorkspace: depot,
    conversations: { get: (id: string) => fils.find((f) => f.id === id), listResumes: () => fils },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 })
  }
  const evenements: unknown[] = []
  const b = new AppCommandBus(os as never, (e: unknown) => evenements.push(e))
  const lances: string[] = []
  const prompts: string[] = []
  b.conversationExiste = () => true
  b.lancerDansConversation = async (id, prompt) => {
    lances.push(id)
    prompts.push(prompt)
    return opts.lancement ? opts.lancement() : { ok: true, turnId: 't' }
  }
  if (opts.sonde !== false) b.tourDeChatActif = (id) => (opts.occupes ?? []).includes(id)
  return { bus: b, lances, prompts, evenements }
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'bus-msg-fils-'))
  configureAutowinAppDataBase(base)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  rmSync(base, { recursive: true, force: true })
})

describe('un run repris après un redémarrage occupe son fil', () => {
  const ordre = (b: AppCommandBus, texte: string) =>
    b.exec('ecrire_a_un_fil', { destinataire: 'conv-B', texte, nature: 'ordre' }, 'conv-A')

  it('un ordre n’y réveille pas un second agent, puis le réveille une fois le run fini', async () => {
    const { bus: b, lances } = bus()
    const premier = b.suivreTravailRepris('conv-B')
    const second = b.suivreTravailRepris('conv-B')
    expect((await ordre(b, 'livre')).data).toMatchObject({ reveil: 'occupe' })
    // Le même geste rappelé ne retire pas l'autre run.
    premier()
    premier()
    expect((await ordre(b, 'livre maintenant')).data).toMatchObject({ reveil: 'occupe' })
    expect(lances).toEqual([])
    second()
    expect((await ordre(b, 'reprends')).data).toMatchObject({ reveil: 'lance' })
    expect(lances).toEqual(['conv-B'])
  })

  it('un run lancé sans tour de chat l’occupe aussi, et un autre fil reste libre', async () => {
    const { bus: b } = bus()
    b.registerOrchestration('conv-B')
    expect(b.filAuTravail('conv-B')).toBe(true)
    expect(b.filAuTravail('conv-A')).toBe(false)
  })
})

describe('ecrire_a_un_fil / lire_mes_messages par le bus', () => {
  it('l’expéditeur est le fil et le tour de l’appel ; aucun tour lancé chez le destinataire', async () => {
    const { bus: b, lances, evenements } = bus()
    const r = await b.exec(
      'ecrire_a_un_fil',
      {
        destinataire: 'conv-B',
        texte: 'j’ai besoin d’ajouter X',
        nature: 'question',
        de: 'conv-B',
        expediteur: 'utilisateur'
      },
      'conv-A',
      undefined,
      'tour-9'
    )
    expect(r.ok).toBe(true)
    expect(lances).toEqual([])
    const lignes = lignesDuJournal(readFileSync(cheminJournalMessagesFils(), 'utf8'))
    expect(lignes).toHaveLength(1)
    expect(lignes[0]).toMatchObject({
      a: 'conv-B',
      de: { fil: 'conv-A', tour: 'tour-9' },
      nature: 'question'
    })
    expect(evenements).toContainEqual({ type: 'refresh', scope: 'messages-fils' })
  })

  it('hors de tout fil, ou vers un fil archivé : refus lisible, rien d’écrit', async () => {
    const { bus: b } = bus()
    const sansFil = await b.exec('ecrire_a_un_fil', { destinataire: 'conv-B', texte: 'x' })
    expect(sansFil.ok).toBe(false)
    expect(sansFil.error).toMatch(/aucun fil d'origine/)
    const archive = await b.exec(
      'ecrire_a_un_fil',
      { destinataire: 'conv-vieux', texte: 'x' },
      'conv-A'
    )
    expect(archive.error).toMatch(/inconnu, archivé ou supprimé.*conv-B/)
  })

  it('un fil rangé dans l’archive après quelques jours reste un destinataire jusqu’à 14 jours', () => {
    // Le rangement en mémoire et les destinataires ont deux seuils : ranger plus tôt ne retire
    // personne des messages entre fils.
    const jour = 24 * 3_600_000
    const fils = [
      { id: 'conv-5j', updatedAt: maintenant - 5 * jour },
      { id: 'conv-13j', updatedAt: maintenant - 13 * jour },
      { id: 'conv-15j', updatedAt: maintenant - 15 * jour }
    ]
    const b = new AppCommandBus(
      { conversations: { get: () => undefined, listResumes: () => fils } } as never,
      () => undefined
    )
    const ctx = b.contexteDesFils(maintenant)
    expect(ctx.filsActifs()).toEqual(['conv-5j', 'conv-13j'])
    expect(ctx.estActif('conv-15j')).toBe(false)
  })

  it('le chef d’un plan répond à son lot rangé dans un autre dépôt ; l’ordre d’un fil hors du plan reste refusé', async () => {
    // Cas mesuré : le lot attendait la réponse du chef, et `ecrire_a_un_fil` refusait parce que
    // le lot travaille dans le dépôt du jeu, le chef dans celui d'Autowin.
    const depot = process.cwd()
    const autre = mkdtempSync(join(tmpdir(), 'lot-autre-depot-'))
    try {
      const fils = [
        { id: 'conv-chef', projectPath: depot, updatedAt: maintenant, messages: [] },
        { id: 'conv-voisin', projectPath: depot, updatedAt: maintenant, messages: [] },
        { id: 'conv-lot', projectPath: autre, updatedAt: maintenant, messages: [] }
      ]
      const b = new AppCommandBus(
        {
          executionWorkspace: depot,
          conversations: {
            get: (id: string) => fils.find((f) => f.id === id),
            listResumes: () => fils
          }
        } as never,
        () => undefined
      )
      b.conversationExiste = () => true
      b.tourDeChatActif = () => true
      const plan = { chef: 'conv-chef' } as never
      b.plansDeLots = {
        outil: () => ({ ok: true }) as never,
        lancerParOrdre: async () => ({ ok: true }),
        planDuFil: (f: string) =>
          f === 'conv-lot'
            ? { plan, role: 'enfant' as const, rang: 2 }
            : f === 'conv-chef'
              ? { plan, role: 'chef' as const }
              : undefined
      }
      const ordre = await b.exec(
        'ecrire_a_un_fil',
        { destinataire: 'conv-lot', texte: 'réponse : option 1', nature: 'ordre' },
        'conv-chef'
      )
      expect(ordre.error).toBeUndefined()
      expect(ordre.ok).toBe(true)
      expect(b.messagesDesFilsPourTour('conv-lot')).toContain('ordre DU CHEF DE TON PLAN')
      const retour = await b.exec(
        'ecrire_a_un_fil',
        { destinataire: 'conv-chef', texte: 'question au chef', nature: 'question' },
        'conv-lot'
      )
      expect(retour.ok).toBe(true)
      const voisin = await b.exec(
        'ecrire_a_un_fil',
        { destinataire: 'conv-lot', texte: 'x', nature: 'ordre' },
        'conv-voisin'
      )
      expect(voisin.error).toMatch(/autre dossier/)
    } finally {
      rmSync(autre, { recursive: true, force: true })
    }
  })

  it('le destinataire reçoit le bloc en tête de son tour, une fois ; l’outil ne rend ensuite que du neuf', async () => {
    const { bus: b } = bus()
    await b.exec(
      'ecrire_a_un_fil',
      { destinataire: 'conv-B', texte: 'premier' },
      'conv-A',
      undefined,
      't1'
    )
    const bloc = b.messagesDesFilsPourTour('conv-B')
    expect(bloc).toContain('nature « ordre » est du travail à faire')
    expect(bloc).toContain('premier')
    expect(b.messagesDesFilsPourTour('conv-B')).toBe('')
    const vide = await b.exec('lire_mes_messages', {}, 'conv-B')
    expect((vide.data as { messages: string }).messages).toBe('aucun message')
    await b.exec(
      'ecrire_a_un_fil',
      { destinataire: 'conv-B', texte: 'second' },
      'conv-A',
      undefined,
      't2'
    )
    const lu = await b.exec('lire_mes_messages', {}, 'conv-B')
    expect((lu.data as { messages: string }).messages).toContain('second')
    expect((lu.data as { messages: string }).messages).not.toContain('premier')
  })

  it('servis aux agents du chat ; chat_send renvoie l’information entre agents vers ecrire_a_un_fil', () => {
    expect(outilsDuChat(CATALOG)).toEqual(
      expect.arrayContaining(['ecrire_a_un_fil', 'lire_mes_messages', 'chat_send'])
    )
    const chatSend = CATALOG.find((c) => c.name === 'chat_send')
    expect(chatSend?.description).toMatch(/n utilise PAS chat_send.*ecrire_a_un_fil/)
    const ecrire = CATALOG.find((c) => c.name === 'ecrire_a_un_fil')
    // Aucun chemin de fichier en argument (RUN.md, verdict et tests hors d'atteinte).
    expect(Object.keys(ecrire?.args ?? {}).sort()).toEqual([
      'destinataire',
      'nature',
      'preuve',
      'repondA',
      'texte'
    ])
  })
})

/*
 * RÉVEIL PAR UN ORDRE (2026-10-25, demande de l'utilisateur) : un message de nature
 * « ordre » vers un fil INACTIF y lance un tour, signé « Ordre de conv-X ». L'ordre est noté remis
 * par ce réveil, pour ne pas revenir une seconde fois dans le bloc en tête du même tour ; si le
 * tour ne démarre pas, il redevient en attente.
 */
describe('un ordre réveille le fil destinataire inactif', () => {
  const ordre = { destinataire: 'conv-B', texte: 'relance les tests de x.ts', nature: 'ordre' }

  it('fil inactif → un tour lancé chez lui, signé « Ordre de conv-A », remis une seule fois', async () => {
    const { bus: b, lances, prompts } = bus()
    const r = await b.exec('ecrire_a_un_fil', ordre, 'conv-A', undefined, 't1')
    expect(r.ok).toBe(true)
    const envoi = r.data as { id: string; reveil: string; detail: string }
    expect(lances).toEqual(['conv-B'])
    expect(prompts[0]).toMatch(/^Ordre de conv-A \(/)
    expect(prompts[0]).toContain('relance les tests de x.ts')
    expect(prompts[0]).toContain(envoi.id)
    expect(prompts[0]).toMatch(/pas l.utilisateur/)
    expect(envoi.reveil).toBe('lance')
    expect(envoi.detail).toMatch(/tour lancé dans conv-B/)
    // Déjà dans le message du tour réveillé : le bloc en tête de tour ne le rejoue pas.
    expect(b.messagesDesFilsPourTour('conv-B')).toBe('')
    const lignes = lignesDuJournal(readFileSync(cheminJournalMessagesFils(), 'utf8'))
    expect(lignes.at(-1)).toMatchObject({ type: 'livre', fil: 'conv-B', par: 'reveil' })
  })

  it('jumeau : une information vers le même fil inactif ne lance aucun tour', async () => {
    const { bus: b, lances } = bus()
    const r = await b.exec('ecrire_a_un_fil', { ...ordre, nature: 'info' }, 'conv-A')
    expect(r.ok).toBe(true)
    expect(lances).toEqual([])
  })

  it('fil occupé → aucun tour lancé ; l’ordre attend son prochain outil ou son prochain tour', async () => {
    const { bus: b, lances } = bus({ occupes: ['conv-B'] })
    const r = await b.exec('ecrire_a_un_fil', ordre, 'conv-A')
    expect(lances).toEqual([])
    expect((r.data as { reveil: string }).reveil).toBe('occupe')
    expect(b.messagesDesFilsPourTour('conv-B')).toContain('relance les tests de x.ts')
  })

  it('activité du fil invérifiable (sonde absente) → aucun réveil', async () => {
    const { bus: b, lances } = bus({ sonde: false })
    const r = await b.exec('ecrire_a_un_fil', ordre, 'conv-A')
    expect(lances).toEqual([])
    expect((r.data as { reveil: string }).reveil).toBe('indisponible')
  })

  it.each([
    ['refusé', async () => ({ ok: false, error: 'budget épuisé' })],
    [
      'en panne',
      async (): Promise<{ ok: boolean }> => {
        throw new Error('budget épuisé')
      }
    ]
  ])('tour %s → l’ordre redevient en attente, cause nommée', async (_cas, lancement) => {
    const { bus: b, lances } = bus({ lancement })
    const r = await b.exec('ecrire_a_un_fil', ordre, 'conv-A')
    expect(r.ok).toBe(true)
    expect(lances).toEqual(['conv-B'])
    const envoi = r.data as { reveil: string; detail: string }
    expect(envoi.reveil).toBe('echec')
    expect(envoi.detail).toMatch(/budget épuisé/)
    expect(messagesAAfficher('conv-B').map((m) => m.livre)).toEqual([false])
    expect(b.messagesDesFilsPourTour('conv-B')).toContain('relance les tests de x.ts')
  })
})
