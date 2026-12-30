import { describe, expect, it } from 'vitest'
import { isConversation } from './conversations-disk'
import { ConversationStore } from './conversations'

/**
 * Ce que la relecture du disque accepte et refuse, champ par champ. Un refus de trop met tout l'historique de
 * côté au démarrage ; une valeur fausse acceptée casse l'app plus tard. Chaque refus a donc son jumeau accepté.
 */
type Objet = Record<string, unknown>
const artefact = (champs: Objet = {}): Objet => ({
  id: 'a1',
  name: 'plan.png',
  mimeType: 'image/png',
  kind: 'image',
  size: 0,
  createdAt: 0,
  source: { provider: 'claude' },
  ...champs
})
const message = (champs: Objet = {}): Objet => ({
  role: 'user',
  content: '',
  ts: 0,
  ...champs
})
const conversation = (champs: Objet = {}): Objet => ({
  id: 'c',
  title: '',
  provider: 'claude',
  createdAt: 0,
  updatedAt: 0,
  messages: [],
  ...champs
})
const lien = (champs: Objet = {}): Objet => ({
  incidentId: 'i',
  sourceConversationId: 's',
  role: 'analysis',
  rootIncidentId: 'r',
  depth: 0,
  ...champs
})
const deMessage = (champs: Objet): Objet => conversation({ messages: [message(champs)] })
const dArtefact = (champs: Objet): Objet =>
  deMessage({ parts: [{ kind: 'artifact', artifact: artefact(champs) }] })
const piece = (champs: Objet = {}): Objet =>
  deMessage({ attachments: [{ name: 'n', mimeType: 't', size: 0, ...champs }] })
const remplacee = (champs: Objet = {}): Objet =>
  deMessage({ reponsesRemplacees: [{ rang: 0, parts: [], ...champs }] })

const relue = (valeur: unknown): boolean => isConversation(valeur)

describe('une conversation relue du disque', () => {
  it.each<[string, Objet]>([
    ['la plus petite', conversation()],
    ['formats 2 et 3', conversation({ schemaVersion: 2 })],
    ['format 3', conversation({ schemaVersion: 3 })],
    ['classée et rangée', conversation({ projectPath: 'D:/p', categorie: 'Menu' })],
    ['ses runs', conversation({ runPaths: ['D:/r'] })],
    ['l’ancien mode plan', conversation({ authorityMode: 'plan' })],
    ['l’ancien mode ask', conversation({ authorityMode: 'ask' })],
    ['l’ancien mode auto', conversation({ authorityMode: 'auto' })],
    ['née d’un message', conversation({ forkedFrom: { conversationId: 'c', messageId: 'm' } })],
    ['analyse d’un incident', conversation({ autoKaizen: lien() })],
    [
      'correction d’un incident',
      conversation({ autoKaizen: lien({ role: 'fix', parentIncidentId: 'p', depth: 3 }) })
    ]
  ])('acceptée : %s', (_cas, valeur) => {
    expect(relue(valeur)).toBe(true)
  })

  it.each<[string, unknown]>([
    ['pas un objet', 'texte'],
    ['identifiant vide', conversation({ id: '' })],
    ['identifiant absent', conversation({ id: undefined })],
    ['titre absent', conversation({ title: undefined })],
    ['fournisseur absent', conversation({ provider: undefined })],
    ['messages absents', conversation({ messages: undefined })],
    ['date de création illisible', conversation({ createdAt: null })],
    ['date de mise à jour illisible', conversation({ updatedAt: null })],
    ['format inconnu', conversation({ schemaVersion: 4 })],
    ['dossier illisible', conversation({ projectPath: 1 })],
    ['classement illisible', conversation({ categorie: 1 })],
    ['runs hors liste', conversation({ runPaths: 'D:/r' })],
    ['un run illisible', conversation({ runPaths: ['D:/r', 1] })],
    ['mode inconnu', conversation({ authorityMode: 'root' })],
    ['origine sans fil', conversation({ forkedFrom: { conversationId: '', messageId: 'm' } })],
    ['origine sans message', conversation({ forkedFrom: { conversationId: 'c', messageId: '' } })],
    ['origine illisible', conversation({ forkedFrom: 'c' })],
    ['incident vide', conversation({ autoKaizen: lien({ incidentId: '' }) })],
    ['fil source vide', conversation({ autoKaizen: lien({ sourceConversationId: '' }) })],
    ['incident racine vide', conversation({ autoKaizen: lien({ rootIncidentId: '' }) })],
    ['rôle inconnu', conversation({ autoKaizen: lien({ role: 'autre' }) })],
    ['parent illisible', conversation({ autoKaizen: lien({ parentIncidentId: 1 }) })],
    ['profondeur négative', conversation({ autoKaizen: lien({ depth: -1 }) })],
    ['profondeur non entière', conversation({ autoKaizen: lien({ depth: 0.5 }) })]
  ])('refusée : %s', (_cas, valeur) => {
    expect(relue(valeur)).toBe(false)
  })

  it('deux messages du même identifiant la font refuser, posé ou déduit du rang', () => {
    const avec = (...ids: Array<string | undefined>): boolean =>
      relue(conversation({ messages: ids.map((messageId) => message({ messageId })) }))
    expect(avec('m1', 'm2')).toBe(true)
    expect(avec('m1', 'm1')).toBe(false)
    expect(avec('')).toBe(false)
    expect(avec(undefined, undefined)).toBe(true)
  })
})

describe('un message relu du disque', () => {
  it.each<[string, Objet]>([
    ['de l’agent', deMessage({ role: 'assistant', turnId: 't', turnConversationId: 'c' })],
    ...['streaming', 'completed', 'failed', 'cancelled', 'interrupted'].map(
      (status): [string, Objet] => [`état ${status}`, deMessage({ status })]
    ),
    ['réflexion de 0 ms', deMessage({ reasoning: '', reasoningMs: 0 })],
    ['journal d’actions', deMessage({ actionsLog: ['lu'] })],
    ['modèle du tour', deMessage({ runtime: { provider: 'claude', model: 'm' } })],
    ['un texte', deMessage({ parts: [{ kind: 'text', text: '', streamId: 'f' }] })],
    ['une action', deMessage({ parts: [{ kind: 'action', name: 'n', ok: false }] })],
    ['un artefact daté de 0, vide', dArtefact({})],
    ['un artefact complet', dArtefact({ encoding: 'base64', content: '', path: 'p', url: 'u' })],
    ['un artefact en utf8', dArtefact({ encoding: 'utf8' })],
    ['une pièce', piece({ thumbnail: 'v', originalUnavailable: true, artifact: artefact() })],
    ['une réponse remplacée', remplacee({ parts: [{ kind: 'text', text: '' }] })]
  ])('accepté : %s', (_cas, valeur) => {
    expect(relue(valeur)).toBe(true)
  })

  it.each<[string, Objet]>([
    ['pas un objet', conversation({ messages: ['texte'] })],
    ['rôle inconnu', deMessage({ role: 'system' })],
    ['contenu absent', deMessage({ content: undefined })],
    ['date illisible', deMessage({ ts: null })],
    ['identifiant illisible', deMessage({ messageId: 1 })],
    ['parent illisible', deMessage({ parentMessageId: 1 })],
    ['tour illisible', deMessage({ turnId: 1 })],
    ['fil du tour illisible', deMessage({ turnConversationId: 1 })],
    ['état inconnu', deMessage({ status: 'perdu' })],
    ['erreur illisible', deMessage({ error: 1 })],
    ['réflexion illisible', deMessage({ reasoning: 1 })],
    ['regard illisible', deMessage({ lookDecode: 1 })],
    ['réflexion négative', deMessage({ reasoningMs: -1 })],
    ['réflexion sans durée', deMessage({ reasoningMs: null })],
    ['journal hors liste', deMessage({ actionsLog: 'lu' })],
    ['ligne de journal illisible', deMessage({ actionsLog: [1] })],
    ['tests illisibles', deMessage({ testsDuTerminal: 'x' })],
    ['fichiers illisibles', deMessage({ fichiersEcrits: 'x' })],
    ['preuves illisibles', deMessage({ autresPreuves: 'x' })],
    ['modèle sans fournisseur', deMessage({ runtime: { model: 'm' } })],
    ['effort illisible', deMessage({ runtime: { provider: 'c', reasoningEffort: 1 } })],
    ['session illisible', deMessage({ runtime: { provider: 'c', sessionId: 1 } })],
    ['parts hors liste', deMessage({ parts: 'x' })],
    ['part inconnue', deMessage({ parts: [{ kind: 'autre' }] })],
    ['part illisible', deMessage({ parts: ['x'] })],
    ['texte sans texte', deMessage({ parts: [{ kind: 'text' }] })],
    ['action sans nom', deMessage({ parts: [{ kind: 'action' }] })],
    ['issue illisible', deMessage({ parts: [{ kind: 'action', name: 'n', ok: 'oui' }] })],
    ['pièces hors liste', deMessage({ attachments: 'x' })],
    ['pièce illisible', deMessage({ attachments: ['x'] })],
    ['pièce sans nom', piece({ name: undefined })],
    ['pièce sans taille', piece({ size: null })],
    ['pièce au mauvais artefact', piece({ artifact: {} })],
    ['remplacées hors liste', deMessage({ reponsesRemplacees: 'x' })],
    ['rang négatif', remplacee({ rang: -1 })],
    ['rang non entier', remplacee({ rang: 0.5 })],
    ['remplacée sans parts', remplacee({ parts: undefined })],
    ['remplacée par une action', remplacee({ parts: [{ kind: 'action', name: 'n' }] })]
  ])('refusé : %s', (_cas, valeur) => {
    expect(relue(valeur)).toBe(false)
  })

  it.each<[string, Objet]>([
    ['sans identifiant', { id: undefined }],
    ['d’un genre inconnu', { kind: 'autre' }],
    ['sans taille', { size: null }],
    ['sans date', { createdAt: null }],
    ['sans origine', { source: undefined }],
    ['d’origine sans fournisseur', { source: {} }],
    ['d’un codage inconnu', { encoding: 'latin1' }],
    ['au contenu illisible', { content: 1 }],
    ['au chemin illisible', { path: 1 }],
    ['à l’adresse illisible', { url: 1 }],
    ['au modèle illisible', { source: { provider: 'c', model: 1 } }],
    ['à l’outil illisible', { source: { provider: 'c', tool: 1 } }]
  ])('refusé : un artefact %s', (_cas, champs) => {
    expect(relue(dArtefact(champs))).toBe(false)
  })
})

describe('un évènement de tour pour un fil ou un tour inconnu', () => {
  it('se refuse en nommant ce qui manque, et n’écrit rien', () => {
    const store = new ConversationStore(() => 1000)
    const ecrits: string[] = []
    const { id } = store.create({ title: 'essai', provider: 'claude' })
    store.onChange = (change) => void ecrits.push(change.id)
    const evenement = { kind: 'delta', text: 'x' } as never
    expect(() => store.applyTurnEvent('conv-404', 't1', evenement)).toThrow(
      'Conversation inconnue: conv-404'
    )
    expect(() => store.applyTurnEvent(id, 't-404', evenement)).toThrow(
      'Tour assistant inconnu: t-404'
    )
    expect(ecrits).toEqual([])
  })
})
