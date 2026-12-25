import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { appendConvActivity } from '../activity/conv-activity'
import { configureAutowinAppDataBase } from '../app/app-data'
import { amenerSessionClaude } from '../providers/claude'
import {
  configureClaudeActiveAccountId,
  configureClaudeCompteDuFil,
  configureClaudeComptes
} from '../providers/claude-accounts'
import { encoderCheminCli } from '../store/historique-cli-copie'
import { configureCopieDuFilDuChat, sessionDuTour, type SessionDuTour } from './session-du-tour'

/**
 * LE TOUR RELAYÉ SUR UN AUTRE COMPTE NE SE PERD PAS QUAND LE FIL CHANGE DE DOSSIER.
 *
 * Après un relais, la version à jour de la session est chez le compte qui a servi, pas chez celui du fil.
 * Au passage du fil dans sa copie (et à son retour), partir du compte choisi reprenait la version d'avant
 * le relais : l'agent oubliait le tour que l'utilisateur venait de lire.
 */
describe('sessionDuTour — passage dossier ↔ copie après un relais', () => {
  let racine = ''
  let depot = ''
  let copie = ''
  const chatSessions = new Map<string, { key: string; sessionId: string }>()
  const oublierSession = vi.fn()

  const compteClaude = (id: string): { id: string; nom: string; env: Record<string, string> } => ({
    id,
    nom: id,
    env: { CLAUDE_CONFIG_DIR: join(racine, id) }
  })
  const fichier = (compte: string, dossier: string): string =>
    join(racine, compte, 'projects', encoderCheminCli(dossier), 's-1.jsonl')
  const ecrire = (compte: string, dossier: string, texte: string, minute: number): void => {
    mkdirSync(join(fichier(compte, dossier), '..'), { recursive: true })
    writeFileSync(fichier(compte, dossier), texte)
    const date = new Date(Date.UTC(2026, 11, 16, 10, minute))
    utimesSync(fichier(compte, dossier), date, date)
  }
  const tourDans = (workspaceDuTour: string): SessionDuTour =>
    sessionDuTour({
      provider: 'claude',
      binding: { provider: 'claude', model: 'opus-5' },
      workspaceDuTour,
      history: [],
      conversationId: 'conv-R',
      chatSessions,
      hydraterSessions: () => undefined,
      oublierSession,
      registry: { honoursSessionResume: () => true }
    })
  /** Le fil a fini son dernier tour dans `dossier`, sous la clé de son compte choisi. */
  const dernierTourDans = (dossier: string): void => {
    const { cleDeSession, compteAuDepart } = tourDans(dossier)
    chatSessions.set('conv-R', { key: cleDeSession(compteAuDepart), sessionId: 's-1' })
  }

  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'aos-session-relais-'))
    depot = join(racine, 'depot')
    copie = join(racine, 'copie')
    for (const dossier of [depot, copie]) mkdirSync(dossier)
    configureAutowinAppDataBase(racine)
    configureClaudeActiveAccountId(() => 'actif')
    configureClaudeCompteDuFil(() => compteClaude('choisi'))
    configureClaudeComptes(() => ['actif', 'choisi', 'relais'].map(compteClaude))
    configureCopieDuFilDuChat(() => ({ chemin: copie, depot }))
  })
  afterEach(() => {
    chatSessions.clear()
    oublierSession.mockClear()
    configureCopieDuFilDuChat(() => null)
    configureClaudeComptes(() => [])
    configureClaudeCompteDuFil(() => undefined)
    configureClaudeActiveAccountId(() => undefined)
    configureAutowinAppDataBase(undefined)
  })

  /** Ce que le registre fait juste avant la reprise : il pose la plus récente chez le compte appelé. */
  const luAuTourSuivant = async (dossier: string): Promise<string> => {
    const { resumeSessionId } = tourDans(dossier)
    expect(resumeSessionId).toBe('s-1')
    await amenerSessionClaude('choisi', { workspaceCwd: dossier, resumeSessionId })
    return readFileSync(fichier('choisi', dossier), 'utf8')
  }

  it.each([
    ['dans sa copie', () => [depot, copie]],
    ['de retour dans son dossier', () => [copie, depot]]
  ])('le fil passe %s : le compte choisi reprend aussi le tour fait ailleurs', async (_, sens) => {
    const [avant, apres] = sens()
    dernierTourDans(avant)
    ecrire('choisi', avant, 'tour 1', 1)
    ecrire('relais', avant, 'tour 1, tour relayé', 2)
    expect(await luAuTourSuivant(apres)).toBe('tour 1, tour relayé')
    expect(oublierSession).not.toHaveBeenCalled()
  })

  it('jumeau : sans relais depuis, la version du compte choisi fait foi', async () => {
    dernierTourDans(depot)
    ecrire('relais', depot, 'tour 1', 1)
    ecrire('choisi', depot, 'tour 1, tour 2', 2)
    expect(await luAuTourSuivant(copie)).toBe('tour 1, tour 2')
  })

  it('un fil resté lourd est coupé à chaque tour lourd, et gardé après un tour léger', () => {
    const finirUnTour = (turnId: string, derniereEntree: number): void => {
      dernierTourDans(depot)
      appendConvActivity('conv-R', { kind: 'chat-usage', label: turnId, turnId, derniereEntree })
    }
    finirUnTour('t1', 300_000)
    expect(tourDans(depot).resumeSessionId).toBeUndefined()
    finirUnTour('t2', 400_000)
    expect(tourDans(depot).resumeSessionId).toBeUndefined()
    finirUnTour('t3', 50_000)
    expect(tourDans(depot).resumeSessionId).toBe('s-1')
  })

  it('aucun compte n’a la session : elle est oubliée, le fil entier repart', () => {
    dernierTourDans(depot)
    expect(tourDans(copie).resumeSessionId).toBeUndefined()
    expect(oublierSession).toHaveBeenCalledWith('conv-R')
    expect(existsSync(fichier('choisi', copie))).toBe(false)
  })
})
