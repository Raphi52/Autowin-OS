import { describe, expect, it } from 'vitest'
import type { Msg } from './chat-view-types'
import { deciderRelanceAuto } from './chat-auto-mode'

import { ghostDuFil, propositionsDuFil } from './chat-view-outils'
const agent = (texte: string): Msg =>
  ({ role: 'assistant', content: texte, parts: [{ kind: 'text', text: texte }] }) as unknown as Msg
const humain = (texte: string): Msg => ({ role: 'user', content: texte }) as unknown as Msg
const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}

const envoye = (texte: string, demande = 'corrige le bouton Envoyer'): string => {
  const decision = deciderRelanceAuto({ ...base, fil: [humain(demande), agent(texte)] })
  expect(decision).toMatchObject({ action: 'envoyer' })
  return (decision as { texte: string }).texte
}

describe('mode auto — choix et cumul explicite', () => {
  it('envoie les seules suites cumulables admises, la mieux notée en tête', () => {
    const texte = envoye(
      [
        '👉 Recommandé — corriger le libellé',
        'AUTOWIN_PROMPT_V1: [40] [cumulable] Capture la vue chat.',
        'AUTOWIN_PROMPT_V1: [88] [cumulable] Corrige le libellé du bouton Envoyer.',
        'AUTOWIN_PROMPT_V1: [61] [cumulable] Relance les tests du composer.'
      ].join('\n')
    )
    expect(texte).toContain('Corrige le libellé du bouton Envoyer.')
    expect(texte).toContain('Relance les tests du composer.')
    // Sous 60, la suite n'est pas affichée : elle ne part pas non plus.
    expect(texte).not.toContain('Capture la vue chat.')
    expect(texte.indexOf('Corrige le libellé')).toBeLessThan(texte.indexOf('Relance les tests'))
  })

  it('les choix 95 et 67 restent accessibles séparément, le 95 seul part', () => {
    const texte =
      'AUTOWIN_PROMPT_V1: [67] Remplace les deux colonnes par une seule.\r\nAUTOWIN_PROMPT_V1: [95] Garde les deux colonnes.'
    const fil = [humain('Corrige la grille'), agent(texte)]
    expect(propositionsDuFil(fil, true).map((p) => p.score)).toEqual([95, 67])
    expect(ghostDuFil(fil, true)).toBe('Garde les deux colonnes.')
    expect(envoye(texte)).toMatch(/^Garde les deux colonnes\./)
    expect(envoye(texte)).not.toContain('Remplace')
  })

  it.each(['[15]', '[59]', '[101]', '[mal]', '[95', '[95/10]'])(
    'aucun repli après rejet de %s',
    (note) => {
      const texte =
        '👉 Recommandé — Relis le rapport.\nAUTOWIN_PROMPT_V1: ' + note + ' Relis le rapport.'
      const fil = [agent(texte)]
      expect(ghostDuFil(fil, true)).toBeNull()
      expect(propositionsDuFil(fil, true)).toEqual([])
      expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({ action: 'attendre' })
    }
  )

  it.each(['[60] ', ''])('la suite %j reste proposée et envoyée', (note) => {
    const fil = [agent('👉 Recommandé — Regarde A.\nAUTOWIN_PROMPT_V1: ' + note + ' Relis B.')]
    expect(ghostDuFil(fil, true)).toBe('Relis B.')
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'envoyer',
      texte: 'Relis B.'
    })
  })

  it.each(['streaming', 'interrupted', 'failed', 'cancelled'])(
    'aucune suite d’une réponse %s',
    (status) => {
      const fil = [{ ...agent('AUTOWIN_PROMPT_V1: [95] Relis A'), status } as Msg]
      expect(ghostDuFil(fil, true)).toBeNull()
      expect(propositionsDuFil(fil, true)).toEqual([])
      expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({ action: 'attendre' })
    }
  )

  it('garde la dernière recommandation complète, même sans ligne dédiée', () => {
    const fil = [
      agent(
        '👉 Recommandé : Relis A\r\n### **👉 Recommandé**\r\n- Relis **le rapport**\r\net vérifie les tests.\r\n👉 Recommandé\r\nAUTOWIN_BESOIN_V1: suite'
      )
    ]
    const texte = 'Relis le rapport et vérifie les tests.'
    expect(ghostDuFil(fil, true)).toBe(texte)
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({ action: 'envoyer', texte })
  })

  it.each([
    '👉 Recommandé : « Relis A »',
    '👉 Recommandé : `Relis A`',
    'AUTOWIN_PROMPT_V1: [95] `Relis A`',
    'AUTOWIN_PROMPT_V1: [95] « Relis A »',
    'AUTOWIN_PROMPT_V1: [15] Relis A\n👉 Recommandé : Relis A'
  ])('aucune reprise de la ligne refusée %s', (reponse) => {
    const fil = [agent(reponse)]
    expect(ghostDuFil(fil, true)).toBeNull()
    expect(propositionsDuFil(fil, true)).toEqual([])
    expect(deciderRelanceAuto({ ...base, fil }).action).toBe('attendre')
  })

  it('un seul indicateur ne rend pas les choix compatibles', () => {
    for (const [a, b] of [
      ['', '[cumulable] '],
      ['[cumulable] ', '']
    ]) {
      expect(
        envoye('AUTOWIN_PROMPT_V1: [80] ' + a + 'Relis A\nAUTOWIN_PROMPT_V1: [75] ' + b + 'Relis B')
      ).not.toContain('Relis B')
    }
  })

  it.each([
    ['«', '»'],
    ['«\nIl dit « Bonjour ».', '»'],
    ['<blockquote>', '</blockquote>'],
    ['<pre><code>', '</code></pre>'],
    ['<!--', '-->'],
    ["'", "'"],
    ['> exemple', '> fin\n']
  ])('le bouton, Tab et le mode auto ignorent le 95 cité entre %s et %s', (debut, fin) => {
    const texte = [
      debut,
      'AUTOWIN_PROMPT_V1: [95] Relis le rapport.',
      fin,
      'AUTOWIN_PROMPT_V1: [80] Relis les tests.'
    ].join('\n')
    const fil = [agent(texte)]
    expect(propositionsDuFil(fil, true)).toEqual([{ score: 80, texte: 'Relis les tests.' }])
    expect(ghostDuFil(fil, true)).toBe('Relis les tests.')
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'envoyer',
      texte: 'Relis les tests.'
    })
  })

  it('ne transmet aucun geste réservé, y compris au sein d’une proposition cumulable', () => {
    const a = 'AUTOWIN_PROMPT_V1: [95] [cumulable] Relis le rapport et adresse-le au client.'
    const b = 'AUTOWIN_PROMPT_V1: [80] [cumulable] Relis les tests.'
    expect(deciderRelanceAuto({ ...base, fil: [agent(a + '\n' + b)] })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
    expect(envoye(b + '\n' + a.replace('[95]', '[75]'))).not.toContain('client')
  })

  it('un ordre différé ne programme jamais ses alternatives ni une autre tâche immédiate', () => {
    const fil = [
      agent(
        'AUTOWIN_PROMPT_V1: [90] [cumulable] Quand fin.txt existe, relis les notes.\nAUTOWIN_PROMPT_V1: [75] [cumulable] Relis les tests.'
      )
    ]
    const decision = deciderRelanceAuto({ ...base, fil })
    expect(decision).toMatchObject({
      action: 'programmer',
      texte: 'Quand fin.txt existe, relis les notes.'
    })
  })

  it('une seule suite part telle quelle, sans liste', () => {
    const texte = envoye(
      [
        '👉 Recommandé — corriger',
        'AUTOWIN_PROMPT_V1: [88] [cumulable] Corrige le libellé du bouton Envoyer.'
      ].join('\n')
    )
    expect(texte.startsWith('Corrige le libellé du bouton Envoyer.')).toBe(true)
  })

  it("une suite secondaire qui attend une donnée de l'utilisateur ne part pas avec les autres", () => {
    const texte = envoye(
      [
        '👉 Recommandé — corriger',
        'AUTOWIN_PROMPT_V1: [88] [cumulable] Corrige le libellé du bouton Envoyer.',
        'AUTOWIN_PROMPT_V1: [70] [cumulable] Voici les identifiants du compte de test : reporte-les.',
        'AUTOWIN_PROMPT_V1: [65] [cumulable] Relance les tests du composer.'
      ].join('\n')
    )
    expect(texte).toContain('Corrige le libellé du bouton Envoyer.')
    expect(texte).toContain('Relance les tests du composer.')
    expect(texte).not.toContain('identifiants')
  })

  it('une suite secondaire différée ne part pas maintenant avec les autres', () => {
    const texte = envoye(
      [
        '👉 Recommandé — corriger',
        'AUTOWIN_PROMPT_V1: [88] [cumulable] Corrige le libellé du bouton Envoyer.',
        'AUTOWIN_PROMPT_V1: [70] [cumulable] Relance la mesure demain matin.'
      ].join('\n')
    )
    expect(texte).toContain('Corrige le libellé du bouton Envoyer.')
    expect(texte).not.toContain('demain')
  })
})
