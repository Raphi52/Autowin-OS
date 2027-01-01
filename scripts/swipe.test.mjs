// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  blocDuTri,
  CARTES_MAX,
  lireMessage,
  longueurRemarque,
  noterTri,
  PAGE_MAX,
  verifierCartes
} from './swipe.mjs'
import {
  MAX_TEXTE_SAISIE,
  VARIABLE_HAUTEUR_DU_FIL
} from '../src/renderer/src/components/page-interactive'
import { MAX_PAGE_INTERACTIVE_CHARS } from '../src/shared/scene-3d'

const carte = (nom) => ({ nom, resume: `${nom} en bref`, html: `<p>${nom}</p>` })
const spec = { titre: 'Bêtes', cartes: ['Ours', 'Loup', 'Lynx'].map(carte) }
const vide = { gardes: [], refuses: [] }

describe('cartes contrôlées avant de montrer', () => {
  it('accepte une fournée saine', () => expect(verifierCartes(spec)).toEqual([]))
  it('cent cartes tiennent dans UN tri, sous la vraie limite du fil', () => {
    const cartes = Array.from({ length: 100 }, (_, i) => carte(`Bête ${i}`))
    expect(verifierCartes({ titre: 'T', cartes })).toEqual([])
    expect(PAGE_MAX).toBe(MAX_PAGE_INTERACTIVE_CHARS)
  })
  it('refuse doublon, séparateur dans un nom, carte sans visuel et carte déjà triée', () => {
    const lire = (cartes, liste) => verifierCartes({ titre: 'T', cartes }, liste).join('\n')
    expect(lire([carte('A'), carte('A')])).toMatch(/double/)
    expect(lire([carte('A ; B'), carte('C')])).toMatch(/interdits/)
    expect(verifierCartes({ ...spec, fond: 'lilas' }).join()).toMatch(/#rrggbb/)
    expect(lire([{ nom: 'A' }, carte('C')])).toMatch(/un seul des deux/)
    expect(lire([carte('A'), carte('C')], { ...vide, refuses: [{ nom: 'C' }] })).toMatch(
      /déjà triée/
    )
  })
})

describe('la page', () => {
  let saisie
  const $ = (id) => document.getElementById(id)
  const ouvrir = (page = spec) => {
    const [, html, script] = /interactif\n([\s\S]*)<script>([\s\S]*)<\/script>/.exec(
      blocDuTri(page)
    )
    document.body.innerHTML = html
    new Function(script)()
  }
  beforeEach(() => {
    localStorage.clear()
    saisie = vi.fn()
    window.autowin = { remplirSaisie: saisie }
    ouvrir()
  })

  it('trie, change un avis, et rend un message que --noter relit', () => {
    $('tr-oui').click()
    $('tr-non').click()
    $('tr-refuses').querySelector('button').click()
    $('tr-oui').click()
    $('tr-non').click()
    $('tr-envoyer').click()
    const message = saisie.mock.calls[0][0]
    expect(message).toBe('Tri « Bêtes » — GARDÉS (2) : Ours ; Loup — REFUSÉS (1) : Lynx')
    expect(lireMessage(message)).toEqual({ gardes: ['Ours', 'Loup'], refuses: ['Lynx'] })
  })
  it('une miniature remet sa carte en grand sans changer son avis, puis la file reprend', () => {
    const enGrand = () => document.querySelector('.tr-carte:not(.part) .tr-nom')?.textContent
    $('tr-oui').click()
    $('tr-gardes').querySelector('button').click()
    expect(enGrand()).toBe('Ours')
    expect($('tr-gardes-n').textContent).toBe('1')
    expect($('tr-oui').getAttribute('aria-pressed')).toBe('true')
    $('tr-retour').click()
    expect(enGrand()).toBe('Loup')
    expect($('tr-gardes-n').textContent).toBe('1')
    $('tr-gardes').querySelector('button').click()
    $('tr-non').click()
    expect($('tr-refuses').textContent).toContain('Ours')
    expect(enGrand()).toBe('Loup')
    $('tr-retour').click()
    expect($('tr-gardes').textContent).toContain('Ours')
  })
  it('tout trié, une miniature se rejuge encore', () => {
    for (let n = 0; n < 3; n++) $('tr-oui').click()
    expect($('tr-oui').disabled).toBe(true)
    $('tr-gardes').querySelectorAll('button')[2].click()
    $('tr-non').click()
    expect($('tr-refuses').textContent).toContain('Lynx')
  })
  it('une remarque suit sa carte, gardée ou refusée, jusque dans la liste', () => {
    const remarquer = (texte) => {
      $('tr-remarque').value = texte
      $('tr-remarque').dispatchEvent(new Event('input'))
    }
    remarquer('plus petit ;  la 3')
    $('tr-oui').click()
    expect($('tr-remarque').value).toBe('')
    remarquer('trop méchant')
    // Les flèches déplacent le curseur dans le champ : elles ne trient pas.
    $('tr-remarque').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })
    )
    expect($('tr-compte').textContent).toBe('1 / 3')
    $('tr-non').click()
    ouvrir()
    $('tr-refuses').querySelector('button').click()
    expect($('tr-remarque').value).toBe('trop méchant')
    $('tr-envoyer').click()
    const message = saisie.mock.calls[0][0]
    // L'app remet le message d'une page sur UNE ligne (page-interactive.ts) : aucun saut de ligne.
    expect(message).not.toContain('\n')
    expect(message).toMatch(
      / — Remarque « Ours » : plus petit ; la 3 — Remarque « Loup » : trop méchant$/
    )
    const { liste } = noterTri(vide, spec, message, '2026-12-28')
    expect(liste.gardes[0].remarque).toBe('plus petit ; la 3')
    expect(liste.refuses[0].remarque).toBe('trop méchant')
  })
  it('un tri au plus long, toutes remarques écrites, tient dans la saisie de l’app', () => {
    const cartes = Array.from({ length: CARTES_MAX }, (_, i) => carte(String(i).padEnd(60, 'x')))
    expect(longueurRemarque(cartes)).toBeGreaterThan(0)
    ouvrir({ titre: 'Bêtes', cartes })
    for (let n = 0; n < CARTES_MAX; n++) {
      $('tr-remarque').value = 'y'.repeat(longueurRemarque(cartes))
      $('tr-remarque').dispatchEvent(new Event('input'))
      $('tr-oui').click()
    }
    $('tr-envoyer').click()
    expect(saisie.mock.calls[0][0].length).toBeLessThanOrEqual(MAX_TEXTE_SAISIE)
  })
  it('le bloc se borne à la hauteur visible du fil, sans pile à hauteur fixe', () => {
    const page = blocDuTri(spec)
    expect(page).toContain(`var(${VARIABLE_HAUTEUR_DU_FIL},`)
    expect(page).not.toMatch(/\.tr-pile\{[^}]*height:/)
  })
  it('une maquette plus haute que sa carte est réduite en entier, et suit la taille du cadre', () => {
    const maquette = document.querySelector('#tr-carte .tr-maquette')
    const mesures = { clientHeight: 200, scrollHeight: 400, clientWidth: 300, scrollWidth: 300 }
    for (const [cle, value] of Object.entries(mesures))
      Object.defineProperty(maquette, cle, { configurable: true, value })
    window.dispatchEvent(new Event('resize'))
    expect(maquette.style.transform).toBe('scale(0.5)')
    Object.defineProperty(maquette, 'clientHeight', { configurable: true, value: 400 })
    window.dispatchEvent(new Event('resize'))
    expect(maquette.style.transform).toBe('')
  })
  it('annuler remet la carte, et le tri survit à une réouverture', () => {
    $('tr-oui').click()
    $('tr-oui').click()
    $('tr-retour').click()
    ouvrir()
    expect($('tr-compte').textContent).toBe('1 / 3')
    expect(document.querySelector('.tr-nom').textContent).toBe('Loup')
    $('tr-envoyer').click()
    expect(saisie.mock.calls[0][0]).toContain('PAS VUS (2) : Loup ; Lynx')
  })
})

describe('la liste gardée entre les fournées', () => {
  const noter = (liste, message) => noterTri(liste, spec, message, '2026-12-28')
  it('cumule, et laisse changer de camp', () => {
    const un = noter(vide, 'GARDÉS (1) : Ours — REFUSÉS (1) : Loup — PAS VUS (1) : Lynx').liste
    expect(un.gardes.map((c) => c.nom)).toEqual(['Ours'])
    const deux = noter(un, 'GARDÉS (1) : Loup — REFUSÉS (0) : aucun').liste
    expect(deux.gardes.map((c) => c.nom)).toEqual(['Ours', 'Loup'])
    expect(deux.refuses).toEqual([])
  })
  it('lit le tri quand un commentaire le suit à la ligne', () => {
    const message = 'GARDÉS (1) : Ours — REFUSÉS (2) : Loup ; Lynx\nOurs refais ses pattes'
    expect(lireMessage(message)).toEqual({ gardes: ['Ours'], refuses: ['Loup', 'Lynx'] })
  })
  it('refuse un nom inconnu ou un message abîmé, sans toucher à la liste', () => {
    for (const message of ['GARDÉS (1) : Chat — REFUSÉS (0) : aucun', 'GARDÉS (2) : Ours', 'ok']) {
      const r = noter(vide, message)
      expect(r.erreurs).toHaveLength(1)
      expect(r.liste).toBe(vide)
    }
  })
})
