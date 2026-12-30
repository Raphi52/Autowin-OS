import { describe, expect, it } from 'vitest'
import {
  decouperBattement,
  failedTask,
  iconeFamille,
  interruptedTask,
  ligneEtatLancement,
  raisonDuLien,
  resumeCible
} from './chat-parts-helpers'
import { texteFil } from './chat-view-outils'
import type { ChatActionPart } from './chat-view-types'

const action = (champs: Partial<ChatActionPart>): ChatActionPart =>
  ({ kind: 'action', name: 'orchestrate', ...champs }) as ChatActionPart

describe('ce qui relie deux actions', () => {
  it('la même action après un échec est une deuxième tentative, une autre une reprise', () => {
    const rate = action({ name: 'verify', ok: false })
    expect(raisonDuLien(rate, action({ name: 'verify' }))).toBe(texteFil('lien.deuxiemeTentative'))
    expect(raisonDuLien(rate, action({ name: 'edit_file' }))).toBe(
      texteFil('lien.repriseApresEchec')
    )
  })

  it('un contrôle après une réussite est une vérification, sinon rien ne se dit', () => {
    const reussie = action({ name: 'edit_file', ok: true })
    for (const name of ['verify', 'judge'])
      expect(raisonDuLien(reussie, action({ name }))).toBe(texteFil('lien.verification'))
    expect(raisonDuLien(reussie, action({ name: 'edit_file' }))).toBeUndefined()
    expect(raisonDuLien(action({}), action({ name: 'verify' }))).toBeUndefined()
    expect(raisonDuLien(undefined, action({ name: 'verify' }))).toBeUndefined()
  })
})

describe('la cible affichée', () => {
  it('72 caractères tiennent, au-delà la fin est gardée', () => {
    expect(resumeCible({ path: 'a'.repeat(72) })).toBe('a'.repeat(72))
    expect(resumeCible({ path: `x${'a'.repeat(72)}` })).toBe(`…${'a'.repeat(72)}`)
  })

  it('le premier champ lisible gagne, réduit à sa première ligne', () => {
    expect(resumeCible({ path: 3, file: '  ', command: ' npm test\nsuite ' })).toBe('npm test')
    for (const rien of [{}, null, undefined, 'texte', { autre: 'x' }])
      expect(resumeCible(rien)).toBeUndefined()
  })

  it('une famille inconnue a l’icône neutre', () => {
    expect(iconeFamille('verify')).toBe('🧪')
    expect(iconeFamille('jamais vu')).toBe('•')
  })
})

describe('la tâche à reprendre', () => {
  it('seule la première interrompue, ou échouée, qui porte un texte', () => {
    const parts = [
      action({ ok: true, args: { task: 'finie' } }),
      action({ interrupted: true }),
      action({ interrupted: true, args: { task: ' ' } }),
      action({ interrupted: true, args: { task: ' coupée ' } }),
      action({ ok: false, args: { task: 3 } }),
      action({ ok: false }),
      action({ ok: false, args: { task: ' ratée ' } })
    ]
    expect(interruptedTask(parts)).toBe('coupée')
    expect(failedTask(parts)).toBe('ratée')
    expect(interruptedTask(parts.slice(0, 3))).toBeUndefined()
    expect(failedTask(parts.slice(0, 6))).toBeUndefined()
  })
})

describe('la ligne de lancement', () => {
  const ligne = (task?: unknown): string | undefined =>
    ligneEtatLancement([action({ args: { task } })])
  it('se montre seulement pour un travail lancé sans nouvelle', () => {
    for (const over of [
      { ok: true },
      { interrupted: true },
      { progress: 'x' },
      { name: 'verify' }
    ] as unknown as Partial<ChatActionPart>[])
      expect(ligneEtatLancement([action(over)])).toBeUndefined()
    expect(ligne()).toBe(texteFil('lancement.ligne', { quoi: '' }))
    expect(ligne('  ')).toBe(ligne())
    expect(ligneEtatLancement([action({})])).toBe(ligne())
  })

  it('cent caractères tiennent, le cent-unième coupe', () => {
    const cite = (t: string): string => texteFil('lancement.ligne', { quoi: ` : « ${t} »` })
    expect(ligne(` ${'a'.repeat(100)} `)).toBe(cite('a'.repeat(100)))
    expect(ligne('a'.repeat(101))).toBe(cite(`${'a'.repeat(99)}…`))
  })
})

describe('le battement', () => {
  it('sépare la durée du fait, sans répéter la phase déjà affichée', () => {
    expect(decouperBattement('12 s · build · lit', 'build')).toEqual({ duree: '12 s', fait: 'lit' })
    expect(decouperBattement('1 min 3 s · build · lit', 'clean')).toEqual({
      duree: '1 min 3 s',
      fait: 'build · lit'
    })
    expect(decouperBattement('1 h 2 min · build · lit')).toEqual({
      duree: '1 h 2 min',
      fait: 'build · lit'
    })
    expect(decouperBattement('rien à dire', 'build')).toEqual({ fait: 'rien à dire' })
  })
})
