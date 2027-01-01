import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AutowinOS } from '../app/os'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { registerProvidersIpc } from '../ipc/providers'
import { ProviderStateStore } from './provider-state-store'
import type { SendOptions, SendResult } from './types'

const canaux = vi.hoisted(() => new Map<string, (...args: unknown[]) => unknown>())
vi.mock('electron', () => ({ ipcMain: { handle: canaux.set.bind(canaux) } }))
vi.mock('../ipc/ipc-senders', () => ({ assertTrustedRendererSender: vi.fn() }))

/**
 * LE BOUTON « TESTER » D'UN FOURNISSEUR, joué par son vrai canal.
 *
 * Le piège : une erreur est rangée en lisant son MESSAGE. Si celui de l'attente dépassée contenait un
 * mot comme « login », un service simplement muet serait affiché « session expirée », et l'interface
 * proposerait de se reconnecter pour rien.
 */
const BORNE_MS = 20_000

let dossier = ''
beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'sonde-fournisseur-'))
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  supprimerArbre(dossier)
})

type Envoi = (opts: SendOptions) => Promise<Partial<SendResult>>

/** Lance la sonde de Codex, dont le modèle répond par `envoi`. */
function sonder(envoi: Envoi) {
  const devis = vi.fn()
  const send = vi.fn((_id: string, _messages: unknown, opts: SendOptions) => envoi(opts))
  const store = new ProviderStateStore(join(dossier, 'etats.json'))
  registerProvidersIpc({
    os: {
      registry: { send, configurerFast: vi.fn(), quandAppelReussi: vi.fn() },
      roles: { getCatalog: () => [] },
      executionSupervisor: {
        run: (quote: unknown, _signal: unknown, appel: () => unknown) => {
          devis(quote)
          return appel()
        }
      }
    } as unknown as AutowinOS,
    providerStateStore: store,
    broadcast: vi.fn()
  })
  const resultat = canaux.get('os:providerTest')!({}, 'codex') as Promise<{ status: string }>
  return { resultat, send, devis, retenu: () => store.get('codex').lastProbe?.status }
}

const muet: Envoi = () => new Promise(() => undefined)

describe('sonde d’un fournisseur — un service muet n’est pas une session expirée', () => {
  it('sans réponse après 20 s : statut inconnu, et retenu comme tel', async () => {
    const sonde = sonder(muet)
    await vi.advanceTimersByTimeAsync(BORNE_MS)
    await expect(sonde.resultat).resolves.toMatchObject({ provider: 'codex', status: 'unknown' })
    expect(sonde.retenu()).toBe('unknown')
  })

  it('l’appel est alors arrêté, pas avant, avec un motif qui nomme le fournisseur et le délai', async () => {
    const sonde = sonder(muet)
    const signal = sonde.send.mock.calls[0]![2].signal!
    await vi.advanceTimersByTimeAsync(BORNE_MS - 1)
    expect(signal.aborted).toBe(false)
    await vi.advanceTimersByTimeAsync(1)
    expect(signal.aborted).toBe(true)
    expect(signal.reason).toContain('codex')
    expect(signal.reason).toContain(String(BORNE_MS))
    await sonde.resultat
  })

  it.each(['authenticate', 'OAuth', 'expired', 'not logged', 'login'])(
    'jumeau — « %s », en erreur ou en réponse : la session est bien expirée',
    async (mot) => {
      const enErreur = sonder(() => Promise.reject(new Error(`please ${mot} again`)))
      await expect(enErreur.resultat).resolves.toMatchObject({ status: 'expired' })
      const enReponse = sonder(async () => ({ text: `please ${mot} again` }))
      await expect(enReponse.resultat).resolves.toMatchObject({ status: 'expired' })
    }
  )

  it('une réponse normale confirme la connexion et désarme le délai', async () => {
    const sonde = sonder(async () => ({ text: 'pong' }))
    await expect(sonde.resultat).resolves.toMatchObject({ status: 'authenticated' })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('la sonde passe par le superviseur, avec droit à un seul appel', async () => {
    const sonde = sonder(async () => ({ text: 'pong' }))
    await sonde.resultat
    expect(sonde.devis).toHaveBeenCalledOnce()
    expect(sonde.devis.mock.calls[0]![0]).toMatchObject({ limits: { maxProviderCalls: 1 } })
    expect(sonde.send).toHaveBeenCalledOnce()
  })
})
