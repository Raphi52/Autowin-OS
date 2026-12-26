import { describe, expect, it } from 'vitest'
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'

// Exercer le chemin que /draft utilise avant de remettre le fichier au chat.
const generer = (spec) => {
  const dossier = mkdtempSync(join(tmpdir(), 'draft-diversite-'))
  const source = join(dossier, 'essai.json')
  writeFileSync(source, JSON.stringify(spec))
  const res = spawnSync(process.execPath, ['scripts/draft-carrousel.mjs', source], {
    encoding: 'utf8'
  })
  return {
    code: res.status,
    ecrit: existsSync(join(dossier, 'essai.md')),
    ...JSON.parse(res.stdout)
  }
}

// Le même balisage permet bien six agencements : de 1 à 6 colonnes.
const six = () => ({
  titre: 'Choisir une destination',
  css: '.trajets{display:grid}.trajets button{height:42px}',
  propositions: ['Liste', 'Duo', 'Triptyque', 'Quartiers', 'Éventail', 'Bande'].map((nom, i) => ({
    nom,
    visuel: nom,
    fonctionnement: ['Filtrer', 'Comparer', 'Trier', 'Épingler', 'Déplier', 'Faire défiler'][i],
    css: `.vue${i}{grid-template-columns:repeat(${i + 1},1fr)}`,
    html: `<div class="trajets vue${i}">${'<button>Trajet</button>'.repeat(6)}</div>`
  }))
})

describe('/draft — diversité avant écriture du carrousel', () => {
  it('refuse six habillages du même écran malgré des intitulés et des classes uniques', () => {
    const spec = six()
    spec.propositions.forEach((p, i) => {
      p.css = `.vue${i}{background:hsl(${60 * i} 80% 50%);padding:${i}px}`
    })
    const r = generer(spec)
    expect(r).toMatchObject({ code: 2, ecrit: false })
    expect(r.paires).toHaveLength(15)
  })

  it('ne confond pas deux séries parce qu’elles partagent la grille, mais repère leurs copies', () => {
    const spec = six()
    const noms = ['Accueil', 'Profil', 'Alertes', 'Réglages']
    const icones = (forme) =>
      noms.map((nom) => ({ nom, html: `<svg width="40" height="40"><${forme}/></svg>` }))
    spec.propositions.forEach((p, i) => {
      delete p.html
      p.collection = icones(`circle cx="20" cy="20" r="${i + 5}"`)
    })
    expect(generer(spec)).toMatchObject({ code: 0, ecrit: true })
    spec.propositions[4].collection = spec.propositions[1].collection
    delete spec.propositions[4].css
    delete spec.propositions[1].css
    expect(generer(spec).erreurs).toEqual(['Propositions 2 et 5 : maquettes identiques.'])
  })

  it('repère aussi un doublon isolé loin de la première proposition', () => {
    const spec = six()
    spec.propositions[5].css = '.vue5{grid-template-columns:repeat(3,1fr)}'
    expect(generer(spec)).toMatchObject({ code: 2, paires: [{ propositions: [3, 6] }] })
  })

  it('une rangée de petits indicateurs différents ne masque pas la copie du contenu principal', () => {
    const spec = six()
    spec.propositions.forEach((p, i) => {
      p.css = `.vue${i}{display:flex;flex-direction:column}`
      p.html += `<footer style="text-align:${i % 2 ? 'right' : 'left'}">${'<i>•</i>'.repeat(12)}</footer>`
    })
    expect(generer(spec)).toMatchObject({ code: 2, ecrit: false })
  })

  it('refuse une majorité de vues recopiées même si la première varie', () => {
    const spec = six()
    spec.css +=
      '.secondaire{display:none}.dk-etat-a .trajets,.dk-etat-b .trajets{display:none}' +
      '.dk-etat-a .secondaire,.dk-etat-b .secondaire{display:block}'
    for (const p of spec.propositions) {
      p.etats = ['a', 'b']
      p.html += '<div class="secondaire"><h2>Choix</h2><button>Réserver</button></div>'
    }
    expect(generer(spec)).toMatchObject({
      code: 2,
      paires: expect.arrayContaining([expect.objectContaining({ etats: ['a', 'b'] })])
    })
  })

  it('laisse passer six compositions distinctes faites des mêmes composants', () => {
    expect(generer(six())).toMatchObject({ code: 0, ecrit: true })
  })

  it('refuse six premières vues identiques même si les différences arrivent au clic', () => {
    const spec = six()
    spec.css +=
      '.accueil{display:flex}.trajets{display:none}.dk-etat-suite .accueil{display:none}.dk-etat-suite .trajets{display:grid}'
    for (const p of spec.propositions) {
      p.etats = ['suite']
      p.html = '<div class="accueil"><h2>Départs</h2><button>Ouvrir</button></div>' + p.html
    }
    expect(generer(spec)).toMatchObject({ code: 2, ecrit: false })
  })

  it('accepte un état secondaire commun à six propositions différentes', () => {
    const spec = six()
    spec.css +=
      '.aide{display:none}.dk-etat-aide .trajets{display:none}.dk-etat-aide .aide{display:block}'
    for (const p of spec.propositions) {
      p.etats = ['aide']
      p.html += '<p class="aide">Comment choisir son trajet</p>'
    }
    expect(generer(spec)).toMatchObject({ code: 0, ecrit: true })
  })

  it('garde la structure choisie lors d’un affinage explicite', () => {
    const spec = six()
    spec.affinage = 'Garder la liste et comparer les espacements'
    spec.propositions.forEach((p, i) => {
      p.css = `.vue${i}{gap:${4 * i}px}`
    })
    expect(generer(spec)).toMatchObject({ code: 0, ecrit: true })
  })

  it('un affinage ne peut pas faire passer deux maquettes identiques', () => {
    const spec = six()
    spec.affinage = 'Comparer les espacements de la liste'
    spec.propositions[1] = { ...spec.propositions[0], nom: 'Copie' }
    expect(generer(spec)).toMatchObject({ code: 2, ecrit: false })
  })

  it('ne compare pas les fiches à la place de la scène en volume', () => {
    const spec = six()
    spec.scene3d = 'autowin.surChoix(n => montrer(n))'
    for (const p of spec.propositions) p.css = ''
    expect(generer(spec)).toMatchObject({ code: 0, ecrit: true })
  })

  it('ne confond pas deux illustrations avec deux interfaces au même agencement', () => {
    const spec = six()
    spec.propositions.forEach((p, i) => {
      p.html = `<svg style="display:block;width:100%;height:100px"><circle cx="${i * 20}" cy="50" r="8"/></svg>`
    })
    expect(generer(spec)).toMatchObject({ code: 0, ecrit: true })
  })

  it('contrôle le carrousel statique aussi, même quand le mélange est désactivé', () => {
    const spec = six()
    spec.mixer = false
    for (const p of spec.propositions) p.css = ''
    expect(generer(spec)).toMatchObject({ code: 2, ecrit: false })
  })

  it('demande les deux axes en exploration et refuse un simple interrupteur d’affinage', () => {
    const spec = six()
    for (const p of spec.propositions) {
      delete p.visuel
      delete p.fonctionnement
    }
    expect(generer(spec)).toMatchObject({ code: 2, ecrit: false })
    expect(generer({ ...spec, affinage: true })).toMatchObject({ code: 2, ecrit: false })
  })

  it.each(['visuel', 'fonctionnement'])(
    'signale un %s recopié même si les positions changent',
    (axe) => {
      const spec = six()
      spec.propositions[4][axe] = '  ' + spec.propositions[1][axe].toUpperCase() + ' !'
      const r = generer(spec)
      expect(r).toMatchObject({ code: 2, ecrit: false })
      expect(r.erreurs.join(' ')).toContain(axe)
    }
  )
})
