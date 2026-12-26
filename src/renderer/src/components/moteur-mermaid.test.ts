// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { creerChargeurMermaid, estUnEchecDeChargement } from './moteur-mermaid'

type Charger = Parameters<typeof creerChargeurMermaid>[0]
type ChargerAdresse = Parameters<typeof creerChargeurMermaid>[1]

const moteur = { default: { nom: 'mermaid' } } as unknown as Awaited<ReturnType<Charger>>
const refus = (adresse: string): Error =>
  new TypeError(`Failed to fetch dynamically imported module: ${adresse}`)
const ADRESSE = `${location.protocol}//${location.host}/deps/mermaid.js?v=cf8900c0`

describe('chargement du moteur de diagrammes', () => {
  it('refusé une fois, il est redemandé à une adresse neuve, puis réutilisé', async () => {
    const adresseNeuve = vi.fn<ChargerAdresse>(async () => moteur)
    const charger = creerChargeurMermaid(async () => Promise.reject(refus(ADRESSE)), adresseNeuve)
    expect(await charger()).toBe(moteur.default)
    expect(await charger()).toBe(moteur.default)
    expect(adresseNeuve).toHaveBeenCalledOnce()
    const demandee = new URL(adresseNeuve.mock.calls[0][0])
    expect(demandee.href).not.toBe(ADRESSE)
    expect(demandee.searchParams.get('v')).toBe('cf8900c0')
  })

  it('refusé deux fois, il rend l’échec, et le diagramme suivant réessaie', async () => {
    const adresseNeuve = vi
      .fn<ChargerAdresse>()
      .mockRejectedValueOnce(refus(ADRESSE))
      .mockResolvedValueOnce(moteur)
    const charger = creerChargeurMermaid(async () => Promise.reject(refus(ADRESSE)), adresseNeuve)
    await expect(charger()).rejects.toThrow(/dynamically imported/)
    expect(await charger()).toBe(moteur.default)
  })

  it('ne charge jamais une adresse étrangère à l’app', async () => {
    const adresseNeuve = vi.fn<ChargerAdresse>(async () => moteur)
    const charger = creerChargeurMermaid(
      async () => Promise.reject(refus('https://ailleurs.example/mermaid.js')),
      adresseNeuve
    )
    await expect(charger()).rejects.toThrow()
    expect(adresseNeuve).not.toHaveBeenCalled()
  })

  it('interface compilée : l’échec est rendu tel quel, sans second essai', async () => {
    const adresseNeuve = vi.fn<ChargerAdresse>(async () => moteur)
    const refuse = async (): Promise<never> => Promise.reject(refus(ADRESSE))
    await expect(creerChargeurMermaid(refuse, adresseNeuve, false)()).rejects.toThrow()
    expect(adresseNeuve).not.toHaveBeenCalled()
  })

  it('distingue un moteur non chargé d’une syntaxe fausse', () => {
    expect(estUnEchecDeChargement(refus(ADRESSE))).toBe(true)
    expect(estUnEchecDeChargement(new Error('Parse error on line 2'))).toBe(false)
  })
})
