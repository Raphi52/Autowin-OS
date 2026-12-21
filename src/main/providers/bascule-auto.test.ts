import { describe, expect, it } from 'vitest'
import type { ModelQuotaWindow } from '../../shared/model-quotas'
import { choisirCibles, phraseDeBascule, type Cible, type CompteMesure } from './bascule-auto'

const opus = 'claude-opus-5-5'
const sonnet = 'claude-sonnet-5-5'
const demande = { fournisseur: 'claude', modele: opus, compteChoisi: 'a', maintenant: 1000 }

function fenetre(usedPercent: number, modelFamily?: string): ModelQuotaWindow {
  return {
    id: modelFamily ?? 'five-hour',
    label: modelFamily ? '7 j' : '5 h',
    usedPercent,
    remainingPercent: 100 - usedPercent,
    modelFamily
  }
}

function claude(compte: string, ...fenetres: ModelQuotaWindow[]): CompteMesure {
  return { fournisseur: 'claude', compte, fenetres }
}

function ordre(cibles: Cible[]): string[] {
  return cibles.map(({ fournisseur, compte, modele }) =>
    [fournisseur, compte, modele].filter(Boolean).join('/')
  )
}

const codex = { fournisseur: 'codex', compte: 'a', fenetres: [fenetre(10)] }

describe('choisirCibles pour un seul appel', () => {
  it('garde le choix sous 95 %, le quitte à 95 % et y revient dès le prochain relevé sous 95 %', () => {
    const comptes = [claude('b', fenetre(1)), claude('a', fenetre(94))]
    const appel = { ...demande, comptes }
    expect(ordre(choisirCibles(appel))).toEqual([`claude/a/${opus}`, `claude/b/${opus}`])
    comptes[1] = claude('a', fenetre(95))
    const relais = choisirCibles(appel)
    expect(ordre(relais)).toEqual([`claude/b/${opus}`])
    expect(relais[0].raison).toBe('95 % sur 5 h')
    comptes[1] = claude('a', fenetre(94))
    expect(choisirCibles(appel)[0].compte).toBe('a')
    expect(comptes.map((c) => c.compte)).toEqual(['b', 'a'])
  })

  it('applique aussi un seuil personnalisé sur 7 jours', () => {
    const semaine = { ...fenetre(80), id: 'seven-day', label: '7 j' }
    const comptes = [claude('a', fenetre(2), semaine), claude('b', fenetre(79))]
    expect(choisirCibles({ ...demande, comptes, seuil: 80 })[0].compte).toBe('b')
    expect(choisirCibles({ ...demande, comptes, seuil: 81 })[0].compte).toBe('a')
  })

  it('privilégie la même organisation puis la marge sur la pire fenêtre pertinente', () => {
    const comptes = [
      { ...claude('a', fenetre(100)), organisation: 'équipe' },
      { ...claude('b', fenetre(1)), organisation: 'autre' },
      { ...claude('c', fenetre(10), fenetre(90, 'opus')), organisation: 'équipe' },
      { ...claude('d', fenetre(25), fenetre(100, 'sonnet')), organisation: 'équipe' }
    ]
    expect(choisirCibles({ ...demande, comptes }).map((c) => c.compte)).toEqual(['d', 'c', 'b'])
  })

  it("garde le compte d'une autre personne après tous ceux de l'utilisateur, juste avant ChatGPT", () => {
    const comptes = [
      { ...claude('a', fenetre(95)), organisation: 'équipe' },
      { ...claude('collegue', fenetre(1)), organisation: 'équipe', autrePersonne: true },
      claude('perso'),
      claude('defaut', fenetre(60)),
      codex
    ]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([
      `claude/defaut/${opus}`,
      `claude/perso/${opus}`,
      `claude/collegue/${opus}`,
      'codex/a'
    ])
  })

  it("passe par l'autre modèle Claude sur les comptes de l'utilisateur avant le compte d'une autre personne", () => {
    const comptes = [
      claude('a', fenetre(10), fenetre(95, 'opus')),
      { ...claude('collegue', fenetre(1)), autrePersonne: true },
      claude('perso', fenetre(20), fenetre(96, 'opus')),
      codex
    ]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([
      `claude/a/${sonnet}`,
      `claude/perso/${sonnet}`,
      `claude/collegue/${opus}`,
      `claude/collegue/${sonnet}`,
      'codex/a'
    ])
  })

  it("choisi pour le fil, le compte d'une autre personne reste le compte choisi", () => {
    const comptes = [
      { ...claude('a', fenetre(50)), autrePersonne: true },
      claude('perso', fenetre(10)),
      codex
    ]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([
      `claude/a/${opus}`,
      `claude/perso/${opus}`,
      'codex/a'
    ])
    // Plein sur Opus seul : son Sonnet passe avant celui des autres comptes, comme tout compte choisi.
    comptes[0] = { ...claude('a', fenetre(50), fenetre(95, 'opus')), autrePersonne: true }
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([
      `claude/perso/${opus}`,
      `claude/a/${sonnet}`,
      `claude/perso/${sonnet}`,
      'codex/a'
    ])
  })

  it('place les comptes sans mesure applicable après tous les comptes mesurés', () => {
    const comptes = [
      { ...claude('a', fenetre(96)), organisation: 'équipe' },
      { fournisseur: 'claude', compte: 'b', organisation: 'équipe' },
      claude('c', { ...fenetre(100), limitKnown: false }),
      claude('d', fenetre(1, 'sonnet')),
      claude('e', fenetre(94))
    ]
    expect(choisirCibles({ ...demande, comptes }).map((c) => c.compte)).toEqual([
      'e',
      'b',
      'c',
      'd'
    ])
  })

  it('écarte les comptes bloqués, y compris sans date, et les reprend à la milliseconde prévue', () => {
    const comptes = [
      { ...claude('a', fenetre(5)), murJusqua: 1001 },
      { ...claude('b'), murJusqua: 'inconnu' as const },
      { ...claude('c'), murJusqua: 1000 },
      codex
    ]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([`claude/c/${opus}`, 'codex/a'])
    expect(choisirCibles({ ...demande, comptes, maintenant: 1001 })[0].compte).toBe('a')
  })

  it('un doublon sans mesure ne rouvre ni un compte bloqué ni un quota épuisé', () => {
    const comptes = [
      claude('a'),
      { ...claude('a'), murJusqua: 'inconnu' as const },
      claude('b', fenetre(95)),
      claude('b'),
      codex
    ]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual(['codex/a'])
    expect(ordre(choisirCibles({ ...demande, comptes: comptes.reverse() }))).toEqual(['codex/a'])
  })

  it('essaie Opus ailleurs avant Sonnet sur le compte choisi puis ailleurs, sans doublon', () => {
    const b = claude('b', fenetre(3))
    const comptes = [
      claude('a', fenetre(89), fenetre(95, 'opus')),
      b,
      b,
      claude('c', fenetre(95, 'sonnet'), fenetre(94, 'opus')),
      claude('d', fenetre(95)),
      codex
    ]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([
      `claude/b/${opus}`,
      `claude/c/${opus}`,
      `claude/a/${sonnet}`,
      `claude/b/${sonnet}`,
      'codex/a'
    ])
  })

  it('compte choisi vide : Sonnet sur un compte limité au seul Opus passe avant ChatGPT', () => {
    const comptes = [claude('a', fenetre(95)), claude('b', fenetre(3), fenetre(100, 'opus')), codex]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([`claude/b/${sonnet}`, 'codex/a'])
    // Jumeau : b vide en entier, aucun autre modèle n'y répondrait.
    comptes[1] = claude('b', fenetre(95), fenetre(100, 'opus'))
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual(['codex/a'])
  })

  it('passe de Fable à l’Opus par défaut seulement si le compte et Opus restent disponibles', () => {
    const comptes = [
      claude('a', fenetre(95, 'fable')),
      claude('b', fenetre(95, 'fable'), fenetre(95, 'opus')),
      codex
    ]
    const appel = { ...demande, modele: 'claude-fable-5-2', comptes }
    expect(ordre(choisirCibles(appel))).toEqual(['claude/a/claude-opus-5-6', 'codex/a'])
    comptes[0] = claude('a', fenetre(95, 'fable'), fenetre(95))
    expect(ordre(choisirCibles(appel))).toEqual(['codex/a'])
  })

  it('quand tout Claude est épuisé, ne garde que ChatGPT avec son modèle par défaut', () => {
    const comptes = [
      claude('a', fenetre(95), fenetre(99, 'opus')),
      claude('b', fenetre(100)),
      { fournisseur: 'agy', compte: 'g' },
      { fournisseur: 'grok', compte: 'x' },
      codex
    ]
    const cibles = choisirCibles({ ...demande, comptes })
    expect(ordre(cibles)).toEqual(['codex/a'])
    expect(cibles[0]).not.toHaveProperty('modele')
  })

  it.each(['agy', 'grok'])('garde %s sur demande, avant Claude puis ChatGPT', (fournisseur) => {
    const comptes = [
      { fournisseur: 'agy', compte: 'a' },
      { fournisseur: 'grok', compte: 'a' },
      { fournisseur, compte: 'b', fenetres: [fenetre(2)] },
      codex,
      claude('c'),
      claude('d', fenetre(50))
    ]
    const cibles = choisirCibles({ ...demande, fournisseur, modele: 'm', comptes })
    expect(ordre(cibles)).toEqual([
      `${fournisseur}/a/m`,
      `${fournisseur}/b/m`,
      'claude/d',
      'claude/c',
      'codex/a'
    ])
    expect(cibles[2]).not.toHaveProperty('modele')
  })

  it('ne repropose pas Codex deux fois quand son modèle par défaut est demandé', () => {
    const comptes = [codex, claude('b'), { ...codex, compte: 'c' }]
    const cibles = choisirCibles({
      fournisseur: 'codex',
      compteChoisi: 'a',
      comptes,
      maintenant: 1
    })
    expect(ordre(cibles)).toEqual(['codex/a', 'codex/c', 'claude/b'])
  })

  it('rend la demande seule si tout est bloqué ou si le relevé est vide', () => {
    const comptes = [claude('a', fenetre(100)), { ...codex, murJusqua: 1001 }]
    expect(ordre(choisirCibles({ ...demande, comptes }))).toEqual([`claude/a/${opus}`])
    expect(ordre(choisirCibles({ ...demande, comptes: [] }))).toEqual([`claude/a/${opus}`])
  })
})

describe('phraseDeBascule', () => {
  it('nomme les comptes quand ils sont connus, sinon garde leur identifiant', () => {
    const de = { fournisseur: 'claude', compte: 'a', modele: opus, raison: 'Compte choisi' }
    const comptes = [claude('a', fenetre(95)), { ...claude('b'), nom: 'Y' }]
    const [vers] = choisirCibles({ ...demande, comptes })
    expect(phraseDeBascule(de, vers, vers.raison, 'X')).toBe(
      'Compte « X » presque vide (95 % sur 5 h) → suite sur « Y »'
    )
    expect(phraseDeBascule(de, { ...vers, nom: undefined }, 'quota atteint')).toBe(
      'Compte « a » vide (quota atteint) → suite sur « b »'
    )
  })

  // 99,54… est la jauge réelle de la première bascule, affichée telle quelle dans le fil.
  it.each([
    [99.54099333845079, 'presque vide (99 % sur 5 h)'],
    [99.9999, 'presque vide (99 % sur 5 h)'],
    [95.6, 'presque vide (95 % sur 5 h)'],
    [100, 'vide (100 % sur 5 h)']
  ])('jauge à %d : « %s »', (pourcent, dit) => {
    const de = { fournisseur: 'claude', compte: 'a', modele: opus, raison: 'Compte choisi' }
    const comptes = [claude('a', fenetre(pourcent)), claude('b')]
    const [vers] = choisirCibles({ ...demande, comptes })
    expect(phraseDeBascule(de, vers, vers.raison)).toBe(`Compte « a » ${dit} → suite sur « b »`)
  })

  it('un refus reçu : « vide », sans pourcentage', () => {
    const de = { fournisseur: 'claude', compte: 'a', modele: opus, raison: 'Compte choisi' }
    const comptes = [{ ...claude('a', fenetre(12)), murJusqua: 2000 }, claude('b')]
    const [vers] = choisirCibles({ ...demande, comptes })
    expect(phraseDeBascule(de, vers, vers.raison)).toBe(
      'Compte « a » vide (quota épuisé) → suite sur « b »'
    )
  })

  it('autre compte et autre modèle : la phrase dit les deux', () => {
    const de = { fournisseur: 'claude', compte: 'a', modele: opus, raison: 'Compte choisi' }
    const vers = { fournisseur: 'claude', compte: 'b', modele: sonnet, raison: 'Autre modèle' }
    expect(phraseDeBascule(de, vers, '95 % sur 5 h')).toBe(
      'Compte « a » presque vide (95 % sur 5 h) → suite avec Sonnet sur « b »'
    )
  })

  it('annonce le changement de modèle sans déclarer le compte vide', () => {
    const de = { fournisseur: 'claude', compte: 'a', modele: opus, raison: 'Compte choisi' }
    const comptes = [{ ...claude('a', fenetre(95, 'opus')), nom: 'X' }]
    const [vers] = choisirCibles({ ...demande, comptes })
    const phrase = phraseDeBascule(de, vers, vers.raison)
    expect(phrase).toMatch(/Opus.*95 %.*Sonnet.*« X »/)
    expect(phrase).not.toContain('vide')
  })
})
