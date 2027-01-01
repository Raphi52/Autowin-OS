import { existsSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { createShadowRoutingRuntime, resolveShadowRoutingEnabled } from './model-routing-shadow'
import {
  DEFAULT_SHADOW_ROUTING_PILOT,
  loadShadowRoutingPilotSetting,
  saveShadowRoutingPilotSetting
} from './model-routing-shadow-setting'
import { accepteTout } from '../app/fausse-fenetre.test-helpers'
import {
  appels,
  appelUnique,
  evaluer,
  lireLeCode,
  nomDonneA
} from '../app/structure-du-code.test-helpers'
import { chargerLePont } from '../../preload/pont.test-helpers'

const canauxPoses = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({
  app: { getPath: () => '', on: vi.fn() },
  ipcMain: { handle: (nom: string, f: (...args: unknown[]) => unknown) => canauxPoses.set(nom, f) },
  BrowserWindow: { getAllWindows: () => [] }
}))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { registerModelesEtTopologieIpc } from '../ipc/chat-modeles-et-topologie'

function observationsPath(label: string): string {
  return join(
    mkdtempSync(join(tmpdir(), `autowin-shadow-optin-${label}-`)),
    'observations-v1.jsonl'
  )
}

const ENV = 'AUTOWIN_MODEL_ROUTING_SHADOW_ENABLED'

describe('opt-in du pilote de routage shadow — table de precedence', () => {
  it('env ON force le pilote meme si le reglage persistant est OFF', () => {
    for (const flag of ['1', 'true', 'TRUE', ' true ']) {
      expect(resolveShadowRoutingEnabled({ [ENV]: flag }, false)).toBe(true)
    }
    const path = observationsPath('env-on')

    const runtime = createShadowRoutingRuntime(path, { [ENV]: '1' }, false)

    expect(runtime.enabled).toBe(true)
  })

  it('env OFF force l arret meme si le reglage persistant est ON, sans materialiser de fichier', () => {
    for (const flag of ['0', 'false', 'FALSE', ' 0 ']) {
      expect(resolveShadowRoutingEnabled({ [ENV]: flag }, true)).toBe(false)
    }
    const path = observationsPath('env-off')

    const runtime = createShadowRoutingRuntime(path, { [ENV]: '0' }, true)

    expect(runtime).toEqual({ enabled: false })
    expect(existsSync(path)).toBe(false)
  })

  it('sans env, le reglage persistant ON active le pilote', () => {
    expect(resolveShadowRoutingEnabled({}, true)).toBe(true)
    const path = observationsPath('reglage-on')

    const runtime = createShadowRoutingRuntime(path, {}, true)

    expect(runtime.enabled).toBe(true)
    if (!runtime.enabled) throw new Error('runtime shadow attendu actif')
    expect(runtime.observer).toBeDefined()
    // Le store existe mais n'ecrit rien avant la premiere observation.
    expect(existsSync(path)).toBe(false)
  })

  it('sans env, le reglage persistant OFF laisse le pilote inerte sans creer de fichier', () => {
    expect(resolveShadowRoutingEnabled({}, false)).toBe(false)
    const path = observationsPath('reglage-off')

    const runtime = createShadowRoutingRuntime(path, {}, false)

    expect(runtime).toEqual({ enabled: false })
    expect(existsSync(path)).toBe(false)
  })

  it('sans env ni reglage, le defaut reste OFF sans creer de fichier', () => {
    expect(resolveShadowRoutingEnabled({}, undefined)).toBe(false)
    expect(resolveShadowRoutingEnabled({})).toBe(false)
    const path = observationsPath('rien')

    const runtime = createShadowRoutingRuntime(path, {})

    expect(runtime).toEqual({ enabled: false })
    expect(existsSync(path)).toBe(false)
  })

  it('une valeur d env non reconnue ou vide laisse decider le reglage persistant', () => {
    expect(resolveShadowRoutingEnabled({ [ENV]: 'peut-etre' }, true)).toBe(true)
    expect(resolveShadowRoutingEnabled({ [ENV]: '' }, true)).toBe(true)
    expect(resolveShadowRoutingEnabled({ [ENV]: 'peut-etre' }, false)).toBe(false)
    expect(resolveShadowRoutingEnabled({ [ENV]: '   ' })).toBe(false)
  })
})

describe('reglage persistant du pilote shadow', () => {
  it('vaut OFF par defaut sans creer le fichier de reglage', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-shadow-setting-default-'))
    const path = join(root, 'model-routing-shadow-pilot.json')

    expect(loadShadowRoutingPilotSetting(path)).toEqual({ enabled: false })
    expect(DEFAULT_SHADOW_ROUTING_PILOT).toEqual({ enabled: false })
    expect(existsSync(path)).toBe(false)
  })

  it('persiste l opt-in puis le retrait, et se relit apres redemarrage', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-shadow-setting-roundtrip-'))
    const path = join(root, 'model-routing-shadow-pilot.json')

    expect(saveShadowRoutingPilotSetting(path, true)).toEqual({ enabled: true })
    expect(loadShadowRoutingPilotSetting(path)).toEqual({ enabled: true })
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({ enabled: true })

    expect(saveShadowRoutingPilotSetting(path, false)).toEqual({ enabled: false })
    expect(loadShadowRoutingPilotSetting(path)).toEqual({ enabled: false })
  })

  it('refuse une valeur non booleenne sans ecrire', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-shadow-setting-invalide-'))
    const path = join(root, 'model-routing-shadow-pilot.json')

    expect(() => saveShadowRoutingPilotSetting(path, 'oui')).toThrow(/bool/i)
    expect(existsSync(path)).toBe(false)
  })

  it('retombe sur OFF si le fichier de reglage est illisible', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-shadow-setting-corrompu-'))
    const path = join(root, 'model-routing-shadow-pilot.json')
    writeFileSync(path, '{ pas du json', 'utf8')

    expect(loadShadowRoutingPilotSetting(path)).toEqual({ enabled: false })
  })
})

describe('cablage du pilote shadow dans le process principal', () => {
  const index = lireLeCode('src/main/index.ts')

  it('alimente le runtime avec le reglage persistant', () => {
    const [creation] = appels(index, 'createShadowRoutingRuntime')
    const creer = vi.fn()
    for (const enabled of [true, false]) {
      evaluer(creation, {
        createShadowRoutingRuntime: creer,
        loadShadowRoutingPilotSetting: () => ({ enabled })
      })
      expect(creer.mock.lastCall?.[2]).toBe(enabled)
    }
  })

  it('le sink de trace relit le runtime a chaque evenement : la bascule prend effet sans redemarrage', () => {
    const [creation] = appels(index, 'createShadowRoutingRuntime')
    const nom = nomDonneA(creation)
    const observe = vi.fn()
    const etat: Record<string, unknown> = { [nom]: { enabled: false, observer: { observe } } }
    const sink = evaluer(appelUnique(index, 'installTraceEventSink').arguments![0]!, etat) as (
      evenement: unknown
    ) => void
    sink({ conversationId: 'conv-1' })
    expect(observe).not.toHaveBeenCalled()
    etat[nom] = { enabled: true, observer: { observe } }
    sink({ conversationId: 'conv-1' })
    expect(observe).toHaveBeenCalledWith({ conversationId: 'conv-1' })
  })

  it('expose la bascule par IPC et reconstruit le runtime a l enregistrement', () => {
    const root = mkdtempSync(join(tmpdir(), 'autowin-shadow-ipc-'))
    const reglage = join(root, 'model-routing-shadow-pilot.json')
    const { canaux, ctx } = poserLesCanaux({
      shadowRoutingPilotPath: reglage,
      shadowRoutingObservationsPath: join(root, 'observations-v1.jsonl'),
      shadowRoutingPilotState: (recu = loadShadowRoutingPilotSetting(reglage)) => recu,
      shadowRoutingRuntime: { enabled: false }
    })
    vi.stubEnv(ENV, '')
    try {
      expect(canaux.get('os:shadowRoutingPilot:get')!({})).toEqual({ enabled: false })
      expect(canaux.get('os:shadowRoutingPilot:set')!({}, true)).toEqual({ enabled: true })
      expect(canaux.get('os:shadowRoutingPilot:get')!({})).toEqual({ enabled: true })
      expect(ctx.shadowRoutingRuntime).toMatchObject({ enabled: true })
      canaux.get('os:shadowRoutingPilot:set')!({}, false)
      expect(ctx.shadowRoutingRuntime).toEqual({ enabled: false })
    } finally {
      vi.unstubAllEnvs()
    }
  })

  it('renvoie l utilisateur au reglage de l app, pas a une variable d environnement', () => {
    const { canaux } = poserLesCanaux({ shadowRoutingRuntime: { enabled: false } })
    const { reason } = canaux.get('os:shadowRoute:recommend')!({}, 'build') as { reason: string }
    expect(reason).toMatch(/Settings/)
    expect(reason).not.toContain(ENV)
  })

  it('expose la bascule au preload', async () => {
    const { api, appels: joues } = await chargerLePont()
    await api.shadowRoutingPilot()
    await api.setShadowRoutingPilot(true)
    expect(joues).toEqual([['os:shadowRoutingPilot:get'], ['os:shadowRoutingPilot:set', true]])
  })
})

/** Les vrais canaux de routage ; le reste du démarrage accepte tout sans rien faire. */
function poserLesCanaux(etat: Record<string, unknown>) {
  canauxPoses.clear()
  const ctx = new Proxy(etat, {
    get: (cible, cle) => (cle in cible ? cible[cle as string] : accepteTout())
  })
  registerModelesEtTopologieIpc(ctx as never)
  return { canaux: canauxPoses, ctx }
}
