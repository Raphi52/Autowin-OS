/**
 * Canal de la vue « UI générative », Electron simulé.
 *
 * Ce qui est prouvé : le canal branché est EXACTEMENT celui du contrat, derrière le contrôle
 * d'expéditeur, et ce contrôle passe AVANT le modèle ; une demande vide ou mal formée est refusée
 * avant le moteur ; le chemin et la page précédente sont bornés.
 *
 * ENTRÉE QUI DOIT FAIRE ÉCHOUER CE TEST : appeler le moteur avant `assertTrustedRendererSender`, ou
 * renommer le canal d'un seul côté (IPC ou contrat).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CANAUX_UI_GENERATIVE,
  CHEMIN_UI_MAX,
  PAGE_PRECEDENTE_MAX
} from '../../shared/ui-generative'

const simule = vi.hoisted(() => ({
  handlers: new Map<string, (...args: unknown[]) => unknown>(),
  ordre: [] as string[],
  refuser: false,
  demandes: [] as unknown[],
  /** Posé : le moteur rend cette promesse au lieu d'une page immédiate (génération en cours). */
  enCours: null as Promise<unknown> | null
}))

vi.mock('electron', () => ({
  ipcMain: {
    handle: (canal: string, fn: (...args: unknown[]) => unknown) => simule.handlers.set(canal, fn)
  }
}))

vi.mock('./ipc-senders', () => ({
  assertTrustedRendererSender: () => {
    simule.ordre.push('garde')
    if (simule.refuser) throw new Error('expéditeur refusé')
  }
}))

vi.mock('../ui-generative/ui-generative', () => ({
  genererPageUi: (_deps: unknown, demande: unknown) => {
    simule.ordre.push('moteur')
    simule.demandes.push(demande)
    return simule.enCours ?? Promise.resolve({ ok: true, html: '<p>ok</p>', modele: 'm' })
  }
}))

const { registerUiGenerativeIpc, lireDemandeUiGenerative, generationsUiEnCours } =
  await import('./ui-generative')

describe('canal ui-generative', () => {
  beforeEach(() => {
    simule.handlers.clear()
    simule.ordre.length = 0
    simule.demandes.length = 0
    simule.refuser = false
    simule.enCours = null
    registerUiGenerativeIpc({} as never)
  })

  it('branche exactement le canal du contrat', () => {
    expect([...simule.handlers.keys()]).toEqual([CANAUX_UI_GENERATIVE.generer])
  })

  it('contrôle l’expéditeur avant le modèle', async () => {
    const handler = simule.handlers.get(CANAUX_UI_GENERATIVE.generer)!
    await expect(handler({}, { demande: 'les ventes' })).resolves.toMatchObject({ ok: true })
    expect(simule.ordre).toEqual(['garde', 'moteur'])

    simule.ordre.length = 0
    simule.refuser = true
    expect(() => handler({}, { demande: 'les ventes' })).toThrow('expéditeur refusé')
    expect(simule.ordre).toEqual(['garde'])
  })

  it('refuse une demande vide ou mal formée avant le moteur', () => {
    const handler = simule.handlers.get(CANAUX_UI_GENERATIVE.generer)!
    expect(() => handler({}, { demande: '   ' })).toThrow('demande vide')
    expect(() => handler({}, 'texte nu')).toThrow('demande invalide')
    expect(() => handler({}, { demande: 'x', chemin: [1] })).toThrow('chemin invalide')
    expect(simule.demandes).toEqual([])
  })

  it('compte la génération en cours, réussie ou en panne, pour que l’app ne relance pas dessus', async () => {
    const handler = simule.handlers.get(CANAUX_UI_GENERATIVE.generer)!
    let finir: (v: unknown) => void = () => {}
    let casser: (e: Error) => void = () => {}
    simule.enCours = new Promise((r) => (finir = r))
    const premiere = handler({}, { demande: 'les ventes' }) as Promise<unknown>
    simule.enCours = new Promise((_r, e) => (casser = e))
    const seconde = handler({}, { demande: 'le détail' }) as Promise<unknown>
    expect(generationsUiEnCours()).toBe(2)

    finir({ ok: true, html: '<p>ok</p>', modele: 'm' })
    await premiere
    expect(generationsUiEnCours()).toBe(1)
    casser(new Error('panne'))
    await expect(seconde).rejects.toThrow('panne')
    expect(generationsUiEnCours()).toBe(0)

    simule.refuser = true
    expect(() => handler({}, { demande: 'refusée' })).toThrow('expéditeur refusé')
    expect(generationsUiEnCours()).toBe(0)
  })
})

describe('lireDemandeUiGenerative', () => {
  it('borne le chemin aux dernières demandes et la page précédente', () => {
    const chemin = Array.from({ length: CHEMIN_UI_MAX + 3 }, (_, i) => `page ${i}`)
    const lue = lireDemandeUiGenerative({
      demande: ' détail ',
      chemin,
      pagePrecedente: 'x'.repeat(PAGE_PRECEDENTE_MAX + 10)
    })
    expect(lue.demande).toBe('détail')
    expect(lue.chemin).toHaveLength(CHEMIN_UI_MAX)
    expect(lue.chemin?.at(-1)).toBe(`page ${CHEMIN_UI_MAX + 2}`)
    expect(lue.pagePrecedente).toHaveLength(PAGE_PRECEDENTE_MAX)
  })
})
