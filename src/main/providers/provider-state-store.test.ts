import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ProviderStateStore } from './provider-state-store'

const roots: string[] = []

function fixture(): { root: string; path: string } {
  const root = mkdtempSync(join(tmpdir(), 'autowin-provider-state-'))
  roots.push(root)
  return { root, path: join(root, 'provider-state.json') }
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true })
})

describe('ProviderStateStore', () => {
  it('coupe le réveil après la limite pour UN modèle IA, sans toucher les autres, et survit à la relecture', () => {
    const { path } = fixture()
    const store = new ProviderStateStore(path)
    expect(store.reveilApresQuotaActif('claude')).toBe(true)
    store.setMode('codex', 'standby')
    store.setReveilApresQuota('claude', false)
    const relu = new ProviderStateStore(path)
    expect(relu.reveilApresQuotaActif('claude')).toBe(false)
    expect(relu.reveilApresQuotaActif('codex')).toBe(true)
    expect(relu.get('codex').mode).toBe('standby')
    expect(relu.reveilApresQuotaActif(undefined)).toBe(true)
    relu.setReveilApresQuota('claude', true)
    expect(new ProviderStateStore(path).get('claude')).toEqual({ mode: 'active' })
  })

  it('refuse un chemin implicite pour ne jamais fuiter entre profils Electron', () => {
    expect(() => new ProviderStateStore()).toThrow('Chemin du store provider requis.')
  })

  it('met Kimi en standby par défaut sans masquer Claude ou Codex', () => {
    const { path } = fixture()
    const store = new ProviderStateStore(path)

    expect(store.get('kimi')).toEqual({ mode: 'standby' })
    expect(store.get('claude')).toEqual({ mode: 'active' })
    expect(store.get('codex')).toEqual({ mode: 'active' })
  })

  it('persiste le mode et le dernier probe réel entre deux démarrages', () => {
    const { path } = fixture()
    const first = new ProviderStateStore(path)

    first.setMode('kimi', 'active')
    first.recordProbe('kimi', 'authenticated', 1_700_000_000_000)

    expect(new ProviderStateStore(path).get('kimi')).toEqual({
      mode: 'active',
      lastProbe: { status: 'authenticated', checkedAt: 1_700_000_000_000 }
    })
  })

  it('relit Fast par fournisseur sans toucher à la veille ni au dernier test', () => {
    const { path } = fixture()
    const store = new ProviderStateStore(path)
    const autre = new ProviderStateStore(path)
    expect(store.get('codex').fastMode ?? false).toBe(false)
    store.setMode('codex', 'standby')
    autre.recordProbe('codex', 'expired', 1000)
    const claude = autre.setFastMode('claude', true)
    const attendu = {
      mode: 'standby',
      lastProbe: { status: 'expired', checkedAt: 1000 },
      fastMode: true
    }
    expect(store.setFastMode('codex', true)).toEqual(attendu)
    const relu = new ProviderStateStore(path)
    expect(relu.get('codex')).toEqual(attendu)
    autre.setMode('codex', 'active')
    autre.noterAppelReussi('codex', 2000)
    expect(relu.get('codex').fastMode).toBe(true)
    relu.setFastMode('codex', false)
    expect(new ProviderStateStore(path).get('codex')).toEqual({
      mode: 'active',
      lastProbe: { status: 'authenticated', checkedAt: 2000 },
      fastMode: false
    })
    expect(store.get('claude')).toEqual(claude)
  })

  it.each(['true', 1, {}, null])(
    'ignore Fast mal typé sur disque et refuse de l’écrire (%j)',
    (valeur) => {
      const { path } = fixture()
      const contenu = JSON.stringify({ codex: { mode: 'standby', fastMode: valeur } })
      writeFileSync(path, contenu)
      const store = new ProviderStateStore(path)
      expect(store.get('codex')).toEqual({ mode: 'standby' })
      expect(() => store.setFastMode('codex', valeur as boolean)).toThrow(/bool/i)
      expect(readFileSync(path, 'utf8')).toBe(contenu)
    }
  )

  it('retombe sur les défauts si le fichier est corrompu', () => {
    const { path } = fixture()
    writeFileSync(path, '{cassé', 'utf8')

    expect(new ProviderStateStore(path).get('kimi')).toEqual({ mode: 'standby' })
  })
})

describe('ProviderStateStore — mutations entrelacées (anti-perte)', () => {
  it('conserve les DEUX mutations quand un probe s’intercale entre lecture et écriture', () => {
    const { path } = fixture()
    const store = new ProviderStateStore(path)
    // Un autre acteur (probe de fond / 2ᵉ process) écrit PENDANT que setMode calcule sa mutation.
    // Simulé en mutant le disque via une seconde instance juste avant l'écriture de la première.
    const other = new ProviderStateStore(path)
    store.setMode('codex', 'standby')
    other.recordProbe('claude', 'authenticated', 1000)
    // Le standby de codex ne doit PAS avoir été écrasé par l'écriture de l'autre acteur.
    expect(store.get('codex').mode).toBe('standby')
    expect(store.get('claude').lastProbe?.status).toBe('authenticated')
  })

  it('une écriture depuis un snapshot périmé n’efface pas la mutation de l’autre provider', () => {
    const { path } = fixture()
    const a = new ProviderStateStore(path)
    const b = new ProviderStateStore(path)
    a.setMode('codex', 'standby') // état initial sur disque
    // b a été construit AVANT ; sa mutation doit relire le disque (et donc voir le standby de codex)
    b.recordProbe('kimi', 'expired', 2000)
    expect(a.get('codex').mode).toBe('standby')
    expect(a.get('kimi').lastProbe?.status).toBe('expired')
  })

  it('un appel réel réussi remplace un « expiré » daté, sans réécrire un statut déjà juste (conv-1240)', () => {
    const { path } = fixture()
    const store = new ProviderStateStore(path)
    // Mesuré le 2026-10-28 : un test du 13/10 resté « expired » bloquait tout choix de modèle Claude
    // dans les sélecteurs, alors que chaque tour Claude réussissait.
    store.recordProbe('claude', 'expired', 1_791_882_494_249)

    store.noterAppelReussi('claude', 1_793_000_000_000)
    expect(store.get('claude').lastProbe).toEqual({
      status: 'authenticated',
      checkedAt: 1_793_000_000_000
    })

    // Déjà juste : aucun accès en écriture sur le chemin d'un tour.
    const avant = readFileSync(path, 'utf8')
    store.noterAppelReussi('claude', 1_794_000_000_000)
    expect(readFileSync(path, 'utf8')).toBe(avant)
  })

  it('un appel réussi garde le mode veille choisi par l’utilisateur', () => {
    const { path } = fixture()
    const store = new ProviderStateStore(path)
    store.setMode('claude', 'standby')
    store.noterAppelReussi('claude', 1000)
    expect(store.get('claude')).toEqual({
      mode: 'standby',
      lastProbe: { status: 'authenticated', checkedAt: 1000 }
    })
  })
})
