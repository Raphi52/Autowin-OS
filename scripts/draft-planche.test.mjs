import { describe, expect, it } from 'vitest'
import { argsApercu, etatsParDefaut, lireInstants, pagesParEtat, planche } from './draft-planche.mjs'

// conv-2323 : 6 logos × 5 thèmes sur UNE page dépassaient les 4 000 px du cadre (HAUTEUR_MAX_PAGE,
// page-interactive.ts) ; la capture s'arrêtait au thème clair, violet et argile n'étaient jamais relus.
describe('planche — une page par état', () => {
  it('écrit une page par état, suffixée de son nom, quand il y en a plusieurs', () => {
    expect(pagesParEtat('C:/t/p-planche.html', ['orange', 'sombre'])).toEqual([
      { etats: ['orange'], fichier: 'C:/t/p-planche-orange.html' },
      { etats: ['sombre'], fichier: 'C:/t/p-planche-sombre.html' }
    ])
  })

  it('garde le fichier demandé tel quel pour un seul état', () => {
    expect(pagesParEtat('C:/t/x.html', ['clair'])).toEqual([{ etats: ['clair'], fichier: 'C:/t/x.html' }])
  })

  it('remet tous les états sur une seule page avec --une-page', () => {
    expect(pagesParEtat('C:/t/x.html', ['a', 'b'], true)).toEqual([{ etats: ['a', 'b'], fichier: 'C:/t/x.html' }])
  })
})

// conv-2185 : seule la 6ᵉ proposition déclarait un état (« menu-ouvert ») ; la planche ne lisait que les
// états de la 1ʳᵉ et ne l'a jamais montré ouvert — il a fallu un scénario écrit à la main pour le relire.
describe('planche — les états propres à une proposition', () => {
  const avecEtatTardif = {
    propositions: [
      { nom: 'Une', html: '<p>une</p>' },
      { nom: 'Six', html: '<p>six</p>', etats: ['menu-ouvert'] }
    ]
  }

  it('relit par défaut les états de TOUTES les propositions, pas seulement de la 1ʳᵉ', () => {
    expect(etatsParDefaut(avecEtatTardif)).toEqual(['repos', 'menu-ouvert'])
  })

  it('garde l\'état de repos de la 1ʳᵉ en tête et ne répète pas un état partagé', () => {
    const themes = {
      propositions: [
        { nom: 'A', html: 'a', etatRepos: 'clair', etats: ['sombre', 'violet'] },
        { nom: 'B', html: 'b', etatRepos: 'clair', etats: ['sombre', 'violet'] }
      ]
    }
    expect(etatsParDefaut(themes)).toEqual(['clair', 'sombre', 'violet'])
  })

  it('ne montre une proposition dans un état que si elle le déclare, comme le carrousel', () => {
    const html = planche(avecEtatTardif, ['repos', 'menu-ouvert'])
    expect(html).toContain('menu-ouvert · <b>2 Six</b>')
    expect(html).not.toContain('menu-ouvert · <b>1 Une</b>')
    expect(html).toContain('repos · <b>1 Une</b>')
  })

  it('applique toujours à toutes un état demandé que personne ne déclare (--etats)', () => {
    const html = planche(avecEtatTardif, ['repos', 'sombre'])
    expect(html).toContain('sombre · <b>1 Une</b>')
    expect(html).toContain('sombre · <b>2 Six</b>')
  })
})

const spec = (reglages) => ({
  css: '.x{color:var(--ex-accent)}',
  reglages,
  propositions: [{ nom: 'Une', html: '<div class="x">a</div>' }]
})

describe('planche — les réglages sont posés à leur valeur de départ', () => {
  it('pose une jauge chiffrée avec son unité', () => {
    const html = planche(spec([{ nom: 'Rayon', variable: '--ex-rayon', min: 0, max: 20, pas: 2, valeur: 14, unite: 'px' }]), ['repos'])
    expect(html).toContain('.dkp{--ex-rayon:14px}')
  })

  // conv-2050 : un réglage de couleur ne porte que `couleur` (pas de `valeur`) ; la planche l'écartait,
  // et toutes les maquettes qui lisaient var(--sa-or) sans repli sortaient sans leur or.
  it('pose aussi un réglage de couleur, qui ne porte que `couleur`', () => {
    const html = planche(
      spec([
        { nom: 'Accent', variable: '--ex-accent', couleur: '#c8963e' },
        { nom: 'Rayon', variable: '--ex-rayon', min: 0, max: 20, pas: 2, valeur: 14, unite: 'px' }
      ]),
      ['repos']
    )
    expect(html).toContain('.dkp{--ex-accent:#c8963e;--ex-rayon:14px}')
  })
})

describe('planche — instants figés pour les animations (--instants)', () => {
  it('valide une liste de millisecondes positives ou nulles et refuse le reste', () => {
    expect(lireInstants(undefined)).toEqual({ ok: true, instants: [] })
    expect(lireInstants('0,900,2100')).toEqual({ ok: true, instants: [0, 900, 2100] })
    expect(lireInstants('-10').ok).toBe(false)
    expect(lireInstants('abc').ok).toBe(false)
    expect(lireInstants('').ok).toBe(false)
  })

  it('crée une page par (état, instant) et suffixe en -Nms quand plusieurs instants sont demandés', () => {
    expect(pagesParEtat('C:/t/p-planche.html', ['orange'], false, [900, 2100])).toEqual([
      { etats: ['orange'], instant: 900, fichier: 'C:/t/p-planche-900ms.html' },
      { etats: ['orange'], instant: 2100, fichier: 'C:/t/p-planche-2100ms.html' }
    ])
    expect(pagesParEtat('C:/t/p-planche.html', ['orange', 'sombre'], false, [2100])).toEqual([
      { etats: ['orange'], instant: 2100, fichier: 'C:/t/p-planche-orange.html' },
      { etats: ['sombre'], instant: 2100, fichier: 'C:/t/p-planche-sombre.html' }
    ])
  })

  it('fige les animations à l instant demandé et l affiche dans les titres de rangée', () => {
    const html = planche({ propositions: [{ nom: 'Cire', html: '<div class="a">x</div>' }] }, ['orange'], 1150)
    expect(html).toContain('orange · 1150 ms · <b>1 Cire</b>')
    expect(html).toContain('document.getAnimations()')
    expect(html).toContain('t=1150')
  })
})

describe('planche — relecture en sombre et en clair (--theme, --clair)', () => {
  it('transmet --theme et --clair à html-interactif-apercu', () => {
    expect(
      argsApercu('a.mjs', 'p.html', 'out', { largeur: '860', theme: 'holographique-clair', clair: true })
    ).toEqual([
      'a.mjs',
      'p.html',
      '--largeurs',
      '860',
      '--attente',
      '500',
      '--out',
      'out',
      '--clair',
      '--theme',
      'holographique-clair'
    ])
    expect(argsApercu('a.mjs', 'p.html', 'out', { largeur: '760' })).toEqual([
      'a.mjs',
      'p.html',
      '--largeurs',
      '760',
      '--attente',
      '500',
      '--out',
      'out'
    ])
  })

  it('utilise les jetons de thème pour les titres de rangée afin qu ils restent lisibles en clair', () => {
    const html = planche({ propositions: [{ nom: 'Une', html: '<p>a</p>' }] }, ['repos'])
    expect(html).toContain('color:var(--text-dim)')
    expect(html).toContain('.dkp-l b{color:var(--text)}')
  })
})
