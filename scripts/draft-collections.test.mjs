// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import {
  blocDuCarrousel,
  carrouselDraft,
  carrouselEnPage,
  verifierPropositions
} from './draft-carrousel.mjs'
import { COLLECTION_MAX, SCRIPT_COLLECTIONS } from './draft-collections.mjs'
import { chargerImages } from './draft-collections-images.mjs'
import { planche } from './draft-planche.mjs'

const serie = (nom, extra = {}) => ({
  nom,
  collection: ['Accueil', 'Réglages', 'Profil'].map((e) => ({
    nom: e,
    html: `<svg class="ic"><title>${nom} ${e}</title></svg>`
  })),
  ...extra
})
const simple = { nom: 'Seule', html: '<div class="ex">maquette</div>' }
const spec = (...propositions) => ({ titre: 'Essai', propositions })
const erreurs = (p) => verifierPropositions(spec(p, simple))

describe('proposition /draft qui est une collection', () => {
  it('sans collection, le carrousel ne change pas ; avec, il devient une page', () => {
    const avant = spec(simple, { ...simple, nom: 'Autre' })
    expect(carrouselDraft(avant)).not.toMatch(/dk-serie|dkc-pz/)
    expect(carrouselEnPage(avant)).toBe(false)
    expect(blocDuCarrousel(spec(serie('Trait'), simple))).toMatch(/^```html-interactif/)
  })

  it('montre chaque élément sous son nom, sur la fiche, la vignette et la planche', () => {
    const s = spec(serie('Trait', { colonnes: 3 }), simple)
    document.body.innerHTML = carrouselDraft(s)
    for (const zone of ['.dkc-s1', '.dkc-t1'])
      expect([...document.querySelectorAll(`${zone} .dk-pn`)].map((e) => e.textContent)).toEqual([
        'Accueil',
        'Réglages',
        'Profil'
      ])
    expect(planche(s, ['repos'])).toContain('Trait Profil')
  })

  it('refuse une collection inutilisable, en nommant l’élément fautif', () => {
    expect(erreurs(serie('A', { html: '<p>x</p>' }))[0]).toMatch(/pas les deux/)
    expect(erreurs({ nom: 'A', collection: [] })[0]).toMatch(/de 2 à/)
    const trop = Array.from({ length: COLLECTION_MAX + 1 }, (_, i) => ({ nom: `${i}`, html: 'x' }))
    expect(erreurs({ nom: 'A', collection: trop })[0]).toMatch(/de 2 à/)
    const un = { nom: 'x', html: 'x' }
    expect(erreurs({ nom: 'A', collection: [un, un] })[0]).toMatch(/deux éléments nommés/)
    expect(erreurs({ nom: 'A', collection: [un, { nom: 'y' }] })[0]).toMatch(/élément 2.*html/)
    expect(erreurs({ nom: 'A', collection: [un, { html: 'y' }] })[0]).toMatch(/élément 2.*nom/)
    expect(erreurs({ nom: 'A', collection: [un, { nom: 'y', html: '<input>' }] })[0]).toMatch(
      /<input>/
    )
    expect(erreurs(serie('A', { colonnes: 0 }))[0]).toMatch(/colonnes/)
    expect(erreurs({ ...simple, colonnes: 3 })[0]).toMatch(/sans « collection »/)
    expect(erreurs(serie('A'))).toEqual([])
  })
})

describe('gestes sur une collection', () => {
  let saisies
  const jouer = () => {
    document.body.innerHTML = carrouselDraft(spec(serie('Trait'), serie('Plein'), simple))
    new Function(SCRIPT_COLLECTIONS)()
  }
  const piece = (n, nom) => document.querySelector(`.dkc-s${n} [data-piece="${nom}"]`)
  const panneau = () => document.querySelector('.dkc-pz')

  beforeEach(() => {
    localStorage.clear()
    saisies = []
    window.autowin = { remplirSaisie: (t) => saisies.push(t) }
    jouer()
  })

  it('garde des éléments de deux propositions ; ce qui est écrit est ce qui part', () => {
    expect(panneau().hidden).toBe(true)
    piece(1, 'Profil').click()
    piece(1, 'Accueil').querySelector('.dkc-pg').click()
    piece(2, 'Réglages').click()
    const attendu =
      'Affiner avec les éléments : Accueil + Profil de la 1 · Trait ; Réglages de la 2 · Plein'
    expect(panneau().hidden).toBe(false)
    expect(panneau().querySelector('output').textContent).toBe(attendu)
    const [affiner, implementer, vider] = panneau().querySelectorAll('button')
    affiner.click()
    implementer.click()
    expect(saisies).toEqual([attendu, attendu.replace('Affiner avec', 'Implémenter')])
    vider.click()
    expect(panneau().hidden).toBe(true)
    expect(document.querySelector('.dkc-garde')).toBeNull()
  })

  it('porte les réglages de la proposition citée', () => {
    piece(1, 'Profil').click()
    document.querySelector('.dkc-s1').dataset.reglages = 'Trait 3 px'
    document.querySelector('.dkc-w').dispatchEvent(new Event('input'))
    expect(panneau().querySelector('output').textContent).toMatch(/ — la 1 : Trait 3 px$/)
  })

  it('montre un élément en grand, fait défiler la série, puis revient, sans rien garder', () => {
    piece(1, 'Profil').querySelector('.dkc-px').click()
    const barre = document.querySelector('.dkc-s1 .dkc-pf')
    expect(barre.textContent).toContain('3 / 3 · Profil')
    barre.querySelectorAll('button')[1].click()
    expect(barre.textContent).toContain('1 / 3 · Accueil')
    expect(document.querySelectorAll('.dkc-vu')).toHaveLength(1)
    barre.querySelectorAll('button')[2].click()
    expect(barre.hidden).toBe(true)
    expect(document.querySelector('.dkc-seul, .dkc-vu')).toBeNull()
    expect(panneau().hidden).toBe(true)
  })

  it('laisse les vignettes sans bouton et retrouve le choix après un démontage', () => {
    expect(document.querySelector('.dkc-film .dkc-pg')).toBeNull()
    piece(2, 'Accueil').click()
    jouer()
    expect(piece(2, 'Accueil').classList.contains('dkc-garde')).toBe(true)
  })
})

describe('images et objets 3D dans une collection', () => {
  const uri = (x) => `data:image/webp;base64,${x}`
  const objets = (extra = {}) => ({
    ...spec(
      {
        nom: 'Mat',
        collection: ['Cube', 'Cône'].map((nom) => ({ nom, scene3d: `scene.add(forme('${nom}'))` }))
      },
      simple
    ),
    ...extra
  })

  it('donne à chaque objet sa case et son code, jamais une scène commune', () => {
    const page = blocDuCarrousel(objets({ outils3d: 'const forme = (x) => x' }))
    document.body.innerHTML = page
    const rangs = (zone) =>
      [...document.querySelectorAll(`${zone} canvas`)].map((c) => c.dataset.ob)
    expect(rangs('.dkc-s1')).toEqual(['0', '1'])
    expect(rangs('.dkc-t1')).toEqual(['0', '1'])
    expect(document.querySelector('.dkc-3d')).toBeNull()
    expect(page.match(/scene\.add\(forme/g)).toHaveLength(2)
    expect(page.indexOf('const forme')).toBeLessThan(page.indexOf('scene.add(forme'))
    expect(verifierPropositions(objets({ scene3d: 'autowin.surChoix(f)' }))[0]).toMatch(
      /scène commune/
    )
  })

  it('un texte qui parle de 3D se contente des objets de la série', () => {
    expect(verifierPropositions(objets({ intro: 'Des modèles 3D' }))).toEqual([])
  })

  it('refuse un code 3D ou des outils inutilisables', () => {
    const avec = (e) =>
      erreurs({
        nom: 'A',
        collection: [
          { nom: 'x', html: 'x' },
          { nom: 'y', ...e }
        ]
      })
    expect(avec({ scene3d: 'scene.add(' })[0]).toMatch(/élément 2.*illisible/)
    expect(avec({ scene3d: 'x', html: 'x' })[0]).toMatch(/un seul de/)
    expect(avec({ image: 'photo.png' })[0]).toMatch(/pas encore embarquée/)
    expect(verifierPropositions({ ...spec(simple, simple), outils3d: 'let a' })[0]).toMatch(/aucun/)
  })

  it('n’embarque qu’une fois une image, vignette et autres propositions comprises', () => {
    const p = (nom) => ({
      nom,
      collection: [
        { nom: 'Mer', image: uri('AAAA') },
        { nom: 'Forêt', image: uri('BBBB') }
      ]
    })
    const page = blocDuCarrousel(spec(p('Une'), p('Deux')))
    expect(page.split(uri('AAAA'))).toHaveLength(2)
    expect(page.match(/class="dk-im dk-im1"/g)).toHaveLength(4)
  })

  it('nomme le fichier image introuvable avant de lancer quoi que ce soit', async () => {
    const s = spec({ nom: 'A', collection: [{ nom: 'Mer', image: 'absente.png' }] }, simple)
    const { erreurs } = await chargerImages(s, '.')
    expect(erreurs[0]).toMatch(/« Mer » : image introuvable.*absente\.png/)
  })
})
