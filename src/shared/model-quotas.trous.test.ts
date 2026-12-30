import { describe, expect, it } from 'vitest'
import {
  fenetreDeLaBarre,
  prochainResetUtile,
  summaryWindowId,
  type ModelQuota,
  type ModelQuotaSnapshot,
  type ModelQuotaWindow
} from './model-quotas'

const fenetre = (
  id: string,
  reste: number,
  plus: Partial<ModelQuotaWindow> = {}
): ModelQuotaWindow => ({
  id,
  label: id,
  usedPercent: 100 - reste,
  remainingPercent: reste,
  ...plus
})

const modele = (windows: ModelQuotaWindow[], plus: Partial<ModelQuota> = {}): ModelQuota => ({
  modelId: 'm',
  model: 'm',
  label: 'M',
  provider: 'claude',
  shared: true,
  status: 'available',
  source: 'test',
  windows,
  ...plus
})

const releve = (...models: ModelQuota[]): ModelQuotaSnapshot => ({
  observedAt: '2026-12-01T10:00:00.000Z',
  summary: { status: 'healthy' },
  models
})

describe('fenêtre résumée par la barre de quota', () => {
  it('ChatGPT se résume à la semaine, les autres à cinq heures', () => {
    expect(summaryWindowId('codex')).toBe('seven-day')
    expect(summaryWindowId('claude')).toBe('five-hour')
    expect(summaryWindowId(undefined)).toBe('five-hour')
  })

  it('sans relevé, ou sans modèle de ce fournisseur, la barre n’a rien à dire', () => {
    expect(fenetreDeLaBarre(undefined, 'claude')).toBeUndefined()
    expect(fenetreDeLaBarre(releve(), 'claude')).toBeUndefined()
    expect(
      fenetreDeLaBarre(releve(modele([fenetre('five-hour', 5)], { provider: 'codex' })), 'claude')
    ).toBeUndefined()
  })

  it('la fenêtre voulue gagne même si une autre est plus basse', () => {
    const vue = fenetreDeLaBarre(
      releve(modele([fenetre('seven-day', 3), fenetre('five-hour', 80)])),
      'claude'
    )
    expect(vue?.fenetre.id).toBe('five-hour')
    expect(vue?.repli).toBe(false)
    expect(vue?.connues.map((f) => f.id)).toEqual(['seven-day', 'five-hour'])
  })

  it('fenêtre voulue absente : la plus basse des autres, signalée comme un repli', () => {
    const vue = fenetreDeLaBarre(
      releve(modele([fenetre('jour', 60), fenetre('seven-day', 20), fenetre('mois', 40)])),
      'claude'
    )
    expect(vue?.fenetre.id).toBe('seven-day')
    expect(vue?.repli).toBe(true)
  })

  it('à égalité, la première reste choisie', () => {
    const vue = fenetreDeLaBarre(
      releve(
        modele([fenetre('five-hour', 30, { label: 'première' })]),
        modele([fenetre('five-hour', 30, { label: 'seconde' })])
      ),
      'claude'
    )
    expect(vue?.fenetre.label).toBe('première')
  })

  it('un modèle non mesuré et une fenêtre sans plafond connu ne comptent pas', () => {
    expect(
      fenetreDeLaBarre(
        releve(
          modele([fenetre('five-hour', 1)], { status: 'unavailable' }),
          modele([fenetre('five-hour', 2, { limitKnown: false })])
        ),
        'claude'
      )
    ).toBeUndefined()
    // Jumeau : une mesure ancienne et un plafond déclaré connu comptent.
    expect(
      fenetreDeLaBarre(
        releve(modele([fenetre('five-hour', 2, { limitKnown: true })], { status: 'stale' })),
        'claude'
      )?.fenetre.remainingPercent
    ).toBe(2)
  })

  it('la mesure porte l’heure du modèle, sinon celle du relevé', () => {
    const datee = modele([fenetre('five-hour', 2)], { observedAt: '2026-12-01T09:00:00.000Z' })
    expect(fenetreDeLaBarre(releve(datee), 'claude')?.mesureA).toBe('2026-12-01T09:00:00.000Z')
    expect(fenetreDeLaBarre(releve(modele([fenetre('five-hour', 2)])), 'claude')?.mesureA).toBe(
      '2026-12-01T10:00:00.000Z'
    )
  })
})

describe('prochaine remise à zéro — entrées abîmées', () => {
  const iso = '2026-12-02T00:00:00.000Z'
  it('une heure de référence illisible ne planifie rien', () => {
    const r = releve(modele([fenetre('five-hour', 2, { resetsAt: iso })]))
    expect(prochainResetUtile(r, new Date('n’importe quoi'))).toBeUndefined()
    expect(prochainResetUtile(r, new Date('2026-12-01T00:00:00.000Z'))).toBe(iso)
  })

  it('un modèle sans fenêtres ou une fenêtre vide ne cache pas la suivante', () => {
    const r = {
      models: [
        undefined,
        { ...modele([]), windows: undefined },
        modele([undefined as never, fenetre('five-hour', 2, { resetsAt: iso })])
      ]
    } as unknown as ModelQuotaSnapshot
    expect(prochainResetUtile(r, new Date('2026-12-01T00:00:00.000Z'))).toBe(iso)
  })
})
