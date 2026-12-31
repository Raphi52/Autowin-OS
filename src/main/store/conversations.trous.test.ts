import { describe, expect, it } from 'vitest'
import {
  ConversationStore,
  LIMITE_FILS_ARCHIVES_RELUS,
  branchesARattacher,
  forkTitle,
  lastUserMessageAt,
  pointDeCoupure,
  resumeDuFil,
  type Conversation,
  type Msg
} from './conversations'
import { classer, type Candidat } from './conversations-classement'
import type { ConversationChange } from './conversations-persistance'

/**
 * Ce que chaque geste sur une conversation laisse derrière lui : le fil lui-même, ce que l'app est
 * prévenue d'écrire sur le disque, et ce que la recherche retrouve. Un geste qui oublie de prévenir se
 * perd au redémarrage sans que rien ne se voie avant.
 */
const DEPOT = 'D:\\projets\\essai'
const COPIE = 'D:\\projets\\copies\\essai-1'
const INCONNU = 'Conversation inconnue: conv-999'

function magasin(): { store: ConversationStore; ecrits: ConversationChange[]; avancer(): number } {
  let heure = 1000
  const store = new ConversationStore(() => heure)
  const ecrits: ConversationChange[] = []
  store.onChange = (change) => void ecrits.push(change)
  return { store, ecrits, avancer: () => (heure += 1000) }
}
const fil = (id: string, champs: Partial<Conversation> = {}): Conversation => ({
  schemaVersion: 3,
  id,
  title: `Fil ${id}`,
  provider: 'claude',
  messages: [],
  createdAt: 1,
  updatedAt: 1,
  ...champs
})
const msg = (role: Msg['role'], content: string, champs: Partial<Msg> = {}): Msg => ({
  messageId: `m-${content}`,
  role,
  content,
  ts: 5,
  ...champs
})
const ids = (trouvees: Array<{ id: string }>): string[] => trouvees.map(({ id }) => id)

describe('un réglage posé sur un fil', () => {
  type Geste = [
    nom: string,
    poser: (store: ConversationStore, id: string) => unknown,
    retirer: (store: ConversationStore, id: string) => unknown,
    champ: keyof Conversation,
    valeur: unknown
  ]
  const GESTES: Geste[] = [
    [
      'surligné',
      (s, i) => s.surligner(i, true),
      (s, i) => s.surligner(i, false),
      'surlignee',
      true
    ],
    [
      'inactif',
      (s, i) => s.marquerInactive(i, true),
      (s, i) => s.marquerInactive(i, false),
      'inactive',
      true
    ],
    ['privé', (s, i) => s.marquerPrive(i, true), (s, i) => s.marquerPrive(i, false), 'prive', true],
    [
      'interface générée',
      (s, i) => s.marquerUiGenerative(i, true),
      (s, i) => s.marquerUiGenerative(i, false),
      'uiGenerative',
      true
    ],
    [
      'compte',
      (s, i) => s.choisirCompteClaude(i, ' compte-2 '),
      (s, i) => s.choisirCompteClaude(i, '  '),
      'claudeAccountId',
      'compte-2'
    ],
    [
      'modèle',
      (s, i) => s.choisirModele(i, { provider: ' claude ', model: ' opus ', reasoningEffort: ' ' }),
      (s, i) => s.choisirModele(i, null),
      'modeleChoisi',
      { provider: 'claude', model: 'opus' }
    ],
    [
      'modèle des sous-agents',
      (s, i) => s.choisirModeleSousAgents(i, { provider: 'codex', reasoningEffort: 'high' }),
      (s, i) => s.choisirModeleSousAgents(i, { provider: ' ' }),
      'modeleSousAgents',
      { provider: 'codex', reasoningEffort: 'high' }
    ],
    [
      'dossier',
      (s, i) => s.rangerDansDossier(i, DEPOT),
      (s, i) => s.rangerDansDossier(i, null),
      'projectPath',
      DEPOT
    ],
    [
      'catégorie',
      (s, i) => s.rangerDansDossier(i, 'Perso'),
      (s, i) => s.rangerDansDossier(i, ' '),
      'categorie',
      'Perso'
    ]
  ]
  it.each(GESTES)(
    '%s : posé, écrit, puis retiré et réécrit',
    (_nom, poser, retirer, champ, valeur) => {
      const { store, ecrits } = magasin()
      const { id } = store.create({ title: 'T', provider: 'claude' })
      ecrits.length = 0
      expect(poser(store, id)).toBe(store.get(id))
      expect(store.get(id)?.[champ]).toEqual(valeur)
      expect(ecrits).toEqual([{ id, conversation: store.get(id), urgency: 'immediate' }])
      expect(retirer(store, id)).toBe(store.get(id))
      expect(store.get(id)).not.toHaveProperty(champ)
      expect(ecrits).toHaveLength(2)
    }
  )
  it.each(GESTES)('%s : un fil inconnu n’est ni créé ni écrit', (_nom, poser) => {
    const { store, ecrits } = magasin()
    expect(poser(store, 'conv-999')).toBeUndefined()
    expect(ecrits).toEqual([])
  })
  it('chaque écriture donne au fil un numéro de version de plus', () => {
    const { store } = magasin()
    expect(store.revision('conv-999')).toBe(0)
    const { id } = store.create({ title: 'T', provider: 'claude' })
    expect(store.revision(id)).toBe(1)
    store.surligner(id, true)
    expect(store.revision(id)).toBe(2)
  })
  it('un vrai dossier remplace la catégorie, la catégorie garde le dossier', () => {
    const { store } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude', projectPath: DEPOT })
    store.rangerDansDossier(id, 'Perso')
    expect(store.get(id)).toMatchObject({ projectPath: DEPOT, categorie: 'Perso' })
    store.rangerDansDossier(id, COPIE)
    expect(store.get(id)?.projectPath).toBe(COPIE)
    expect(store.get(id)).not.toHaveProperty('categorie')
  })
  it('renommer confirme le titre écrit, et refuse un fil inconnu', () => {
    const { store, ecrits } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    ecrits.length = 0
    expect(store.rename(id, 'Neuf')).toEqual({ id, title: 'Neuf' })
    expect(store.get(id)).toMatchObject({ title: 'Neuf', origineTitre: 'utilisateur' })
    expect(ids(ecrits)).toEqual([id])
    expect(store.rename('conv-999', 'x')).toBeUndefined()
  })
  it('entrer dans la copie puis en revenir s’écrivent tous les deux', () => {
    const { store, ecrits } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude', projectPath: DEPOT })
    ecrits.length = 0
    store.passerDansLaCopie(id, { chemin: COPIE, depot: DEPOT })
    // Un second passage ne prend pas la copie elle-même pour le dossier d'avant.
    store.passerDansLaCopie(id, { chemin: COPIE, depot: DEPOT })
    expect(store.get(id)?.copieDuFil?.dossierAvant).toBe(DEPOT)
    expect(store.revenirDeLaCopie(id)?.projectPath).toBe(DEPOT)
    expect(ecrits).toHaveLength(3)
    expect(store.passerDansLaCopie(id, { chemin: '', depot: DEPOT })).toBeUndefined()
    expect(store.passerDansLaCopie('conv-999', { chemin: COPIE, depot: DEPOT })).toBeUndefined()
    expect(store.revenirDeLaCopie('conv-999')).toBeUndefined()
    const { id: sansCopie } = store.create({ title: 'U', provider: 'claude', projectPath: DEPOT })
    expect(store.revenirDeLaCopie(sansCopie)).toBeUndefined()
    expect(store.get(sansCopie)?.projectPath).toBe(DEPOT)
  })
})

describe('les travaux rattachés à un fil', () => {
  it('un travail s’attache une fois, se détache, et seul un vrai changement s’écrit', () => {
    const { store, ecrits, avancer } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    ecrits.length = 0
    const t1 = avancer()
    expect(store.attachRun(id, 'a').runPaths).toEqual(['a'])
    expect(store.get(id)?.updatedAt).toBe(t1)
    avancer()
    store.attachRun(id, 'a')
    store.detachRun(id, 'b')
    expect(store.get(id)).toMatchObject({ runPaths: ['a'], updatedAt: t1 })
    expect(ecrits).toHaveLength(1)
    const t2 = avancer()
    expect(store.detachRun(id, 'a')).toMatchObject({ runPaths: [], updatedAt: t2 })
    expect(ecrits).toHaveLength(2)
  })
  it('détacher d’un fil qui n’a jamais rien porté ne l’écrit pas', () => {
    const { store, ecrits } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    ecrits.length = 0
    expect(store.detachRun(id, 'a')).not.toHaveProperty('runPaths')
    expect(ecrits).toEqual([])
  })
})

describe('un geste sur un fil inconnu est refusé en le nommant', () => {
  it.each<[string, (s: ConversationStore) => unknown]>([
    ['ajouter', (s) => s.append('conv-999', { role: 'user', content: 'x' })],
    ['noter une reprise', (s) => s.noterRepriseDuChantier('conv-999', 'r', () => 'x')],
    ['ouvrir un tour', (s) => s.beginTurn('conv-999', { content: 'x' }, { turnId: 't' })],
    ['continuer un tour', (s) => s.beginContinuationTurn('conv-999', { turnId: 't' })],
    ['évènement de tour', (s) => s.applyTurnEvent('conv-999', 't', { kind: 'done' })],
    ['attacher', (s) => s.attachRun('conv-999', 'a')],
    ['détacher', (s) => s.detachRun('conv-999', 'a')],
    ['lire les messages', (s) => s.messagesOf('conv-999')],
    ['bifurquer', (s) => s.fork('conv-999', 'm')]
  ])('%s', (_nom, geste) => {
    const { store, ecrits } = magasin()
    expect(() => geste(store)).toThrow(INCONNU)
    expect(ecrits).toEqual([])
  })
})

describe('écrire dans un fil', () => {
  it('chaque ajout part au journal avec ses messages, et la recherche le trouve aussitôt', () => {
    const { store, ecrits, avancer } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    expect(store.search('girafe')).toEqual([])
    ecrits.length = 0
    const t = avancer()
    store.append(id, { role: 'user', content: 'une girafe', attachments: [] })
    expect(store.get(id)?.updatedAt).toBe(t)
    expect(store.messagesOf(id)[0]).not.toHaveProperty('attachments')
    expect(ecrits[0].journal).toMatchObject({
      op: 'append-messages',
      messages: [{ role: 'user', content: 'une girafe' }],
      updatedAt: t
    })
    expect(ids(store.search('girafe'))).toEqual([id])
  })
  it('un tour ouvre une question et une réponse vide, liées, et le dit au journal', () => {
    const { store, ecrits } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.append(id, { role: 'user', content: 'avant' })
    expect(store.search('zebre')).toEqual([])
    ecrits.length = 0
    store.beginTurn(id, { content: 'un zèbre' }, { turnId: 't1' })
    const [avant, question, reponse] = store.messagesOf(id)
    expect(question.parentMessageId).toBe(avant.messageId)
    expect(reponse).toMatchObject({ parentMessageId: question.messageId, turnId: 't1' })
    expect(ecrits.map((e) => e.journal)).toMatchObject([
      { op: 'append-messages', messages: [{ content: 'un zèbre' }, { turnId: 't1' }] }
    ])
    expect(ids(store.search('zebre'))).toEqual([id])
  })
  it('une suite de tour n’ajoute que la réponse, écrite au journal', () => {
    const { store, ecrits, avancer } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.append(id, { role: 'user', content: 'avant' })
    ecrits.length = 0
    const t = avancer()
    store.beginContinuationTurn(id, { turnId: 't2' })
    const [avant, reponse] = store.messagesOf(id)
    expect(reponse).toMatchObject({
      role: 'assistant',
      parentMessageId: avant.messageId,
      turnId: 't2'
    })
    expect(ecrits).toMatchObject([
      { urgency: 'immediate', journal: { op: 'append-messages', messages: [{ turnId: 't2' }] } }
    ])
    expect(store.get(id)?.updatedAt).toBe(t)
  })
  it('le texte d’un tour s’écrit au fil de l’eau, sa fin tout de suite, et devient cherchable', () => {
    const { store, ecrits, avancer } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.beginTurn(id, { content: 'question' }, { turnId: 't1' })
    expect(store.search('okapi')).toEqual([])
    ecrits.length = 0
    const t = avancer()
    store.applyTurnEvent(id, 't1', { kind: 'delta', streamId: 's', text: 'un okapi' })
    avancer()
    store.applyTurnEvent(id, 't1', { kind: 'resumed' })
    store.applyTurnEvent(id, 't1', { kind: 'failed', error: 'coupure', transient: true })
    expect(store.get(id)?.updatedAt).toBe(t)
    const fin = avancer()
    store.applyTurnEvent(id, 't1', { kind: 'done' })
    expect(store.get(id)?.updatedAt).toBe(fin)
    expect(ecrits.map((e) => [e.urgency, e.journal?.op])).toEqual([
      ['checkpoint', 'turn-event'],
      ['checkpoint', 'turn-event'],
      ['immediate', 'turn-event'],
      ['immediate', 'turn-event']
    ])
    expect(ids(store.search('okapi'))).toEqual([id])
    expect(() => store.applyTurnEvent(id, 'autre', { kind: 'done' })).toThrow(
      'Tour assistant inconnu: autre'
    )
  })
  it('une consigne placée au-dessus de la réponse en cours réécrit le fil entier', () => {
    const { store, ecrits } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.beginTurn(id, { content: 'question' }, { turnId: 't1' })
    ecrits.length = 0
    store.append(id, { role: 'user', content: 'plus court', avantLaReponseEnCours: true })
    expect(store.messagesOf(id).map((m) => m.content)).toEqual(['question', 'plus court', ''])
    store.applyTurnEvent(id, 't1', { kind: 'delta', streamId: 's', text: 'voilà' })
    // La réponse a commencé : la consigne suivante se range dessous, au point de coupure.
    store.append(id, {
      role: 'user',
      content: 'dessous',
      orientation: true,
      avantLaReponseEnCours: true
    })
    expect(store.messagesOf(id).at(-1)).toMatchObject({ content: 'dessous', coupeLaReponse: 1 })
    store.append(id, { role: 'user', content: 'dessus', auDessusDeLaReponseDuTour: true })
    expect(store.messagesOf(id).map((m) => m.role + m.content.slice(0, 6))).toEqual([
      'userquesti',
      'userplus c',
      'userdessus',
      'assistantvoilà',
      'userdessou'
    ])
    // Un message inséré ailleurs qu'à la fin ne peut pas se rejouer comme un ajout.
    expect(ecrits.map((e) => e.journal?.op)).toEqual([
      undefined,
      'turn-event',
      'append-messages',
      undefined
    ])
  })
  it('la reprise d’un chantier remplacée est écrite et cherchable', () => {
    const { store, ecrits, avancer } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.noterRepriseDuChantier(id, 'r', () => 'premier')
    expect(store.search('girafe')).toEqual([])
    ecrits.length = 0
    const t = avancer()
    store.noterRepriseDuChantier(id, 'r', () => 'une girafe')
    expect(ecrits).toMatchObject([{ id, urgency: 'immediate' }])
    expect(store.get(id)?.updatedAt).toBe(t)
    expect(ids(store.search('girafe'))).toEqual([id])
  })
  it.each([
    ['aucun message', undefined, undefined],
    [
      'une question',
      msg('user', 'x', { parts: [{ kind: 'text', text: 'a' }] as never }),
      undefined
    ],
    ['réponse finie', msg('assistant', 'x', { status: 'completed' }), undefined],
    ['réponse sans morceaux', msg('assistant', 'x', { status: 'streaming' }), undefined],
    ['réponse encore vide', msg('assistant', 'x', { status: 'streaming', parts: [] }), undefined],
    [
      'réponse commencée',
      msg('assistant', 'x', { status: 'streaming', parts: [{ kind: 'text', text: 'a' }] as never }),
      1
    ]
  ])('le point de coupure : %s', (_nom, message, attendu) => {
    expect(pointDeCoupure(message)).toBe(attendu)
  })
})

describe('les fils archivés', () => {
  /** Des fils rangés sur le disque : la mémoire n'en garde que le résumé, `chargeurDArchive` les relit. */
  function avecArchives(nombre: number): {
    store: ConversationStore
    ecrits: ConversationChange[]
    lus: string[]
  } {
    const { store, ecrits } = magasin()
    const lus: string[] = []
    store.chargeurDArchive = (id) => {
      lus.push(id)
      return fil(id, { messages: [msg('user', `texte ${id}`)] })
    }
    store.integrerArchives(
      Array.from({ length: nombre }, (_, i) =>
        fil(`conv-${i + 1}`, { messages: [msg('user', `texte conv-${i + 1}`)] })
      )
    )
    return { store, ecrits, lus }
  }
  it('en intégrer réserve leurs numéros, sans rien écrire ni doubler un fil connu', () => {
    const { store, ecrits } = magasin()
    expect(store.search('girafe')).toEqual([])
    const lot = [fil('conv-41', { messages: [msg('user', 'une girafe')] }), fil('conv-a')]
    expect(store.integrerArchives(lot)).toBe(2)
    expect(store.integrerArchives(lot)).toBe(0)
    expect(store.idFloor()).toBe(42)
    expect(ecrits).toEqual([])
    expect(ids(store.search('girafe'))).toEqual(['conv-41'])
    expect(store.create({ title: 'T', provider: 'claude' }).id).toBe('conv-42')
  })
  it('le numéro réservé ne redescend jamais et ignore une valeur sans sens', () => {
    const { store } = magasin()
    store.raiseIdFloor(10)
    store.raiseIdFloor(4)
    store.raiseIdFloor(Number.NaN)
    store.raiseIdFloor(1.5e300)
    expect(store.idFloor()).toBe(10)
  })
  it('recharger le disque reprend après le plus grand numéro lu', () => {
    const { store } = magasin()
    store.hydrate([fil('conv-3'), fil('conv-7'), fil('conv-essai'), fil('conv-5')])
    expect(store.idFloor()).toBe(8)
  })
  it('un numéro déjà pris est sauté', () => {
    const { store } = magasin()
    store.reinserer(fil('conv-1'))
    expect(store.create({ title: 'T', provider: 'claude' }).id).toBe('conv-2')
  })
  it('la mémoire garde les derniers fils relus : celui qu’on rouvre ne part pas en premier', () => {
    const { store, lus } = avecArchives(LIMITE_FILS_ARCHIVES_RELUS + 1)
    for (let i = 1; i <= LIMITE_FILS_ARCHIVES_RELUS; i++) store.get(`conv-${i}`)
    store.get('conv-1')
    store.get(`conv-${LIMITE_FILS_ARCHIVES_RELUS + 1}`)
    lus.length = 0
    store.get('conv-1')
    expect(lus).toEqual([])
    store.get('conv-2')
    expect(lus).toEqual(['conv-2'])
    expect(store.listResumes()).toHaveLength(LIMITE_FILS_ARCHIVES_RELUS + 1)
  })
  it('ouvrir un fil jamais archivé ne le rend pas oubliable', () => {
    const { store } = avecArchives(LIMITE_FILS_ARCHIVES_RELUS + 2)
    const { id } = store.create({ title: 'à moi', provider: 'claude' })
    store.get(id)
    for (let i = 1; i <= LIMITE_FILS_ARCHIVES_RELUS + 2; i++) store.get(`conv-${i}`)
    expect(ids(store.listAvecMessages())).toContain(id)
  })
  it('un fil relu puis modifié devient un fil courant, que la relecture d’autres n’oublie pas', () => {
    const { store } = avecArchives(LIMITE_FILS_ARCHIVES_RELUS + 2)
    store.get('conv-1')
    store.surligner('conv-1', true)
    for (let i = 2; i <= LIMITE_FILS_ARCHIVES_RELUS + 2; i++) store.get(`conv-${i}`)
    expect(store.get('conv-1')?.surlignee).toBe(true)
  })
  it('un fil relu puis supprimé et remis n’est plus oubliable', () => {
    const { store } = avecArchives(LIMITE_FILS_ARCHIVES_RELUS + 2)
    const lu = store.get('conv-1') as Conversation
    expect(store.remove('conv-1')).toBe(true)
    store.onChange = undefined
    expect(store.reinserer(lu)).toBe(true)
    for (let i = 2; i <= LIMITE_FILS_ARCHIVES_RELUS + 2; i++) store.get(`conv-${i}`)
    expect(ids(store.listAvecMessages())).toContain('conv-1')
  })
  it('ranger un fil l’ôte de la mémoire, sauf inconnu ou déjà relu de l’archive', () => {
    const { store } = avecArchives(1)
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.get('conv-1')
    expect(store.archiverFils([id, 'conv-1', 'conv-999'])).toBe(1)
    expect(ids(store.listAvecMessages())).toEqual(['conv-1'])
    expect(store.connait(id)).toBe(true)
    expect(ids(store.listResumes()).sort()).toEqual(['conv-1', id])
  })
  it('un fichier d’archive qui porte un autre fil n’est pas rendu à la place', () => {
    const { store } = magasin()
    expect(store.get('conv-1')).toBeUndefined()
    store.chargeurDArchive = () => fil('conv-7')
    expect(store.get('conv-1')).toBeUndefined()
    store.chargeurDArchive = (id) => fil(id)
    expect(store.get('conv-1')?.id).toBe('conv-1')
    expect(store.connait('conv-1')).toBe(true)
  })
  it('recharger le disque repart de zéro : ni fil, ni archive, ni texte d’avant', () => {
    const { store } = avecArchives(LIMITE_FILS_ARCHIVES_RELUS)
    store.create({ title: 'T', provider: 'claude' })
    for (let i = 1; i <= LIMITE_FILS_ARCHIVES_RELUS; i++) store.get(`conv-${i}`)
    expect(store.search('texte').length).toBeGreaterThan(0)
    store.hydrate([fil('conv-1', { messages: [msg('user', 'girafe')] })])
    expect(ids(store.listResumes())).toEqual(['conv-1'])
    expect(store.search('texte')).toEqual([])
    expect(ids(store.search('girafe'))).toEqual(['conv-1'])
    // conv-1 est un fil courant maintenant : relire des archives ne le fait plus sortir.
    for (let i = 2; i <= LIMITE_FILS_ARCHIVES_RELUS + 2; i++) store.get(`conv-${i}`)
    expect(ids(store.listAvecMessages())).toContain('conv-1')
  })
})

describe('supprimer et remettre un fil', () => {
  it('le fil part de la liste, de la recherche et du disque ; un inconnu ne s’écrit pas', () => {
    const { store, ecrits } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.append(id, { role: 'user', content: 'une girafe' })
    const garde = store.get(id) as Conversation
    expect(ids(store.search('girafe'))).toEqual([id])
    ecrits.length = 0
    expect(store.remove(id)).toBe(true)
    expect(ecrits).toEqual([{ id, conversation: undefined, urgency: 'immediate' }])
    // L'index est à refaire : garder l'ancien ferait compter un fil supprimé.
    expect(store.indexPret()).toBe(false)
    expect(store.search('girafe')).toEqual([])
    expect(store.remove(id)).toBe(false)
    expect(ecrits).toHaveLength(1)

    expect(store.reinserer(garde)).toBe(true)
    expect(store.get(id)).toBe(garde)
    expect(ids(store.search('girafe'))).toEqual([id])
    expect(ecrits).toHaveLength(2)
    expect(store.reinserer(garde)).toBe(false)
    expect(ecrits).toHaveLength(2)
  })
})

describe('bifurquer', () => {
  it('la branche reprend les messages jusqu’au point choisi, sous des identifiants neufs', () => {
    const { store, ecrits, avancer } = magasin()
    const source = store.create({ title: 'T', provider: 'claude', projectPath: DEPOT })
    store.beginTurn(source.id, { content: 'un' }, { turnId: 't1' })
    store.append(source.id, { role: 'user', content: 'deux' })
    const [un, reponse] = store.messagesOf(source.id)
    ecrits.length = 0
    const t = avancer()
    const branche = store.fork(source.id, reponse.messageId as string)
    expect(branche.title).toBe(`${source.title} (fork)`)
    expect(branche.projectPath).toBe(DEPOT)
    expect(branche.updatedAt).toBe(t)
    expect(branche.messages.map((m) => m.content)).toEqual(['un', ''])
    const [a, b] = branche.messages
    expect(new Set([un, reponse, a, b].map((m) => m.messageId)).size).toBe(4)
    expect(a.parentMessageId).toBeUndefined()
    expect(a).not.toHaveProperty('turnConversationId')
    expect(b).toMatchObject({ parentMessageId: a.messageId, turnConversationId: source.id })
    expect(branche.forkedFrom).toEqual({
      conversationId: source.id,
      messageId: reponse.messageId
    })
    // Le fil naît vide, puis s'écrit avec ses messages : sans la seconde écriture il renaît vide.
    expect(ecrits.map((e) => [e.id, e.conversation?.messages.length])).toEqual([
      [branche.id, 2],
      [branche.id, 2]
    ])
    // Une branche de branche garde le fil où le tour a vraiment eu lieu.
    const petite = store.fork(branche.id, b.messageId as string)
    expect(petite.messages[1].turnConversationId).toBe(source.id)
    expect(petite.title).toBe(`${source.title} (fork)`)
    expect(ids(branchesARattacher(store))).toEqual(expect.arrayContaining([branche.id, petite.id]))
    expect(ids(branchesARattacher(store, source.id))).toEqual([branche.id])
  })
  it('refuse un message absent, un message sans nom, un dossier relatif', () => {
    const { store } = magasin()
    const { id } = store.create({ title: 'T', provider: 'claude' })
    store.append(id, { role: 'user', content: 'x' })
    const dernier = store.messagesOf(id)[0].messageId as string
    expect(() => store.fork(id, '')).toThrow('fromMessageId requis')
    expect(() => store.fork(id, 'm-9')).toThrow('Message inconnu: m-9')
    expect(() => store.fork(id, dernier, { dossier: 'relatif' })).toThrow('chemin absolu attendu')
    expect(store.fork(id, dernier, { dossier: COPIE }).projectPath).toBe(COPIE)
  })
  it.each([
    ['Titre', 'Titre (fork)'],
    ['Titre (fork 3)', 'Titre (fork)'],
    [' (fork)', 'Conversation (fork)']
  ])('le titre « %s » devient « %s »', (avant, apres) => {
    expect(forkTitle(avant)).toBe(apres)
  })
})

describe('importer', () => {
  it('une discussion importée est rangée, datée, écrite et cherchable', () => {
    const { store, ecrits, avancer } = magasin()
    expect(store.search('girafe')).toEqual([])
    const t = avancer()
    const importee = store.importerTranscript({
      title: 'Reprise',
      provider: 'claude',
      projectPath: DEPOT,
      messages: [
        { role: 'user', content: 'une girafe', ts: 1 },
        { role: 'assistant', content: 'oui', ts: 2 }
      ]
    })
    expect(importee).toMatchObject({ projectPath: DEPOT, updatedAt: t })
    expect(new Set(importee.messages.map((m) => m.messageId)).size).toBe(2)
    expect(ecrits.at(-1)).toMatchObject({ id: importee.id, urgency: 'checkpoint' })
    expect(ids(store.search('girafe'))).toEqual([importee.id])
  })
  const SOURCES = [
    { id: 'conv-70', title: 'A', provider: 'claude' },
    { id: 'conv-71', title: 'B', provider: 'claude' }
  ]
  it('un paquet de fils arrive sous des numéros neufs, dossiers propres, tout écrit', () => {
    const { store, ecrits } = magasin()
    expect(store.search('girafe')).toEqual([])
    const importes = store.importerFils(
      SOURCES,
      (neufs) => [
        fil(neufs.get('conv-70') as string, {
          messages: [msg('user', 'une girafe')],
          projectPath: DEPOT
        }),
        fil(neufs.get('conv-71') as string, { projectPath: 'pas-un-dossier' })
      ],
      () => true
    )
    expect(ids(importes)).toEqual(['conv-1', 'conv-2'])
    expect(importes[0].projectPath).toBe(DEPOT)
    expect(importes[1]).not.toHaveProperty('projectPath')
    expect(store.get('conv-1')).toBe(importes[0])
    expect(ecrits.filter((e) => e.urgency === 'checkpoint').map((e) => e.id)).toEqual([
      'conv-1',
      'conv-2'
    ])
    expect(ids(store.search('girafe'))).toEqual(['conv-1'])
  })
  it.each<[string, RegExp, Parameters<ConversationStore['importerFils']>[1], boolean]>([
    ['un fil non réservé', /fil conv-9 non réservé/, () => [fil('conv-9')], true],
    ['un fil illisible', /serait illisible sur le disque/, () => [fil('conv-1')], false],
    [
      'une préparation qui échoue',
      /paquet abîmé/,
      () => {
        throw new Error('paquet abîmé')
      },
      true
    ]
  ])('%s : la cause remonte et aucun fil vide ne reste', (_nom, cause, preparer, lisible) => {
    const { store } = magasin()
    expect(() => store.importerFils(SOURCES, preparer, () => lisible)).toThrow(cause)
    expect(store.listResumes()).toEqual([])
  })
  it('un fil supprimé pendant l’import annule l’import', () => {
    const { store } = magasin()
    expect(() =>
      store.importerFils(
        SOURCES,
        (neufs) => {
          store.remove(neufs.get('conv-70') as string)
          return [fil(neufs.get('conv-70') as string)]
        },
        () => true
      )
    ).toThrow("fil conv-1 disparu pendant l'import")
    expect(store.listResumes()).toEqual([])
  })
})

describe('le résumé d’un fil dans la liste', () => {
  it('compte, dernier rôle hors consigne, dernière heure de l’utilisateur', () => {
    const resume = resumeDuFil(
      fil('conv-1', {
        messages: [
          msg('user', 'a', { ts: 10 }),
          msg('assistant', 'b', { ts: 20, turnId: 't', status: 'failed', error: 'panne' }),
          msg('user', 'c', { ts: 30, orientation: true }),
          msg('assistant', 'avis', { ts: 40 })
        ]
      })
    )
    expect(resume).toMatchObject({
      messageCount: 4,
      lastMessageRole: 'assistant',
      lastAssistantStatus: 'failed',
      lastAssistantError: 'panne',
      lastUserMessageAt: 30
    })
    expect(resume).not.toHaveProperty('messages')
    expect(resume).not.toHaveProperty('hasStreamingTurn')
  })
  it('un fil vide n’invente rien, un tour en cours se voit', () => {
    expect(lastUserMessageAt([])).toBeUndefined()
    expect(resumeDuFil(fil('conv-1'))).not.toHaveProperty('lastUserMessageAt')
    const enCours = [msg('assistant', '', { turnId: 't', status: 'streaming' })]
    expect(resumeDuFil(fil('conv-1', { messages: enCours })).hasStreamingTurn).toBe(true)
  })
  it('les fils de coulisses restent hors de la liste, les plus récents d’abord', () => {
    const { store, avancer } = magasin()
    const ancien = store.create({ title: 'ancien', provider: 'claude' })
    avancer()
    const recent = store.create({ title: 'récent', provider: 'claude' })
    const cache = store.create({ title: 'caché', provider: 'claude', enCoulisses: true })
    expect(cache.prive).toBe(true)
    expect(ids(store.listSummaries())).toEqual([recent.id, ancien.id])
    expect(ids(store.listAvecTexte())).toHaveLength(3)
  })
})

describe('l’ordre des fils trouvés', () => {
  /** Chaque fil : son identifiant, le texte de son message, son score, les demandes qu'il repose. */
  type Trouve = [id: string, texte: string, score: number, masques?: number[]]
  const ranger = (
    trouves: Trouve[],
    { mots = ['robot'], demandes = [] as string[], arret = false } = {}
  ): { ordre: string[]; pauses: number } => {
    const fils = trouves.map(([id, texte]) => fil(id, { messages: [msg('user', texte)] }))
    const candidats: Candidat[] = trouves.map(([id, , score, masques = []]) => ({
      resultat: { ...fil(id), messageCount: 1, extraits: [], score },
      masques
    }))
    const index = { voisins: () => [], rarete: () => 1, ajouter: () => {} }
    const tri = classer(candidats, mots, demandes, index, fils, { arret: () => arret }, 10)
    let pauses = 0
    let etape = tri.next()
    for (; !etape.done; etape = tri.next()) pauses += 1
    return { ordre: ids(etape.value), pauses }
  }
  it('répéter le mot plus de trois fois n’apporte plus rien : le score départage', () => {
    const trois: Trouve = ['trois', 'robot robot robot', 2]
    const cinq: Trouve = ['cinq', 'robot robot robot robot robot', 1]
    const deux: Trouve = ['deux', 'robot robot', 3]
    expect(ranger([cinq, deux, trois]).ordre).toEqual(['trois', 'cinq', 'deux'])
  })
  it('le mot entier passe devant un mot qui le contient', () => {
    const { ordre } = ranger([
      ['contenu', 'robotique', 9],
      ['entier', 'robot', 1],
      ['absent', 'rien', 10]
    ])
    expect(ordre).toEqual(['entier', 'contenu', 'absent'])
  })
  it('une demande d’au moins quatre mots déjà posée passe devant, par score', () => {
    const trouves: Trouve[] = [
      ['bavard', 'robot robot robot', 9],
      ['posee', 'x', 1, [0b1111]],
      ['mieux-posee', 'x', 2, [0b1111]],
      ['sans-le-mot', 'x', 3, [0b1110]]
    ]
    const demandes = ['robot', 'vert', 'bleu', 'gris']
    expect(ranger(trouves, { demandes }).ordre).toEqual([
      'mieux-posee',
      'posee',
      'bavard',
      'sans-le-mot'
    ])
    expect(ranger(trouves, { demandes: demandes.slice(0, 3) }).ordre[0]).toBe('bavard')
    expect(ranger(trouves, { demandes: ['un', 'deux', 'trois', 'cinq'] }).ordre[0]).toBe('bavard')
  })
  it('la main n’est rendue que quand la cadence le demande', () => {
    const trouves: Trouve[] = [
      ['a', 'robot', 1],
      ['b', 'robot', 2]
    ]
    expect(ranger(trouves).pauses).toBe(0)
    expect(ranger(trouves, { arret: true })).toEqual({ ordre: ['b', 'a'], pauses: 2 })
  })
})
