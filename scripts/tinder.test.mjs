// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { blocDuTri, lireMessage, noterTri, verifierCartes } from './tinder.mjs'

const carte = (nom) => ({ nom, resume: `${nom} en bref`, html: `<p>${nom}</p>` })
const spec = { titre: 'Bêtes', cartes: ['Ours', 'Loup', 'Lynx'].map(carte) }
const vide = { gardes: [], refuses: [] }

describe('cartes contrôlées avant de montrer', () => {
  it('accepte une fournée saine', () => expect(verifierCartes(spec)).toEqual([]))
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
  const ouvrir = () => {
    const [, html, script] = /interactif\n([\s\S]*)<script>([\s\S]*)<\/script>/.exec(
      blocDuTri(spec)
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
