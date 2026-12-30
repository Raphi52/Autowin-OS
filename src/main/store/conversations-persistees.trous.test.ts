import '../fichiers/disque-en-memoire.test-helpers'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConversationStore, type Conversation } from './conversations'
import {
  ConversationPersistenceError,
  attendreEcrituresConversations,
  conversationArchiveDir,
  conversationJournalPath,
  lireConversationsSansGel,
  loadConversations,
  oublierArchiveDuDisque,
  persistConversations,
  readConversationIdFloor,
  saveConversations,
  writeConversationIdFloor
} from './conversations-disk'

/**
 * Ce qui reste sur le disque quand tout va bien, et quand une écriture, une lecture ou une suppression
 * échoue. Un dossier posé à la place d’un fichier provoque l’échec, sans doubler le code surveillé.
 */
const JOUR = 24 * 60 * 60 * 1000
const MAINTENANT = Date.parse('2026-10-14T12:00:00.000Z')
const racines: string[] = []
let avertis: string[] = []
beforeEach(() => {
  avertis = []
  const noter = (...morceaux: unknown[]): void => void avertis.push(morceaux.map(String).join(' '))
  vi.spyOn(console, 'warn').mockImplementation(noter)
  vi.spyOn(console, 'error').mockImplementation(noter)
})
afterEach(async () => {
  vi.useRealTimers()
  await attendreEcrituresConversations()
  vi.restoreAllMocks()
  for (const racine of racines.splice(0)) rmSync(racine, { recursive: true, force: true })
})
const chemin = (): string => {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-persistees-'))
  racines.push(racine)
  return join(racine, 'donnees', 'conversations.json')
}
const ecrire = (cible: string, contenu: string): void => {
  mkdirSync(dirname(cible), { recursive: true })
  writeFileSync(cible, contenu)
}
const fil = (id: string, champs: Partial<Conversation> = {}): Conversation =>
  ({
    id,
    title: `Fil ${id}`,
    provider: 'claude',
    messages: [],
    createdAt: 1,
    updatedAt: 1,
    ...champs
  }) as Conversation
const ids = (liste: readonly Conversation[]): string[] => liste.map((c) => c.id)
const attendre = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
const SCHEMA = 'autowin.conversation-change/v1'
const ligne = (record: object): string => JSON.stringify({ schema: SCHEMA, ...record })

describe('le numéro du prochain fil, gardé à part', () => {
  it.each([
    ['12\n', 12],
    ['1', 1],
    ['0', 0],
    ['-4', 0],
    ['abc', 0],
    ['', 0]
  ])('%j se lit %i', (texte, attendu) => {
    const p = chemin()
    ecrire(`${p}.next-id`, texte)
    expect(readConversationIdFloor(p)).toBe(attendu)
  })

  it('il ne fait que monter, et un numéro invalide ne l’écrase pas', () => {
    const p = chemin()
    expect(readConversationIdFloor(p)).toBe(0)
    for (const [ecrit, lu] of [
      [5, 5],
      [3, 5],
      [Number.NaN, 5],
      [6, 6]
    ]) {
      writeConversationIdFloor(ecrit, p)
      expect(readConversationIdFloor(p)).toBe(lu)
    }
  })

  it('un numéro plus haut déjà sur le disque est respecté', () => {
    const p = chemin()
    ecrire(`${p}.next-id`, '9')
    writeConversationIdFloor(4, p)
    expect(readConversationIdFloor(p)).toBe(9)
    writeConversationIdFloor(10, p)
    expect(readConversationIdFloor(p)).toBe(10)
  })

  it('une écriture ratée n’arrête rien, et se retente au prochain appel', () => {
    const p = chemin()
    mkdirSync(`${p}.next-id`, { recursive: true })
    expect(() => writeConversationIdFloor(7, p)).not.toThrow()
    rmSync(`${p}.next-id`, { recursive: true })
    writeConversationIdFloor(7, p)
    expect(readConversationIdFloor(p)).toBe(7)
  })
})

describe('un fichier de conversations abîmé', () => {
  it('se répare depuis son fichier temporaire, en gardant l’original de côté', async () => {
    for (const lire of [
      async (p: string) => loadConversations(p),
      async (p: string) => (await lireConversationsSansGel(p)).conversations
    ]) {
      const p = chemin()
      ecrire(p, '[{"id": coupé')
      ecrire(`${p}.tmp`, JSON.stringify([fil('conv-1')]))
      expect(ids(await lire(p))).toEqual(['conv-1'])
      expect(readFileSync(`${p}.corrupt`, 'utf8')).toBe('[{"id": coupé')
      expect(ids(JSON.parse(readFileSync(p, 'utf8')))).toEqual(['conv-1'])
    }
  })

  it.each([
    ['du texte coupé', '[{', undefined, /corrompu: /],
    ['pas une liste', '{}', undefined, /corrompu: /],
    [
      'deux fils du même identifiant',
      JSON.stringify([fil('a'), fil('a')]),
      undefined,
      /corrompu: /
    ],
    ['un fil sans identifiant', JSON.stringify([{ title: 'x' }]), undefined, /corrompu: /],
    ['un temporaire abîmé lui aussi', '[{', '[{', /récupération temporaire impossible/]
  ])('%s : l’échec est nommé, avec sa cause, et rien n’est touché', async (_, texte, tmp, dit) => {
    const p = chemin()
    ecrire(p, texte)
    if (tmp) ecrire(`${p}.tmp`, tmp)
    for (const lire of [async () => loadConversations(p), () => lireConversationsSansGel(p)]) {
      const erreur = await lire().then(
        () => undefined,
        (e: unknown) => e
      )
      expect(erreur).toBeInstanceOf(ConversationPersistenceError)
      expect((erreur as Error).message).toMatch(dit)
      expect((erreur as Error).cause).toBeInstanceOf(Error)
    }
    expect(readFileSync(p, 'utf8')).toBe(texte)
  })

  it('absent, il se lit vide ; illisible pour une autre raison, l’échec remonte', async () => {
    const p = chemin()
    expect(await lireConversationsSansGel(p)).toMatchObject({
      conversations: [],
      journalPresent: false
    })
    mkdirSync(conversationJournalPath(p), { recursive: true })
    await expect(lireConversationsSansGel(p)).rejects.toThrow()
  })

  it('une sauvegarde impossible dit pourquoi', () => {
    const p = chemin()
    mkdirSync(p, { recursive: true })
    expect(() => saveConversations([fil('conv-1')], p)).toThrow(
      /Écriture du store conversations impossible: .* — \w*Error: \S/
    )
  })
})

describe('le journal rejoué au démarrage', () => {
  const rejouer = async (
    lignes: string[],
    base: Conversation[] = [fil('conv-1', { messages: [] })]
  ): Promise<{ conversations: Conversation[]; supprimees: string[] }> => {
    const p = chemin()
    ecrire(p, JSON.stringify(base))
    ecrire(conversationJournalPath(p), lignes.join('\n'))
    const lu = await lireConversationsSansGel(p)
    expect(lu.journalPresent).toBe(true)
    expect(loadConversations(p)).toEqual(lu.conversations)
    return { conversations: lu.conversations, supprimees: [...lu.supprimees] }
  }
  const message = { role: 'user', content: 'bonjour', ts: 5 }
  const ajout = (champs: object = {}): string =>
    ligne({ op: 'append-messages', id: 'conv-1', messages: [message], updatedAt: 9, ...champs })

  it('un fil ajouté, un message, un titre, une suppression : chaque ligne laisse son effet', async () => {
    const lu = await rejouer(
      [
        ligne({ op: 'upsert', conversation: fil('conv-2', { updatedAt: 20 }) }),
        ajout({ title: 'Neuf', origineTitre: 'auto' }),
        ligne({ op: 'delete', id: 'conv-3' }),
        ''
      ],
      [fil('conv-1'), fil('conv-3')]
    )
    expect(ids(lu.conversations)).toEqual(['conv-2', 'conv-1'])
    expect(lu.conversations[1]).toMatchObject({
      title: 'Neuf',
      origineTitre: 'auto',
      updatedAt: 9,
      messages: [{ content: 'bonjour' }]
    })
    expect(lu.supprimees).toEqual(['conv-3'])
    expect(avertis).toEqual([])
  })

  it('un titre vide ou une origine inconnue ne remplace rien', async () => {
    const lu = await rejouer([ajout({ title: '', origineTitre: 'robot' })])
    expect(lu.conversations[0].title).toBe('Fil conv-1')
    expect(lu.conversations[0].origineTitre).toBeUndefined()
  })

  it('un fil supprimé puis recréé n’est plus supprimé', async () => {
    const lu = await rejouer([
      ligne({ op: 'delete', id: 'conv-1' }),
      ligne({ op: 'upsert', conversation: fil('conv-1', { title: 'Revenu' }) })
    ])
    expect(lu.conversations.map((c) => c.title)).toEqual(['Revenu'])
    expect(lu.supprimees).toEqual([])
  })

  it('un évènement de tour se rejoue sur sa réponse', async () => {
    const reponse = { role: 'assistant', content: '', ts: 2, turnId: 't1', status: 'streaming' }
    const lu = await rejouer(
      [
        ligne({
          op: 'turn-event',
          id: 'conv-1',
          turnId: 't1',
          event: { kind: 'delta', streamId: 's', text: 'Voilà' },
          updatedAt: 30
        })
      ],
      [fil('conv-1', { messages: [reponse] as never })]
    )
    expect(lu.conversations[0].updatedAt).toBe(30)
    expect(lu.conversations[0].messages[0].content).toBe('Voilà')
  })

  it.each([
    ['conversation du delta introuvable', ajout({ id: 'conv-9' })],
    [
      'tour du delta introuvable',
      ligne({
        op: 'turn-event',
        id: 'conv-1',
        turnId: 'x',
        event: { kind: 'delta', streamId: 's', text: 'a' },
        updatedAt: 1
      })
    ],
    ['schema invalide', JSON.stringify({ op: 'delete', id: 'conv-1' })],
    ['opération de journal invalide', ligne({ op: 'inconnue' })],
    ['opération de journal invalide', ligne({ op: 'upsert', conversation: { id: 'x' } })],
    ['opération de journal invalide', ajout({ messages: [{ role: 'user' }] })],
    ['opération de journal invalide', ajout({ updatedAt: 'hier' })],
    ['opération de journal invalide', ligne({ op: 'delete' })]
  ])('« %s » : la ligne est écartée et nommée, les autres restent', async (raison, fautive) => {
    const lu = await rejouer([ajout(), fautive, ajout()])
    expect(ids(lu.conversations)).toEqual(['conv-1'])
    expect(lu.conversations[0].messages).toHaveLength(2)
    expect(avertis[0]).toContain('1 ligne(s) de journal ecartee(s)')
    expect(avertis[0]).toContain(`ligne 2: ${raison}`)
  })

  it('une dernière ligne coupée se tait ; coupée au milieu, le journal est déclaré abîmé', async () => {
    const lu = await rejouer([ajout(), '{"schema": "auto', '', ''])
    expect(lu.conversations[0].messages).toHaveLength(1)
    await expect(rejouer([ajout(), '{"schema": "auto', ajout()])).rejects.toThrow(
      /Journal conversations corrompu ligne 2/
    )
  })
})

describe('un store branché sur le disque', () => {
  const brancher = (
    p: string,
    options?: Parameters<typeof persistConversations>[2]
  ): {
    store: ConversationStore
    persistance: ReturnType<typeof persistConversations>
    a: (ms: number) => void
  } => {
    let horloge = MAINTENANT
    const store = new ConversationStore(() => horloge)
    const persistance = persistConversations(store, p, options)
    return { store, persistance, a: (ms) => void (horloge = ms) }
  }
  const archive = (p: string, id: string): string => join(conversationArchiveDir(p), `${id}.json`)
  const deposerArchive = (p: string, conversation: Conversation): void =>
    ecrire(archive(p, conversation.id), JSON.stringify(conversation))

  it('la première ouverture crée un fichier vide', () => {
    const p = chemin()
    brancher(p)
    expect(readFileSync(p, 'utf8')).toBe('[]')
  })

  it('la fermeture écrit ce qui attendait, avec le numéro suivant, et l’attente n’écrit plus rien', async () => {
    const p = chemin()
    const { store, persistance } = brancher(p)
    const { id } = store.create({ title: 'A', provider: 'claude' })
    await attendreEcrituresConversations()
    store.beginTurn(id, { content: 'Q' }, { turnId: 't' })
    await attendreEcrituresConversations()
    store.applyTurnEvent(id, 't', { kind: 'delta', streamId: 's', text: 'dernier mot' })
    persistance()
    expect(JSON.stringify(loadConversations(p))).toContain('dernier mot')
    expect(readConversationIdFloor(p)).toBe(store.idFloor())
    const avant = readFileSync(p, 'utf8')
    await attendre(200)
    await attendreEcrituresConversations()
    expect(existsSync(conversationJournalPath(p))).toBe(false)
    expect(readFileSync(p, 'utf8')).toBe(avant)
  })

  it('une écriture refusée se retente toute seule, sans rien perdre ni doubler', async () => {
    const p = chemin()
    const { store } = brancher(p)
    mkdirSync(conversationJournalPath(p))
    const { id } = store.create({ title: 'A', provider: 'claude' })
    store.append(id, { role: 'user', content: 'un' })
    await attendreEcrituresConversations()
    expect(loadConversations.bind(null, p)).toThrow()
    rmSync(conversationJournalPath(p), { recursive: true })
    await attendre(200)
    await attendreEcrituresConversations()
    const relu = loadConversations(p)
    expect(relu.map((c) => c.messages.map((m) => m.content))).toEqual([['un']])
  })

  it('fermeture où ni le fichier ni le journal ne s’écrivent : l’échec est dit, avec le nombre perdu', () => {
    const p = chemin()
    const { store, persistance } = brancher(p)
    const { id } = store.create({ title: 'A', provider: 'claude' })
    return attendreEcrituresConversations().then(async () => {
      store.beginTurn(id, { content: 'Q' }, { turnId: 't' })
      await attendreEcrituresConversations()
      rmSync(p)
      rmSync(conversationJournalPath(p))
      mkdirSync(p)
      mkdirSync(conversationJournalPath(p))
      store.applyTurnEvent(id, 't', { kind: 'delta', streamId: 's', text: 'x' })
      persistance()
      expect(avertis.join('\n')).toMatch(/ÉCHEC d'écriture, 1 changement\(s\) perdu\(s\)/)
      // Le changement reste en attente : la fermeture suivante l’écrit.
      rmSync(p, { recursive: true })
      rmSync(conversationJournalPath(p), { recursive: true })
      persistance()
      expect(ids(loadConversations(p))).toEqual([id])
    })
  })

  it('les archives se rechargent, se comptent, et leur numéro n’est jamais redonné', async () => {
    const p = chemin()
    saveConversations([fil('conv-2')], p)
    deposerArchive(p, fil('conv-41', { title: 'Rangé' }))
    deposerArchive(p, fil('conv-40'))
    ecrire(archive(p, 'conv-39'), '{coupé')
    mkdirSync(archive(p, 'conv-38'))
    const vues: number[] = []
    const { store, persistance } = brancher(p, { onArchivesChargees: (n) => void vues.push(n) })
    expect(await persistance.archivesChargees).toBe(2)
    expect(store.get('conv-41')?.title).toBe('Rangé')
    expect(vues).toEqual([2])
    expect(avertis.join('\n')).toContain(
      '2 archive(s) illisible(s), gardée(s) sur le disque : conv-38, conv-39'
    )
    expect(store.create({ title: 'N', provider: 'claude' }).id).toBe('conv-42')
    expect(readConversationIdFloor(p)).toBeGreaterThanOrEqual(42)
  })

  it('un fil archivé puis supprimé quitte le disque, et ne revient pas', async () => {
    const p = chemin()
    saveConversations([], p)
    deposerArchive(p, fil('conv-4'))
    const { store, persistance } = brancher(p)
    await persistance.archivesChargees
    store.remove('conv-4')
    expect(existsSync(archive(p, 'conv-4'))).toBe(false)
    await attendreEcrituresConversations()
    const suivant = brancher(p)
    await suivant.persistance.archivesChargees
    expect(suivant.store.get('conv-4')).toBeUndefined()
  })

  it('une archive qui résiste à sa suppression est marquée, puis retirée au démarrage suivant', async () => {
    const p = chemin()
    saveConversations([fil('conv-4')], p)
    mkdirSync(archive(p, 'conv-4'), { recursive: true })
    const marque = join(conversationArchiveDir(p), 'conv-4.supprime')
    const { store } = brancher(p)
    store.remove('conv-4')
    await attendreEcrituresConversations()
    expect(existsSync(marque)).toBe(true)
    expect(avertis.join('\n')).toContain('archive de conv-4 non supprimée')
    // Tant qu’elle résiste, la marque reste et le fil ne revient pas.
    const encore = brancher(p)
    await attendre(30)
    expect(existsSync(marque)).toBe(true)
    expect(encore.store.get('conv-4')).toBeUndefined()
    rmSync(archive(p, 'conv-4'), { recursive: true })
    deposerArchive(p, fil('conv-4'))
    const libre = brancher(p)
    expect(libre.store.get('conv-4')).toBeUndefined()
    await attendre(30)
    await attendreEcrituresConversations()
    expect(readdirSync(conversationArchiveDir(p))).toEqual([])
  })

  it('oublier l’archive d’un fil retire ses deux traces, et rien pour un nom qui sort du dossier', async () => {
    const p = chemin()
    deposerArchive(p, fil('conv-4'))
    ecrire(join(conversationArchiveDir(p), 'conv-4.supprime'), '')
    ecrire(join(dirname(p), 'voisin.json'), 'à garder')
    await oublierArchiveDuDisque(p, '../voisin')
    expect(existsSync(join(dirname(p), 'voisin.json'))).toBe(true)
    await oublierArchiveDuDisque(p, 'conv-4')
    expect(readdirSync(conversationArchiveDir(p))).toEqual([])
  })

  it('ne range qu’au-delà du délai, et jamais un fil occupé ou en train de répondre', async () => {
    const p = chemin()
    const { store, persistance, a } = brancher(p, { filOccupe: (id) => id === 'conv-3' })
    a(MAINTENANT - 3 * JOUR)
    for (const title of ['pile', 'vieux', 'occupé', 'répond'])
      store.create({ title, provider: 'claude' })
    const [pile, vieux, occupe, repond] = ['conv-1', 'conv-2', 'conv-3', 'conv-4']
    a(MAINTENANT - 3 * JOUR - 1)
    store.append(vieux, { role: 'user', content: 'x' })
    store.append(occupe, { role: 'user', content: 'x' })
    store.beginTurn(repond, { content: 'Q' }, { turnId: 't' })
    expect(await persistance.archiver(MAINTENANT)).toBe(1)
    expect(readdirSync(conversationArchiveDir(p))).toEqual([`${vieux}.json`])
    expect(ids(loadConversations(p)).sort()).toEqual([pile, occupe, repond])
    expect(store.get(vieux)?.messages[0].content).toBe('x')
    expect(await persistance.archiver(MAINTENANT)).toBe(0)
  })

  it('un rangement dont la réécriture échoue le dit, et garde les changements en attente', async () => {
    const p = chemin()
    const { store, persistance, a } = brancher(p)
    a(MAINTENANT - 9 * JOUR)
    const vieux = store.create({ title: 'V', provider: 'claude' }).id
    a(MAINTENANT)
    const actif = store.create({ title: 'A', provider: 'claude' }).id
    store.beginTurn(actif, { content: 'Q' }, { turnId: 't' })
    await attendreEcrituresConversations()
    store.applyTurnEvent(actif, 't', { kind: 'delta', streamId: 's', text: 'en attente' })
    rmSync(p)
    mkdirSync(p)
    await expect(persistance.archiver(MAINTENANT)).rejects.toThrow()
    expect(readFileSync(conversationJournalPath(p), 'utf8')).toContain('en attente')
    expect(existsSync(`${p}.archivage.tmp`)).toBe(false)
    rmSync(p, { recursive: true })
    expect(ids(loadConversations(p)).sort()).toEqual([vieux, actif])
  })

  it('la passe programmée part après son délai, puis à chaque intervalle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] })
    const p = chemin()
    const dit = vi.spyOn(console, 'log').mockImplementation(() => undefined)
    const { store, a } = brancher(p, {
      archivage: { apresMs: 1_000, intervalleMs: 500, seuilMs: JOUR }
    })
    a(Date.now() - 9 * JOUR)
    const ranger = async (ms: number): Promise<void> => {
      await vi.advanceTimersByTimeAsync(ms)
      for (let i = 0; i < 40; i++) await new Promise<void>((r) => setImmediate(r))
      await attendreEcrituresConversations()
    }
    store.create({ title: 'V', provider: 'claude' })
    await ranger(999)
    expect(existsSync(conversationArchiveDir(p))).toBe(false)
    await ranger(1)
    expect(readdirSync(conversationArchiveDir(p))).toEqual(['conv-1.json'])
    expect(dit.mock.calls.flat()).toEqual([
      '[conversations] 1 conversation(s) inactive(s) archivée(s)'
    ])
    store.create({ title: 'W', provider: 'claude' })
    await ranger(500)
    expect(readdirSync(conversationArchiveDir(p)).sort()).toEqual(['conv-1.json', 'conv-2.json'])
  })

  it('le journal trop gros est replié dans le fichier principal', async () => {
    const p = chemin()
    const { store } = brancher(p)
    const { id } = store.create({ title: 'A', provider: 'claude' })
    await attendreEcrituresConversations()
    const journal = conversationJournalPath(p)
    writeFileSync(journal, Buffer.alloc(16 * 1024 * 1024))
    expect(statSync(journal).size).toBe(16 * 1024 * 1024)
    store.append(id, { role: 'user', content: 'après' })
    store.rename(id, 'B')
    await attendre(200)
    await attendreEcrituresConversations()
    expect(JSON.parse(readFileSync(p, 'utf8'))[0].title).toBe('B')
    expect(existsSync(journal) ? statSync(journal).size : 0).toBeLessThan(10_000)
  })

  it('un repli refusé garde le journal, et le changement s’écrit au passage suivant', async () => {
    const p = chemin()
    const { store } = brancher(p)
    const { id } = store.create({ title: 'A', provider: 'claude' })
    await attendreEcrituresConversations()
    const journal = conversationJournalPath(p)
    writeFileSync(journal, Buffer.alloc(16 * 1024 * 1024))
    rmSync(p)
    mkdirSync(p)
    store.append(id, { role: 'user', content: 'après' })
    await attendreEcrituresConversations()
    expect(existsSync(journal)).toBe(true)
    rmSync(p, { recursive: true })
    await attendre(200)
    await attendreEcrituresConversations()
    expect(loadConversations(p).map((c) => c.messages.map((m) => m.content))).toEqual([['après']])
  })

  it('plusieurs écritures refusées d’affilée reviennent dans l’ordre où elles sont parties', async () => {
    const p = chemin()
    const { store } = brancher(p)
    const { id } = store.create({ title: 'A', provider: 'claude' })
    await attendreEcrituresConversations()
    const journal = conversationJournalPath(p)
    const avant = readFileSync(journal, 'utf8')
    rmSync(journal)
    mkdirSync(journal)
    for (const content of ['un', 'deux', 'trois']) store.append(id, { role: 'user', content })
    await attendreEcrituresConversations()
    rmSync(journal, { recursive: true })
    ecrire(journal, avant)
    await attendre(200)
    await attendreEcrituresConversations()
    expect(loadConversations(p)[0].messages.map((m) => m.content)).toEqual(['un', 'deux', 'trois'])
  })

  it('fermer juste après une création garde le numéro du fil suivant', () => {
    const p = chemin()
    const { store, persistance } = brancher(p)
    store.create({ title: 'A', provider: 'claude' })
    persistance()
    expect(readConversationIdFloor(p)).toBe(2)
  })

  it.each([
    ['le fichier se réécrit', false],
    ['le fichier résiste aussi', true]
  ])(
    'des messages refusés pendant un rangement restent, une fois et dans l’ordre : %s',
    async (_cas, fichierBloque) => {
      const p = chemin()
      const { store, persistance, a } = brancher(p)
      a(MAINTENANT - 9 * JOUR)
      store.create({ title: 'V', provider: 'claude' })
      a(MAINTENANT)
      const { id } = store.create({ title: 'A', provider: 'claude' })
      await attendreEcrituresConversations()
      const journal = conversationJournalPath(p)
      const avant = readFileSync(journal, 'utf8')
      rmSync(journal)
      mkdirSync(journal)
      if (fichierBloque) {
        rmSync(p)
        mkdirSync(p)
      }
      const textes = Array.from({ length: 120 }, (_, i) => `message ${i}`)
      for (const content of textes) store.append(id, { role: 'user', content })
      const rangement = persistance.archiver(MAINTENANT)
      if (fichierBloque) await expect(rangement).rejects.toThrow()
      else await rangement.catch(() => undefined)
      rmSync(journal, { recursive: true, force: true })
      if (fichierBloque) {
        rmSync(p, { recursive: true })
        ecrire(journal, avant)
      }
      await attendre(200)
      await attendreEcrituresConversations()
      const relu = loadConversations(p).find((c) => c.id === id)
      expect(relu?.messages.map((m) => m.content)).toEqual(textes)
    }
  )
})

describe('ce qui part sur le disque', () => {
  it('un texte que ses morceaux redonnent s’écrit vide, et se relit entier', () => {
    const p = chemin()
    const parts = [{ kind: 'text', text: 'bonjour' }]
    const double = { role: 'assistant', content: 'bonjour', ts: 1, parts }
    const autre = { role: 'assistant', content: 'tout autre', ts: 1, parts }
    saveConversations([fil('conv-1', { messages: [double, autre] as never })], p)
    const ecrits = JSON.parse(readFileSync(p, 'utf8'))[0].messages
    expect(ecrits.map((m: { content: string }) => m.content)).toEqual(['', 'tout autre'])
    expect(loadConversations(p)[0].messages.map((m) => m.content)).toEqual([
      'bonjour',
      'tout autre'
    ])
  })
})
