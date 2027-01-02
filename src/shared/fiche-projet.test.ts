import { describe, expect, it } from 'vitest'
import {
  ajouterUneDecision,
  ajouterUnePromesse,
  changerUnePromesse,
  ficheInitiale,
  lireLaFiche,
  manquesPourConstruire,
  noterUnePreuve,
  promessesOuvertes,
  suitLeFormat
} from './fiche-projet'

const FICHE = `# Carnet de recettes

## L’idée

> un truc pour garder les recettes de mamie

## Pour qui

Ma famille, au téléphone.

## L’usage

On cherche une recette, on l'ouvre, on cuisine.

## Exclu

- Pas de compte

## Réussi quand

- R1 (à faire) : J'ajoute une recette → elle apparaît dans la liste
- R2 (prouvé) : Je cherche « tarte » → seules les tartes restent — preuve : npm test, code 0
- R3 (à essayer par toi) : J'ouvre le lien sur mon téléphone → la liste tient dans l'écran

## L’allure

Direction : carnet papier, tons crème
Image : maquettes/carnet.png

## Pour l’essayer

Démarrage : \`npm start\`
Adresse : http://localhost:3000

## Décisions

- 2027-01-02 — Recettes gardées sur le poste (choisi pour toi)
- 2027-01-03 — Pas de photos
`

/** Les lignes qui diffèrent, pour prouver que les autres n'ont pas bougé. */
const lignesChangees = (avant: string, apres: string): number[] => {
  const a = avant.split('\n')
  const b = apres.split('\n')
  expect(b).toHaveLength(a.length)
  return a.flatMap((ligne, i) => (ligne === b[i] ? [] : [i]))
}

describe('lireLaFiche', () => {
  it('lit toutes les sections', () => {
    const fiche = lireLaFiche(FICHE)
    expect(fiche).toMatchObject({
      nom: 'Carnet de recettes',
      idee: 'un truc pour garder les recettes de mamie',
      pourQui: 'Ma famille, au téléphone.',
      exclu: '- Pas de compte',
      allure: {
        direction: 'carnet papier, tons crème',
        image: 'maquettes/carnet.png',
        sansEcran: false
      },
      essai: { commande: 'npm start', adresse: 'http://localhost:3000', fichier: '' },
      decisions: [
        { date: '2027-01-02', choix: 'Recettes gardées sur le poste', choisiPourToi: true },
        { date: '2027-01-03', choix: 'Pas de photos', choisiPourToi: false }
      ],
      manque: []
    })
    expect(fiche.promesses.map((p) => [p.id, p.etat, p.preuve, p.observable])).toEqual([
      ['R1', 'a-faire', '', true],
      ['R2', 'prouve', 'npm test, code 0', true],
      ['R3', 'a-essayer', '', true]
    ])
    expect(manquesPourConstruire(fiche)).toEqual([])
    expect(promessesOuvertes(fiche).map((p) => p.id)).toEqual(['R1', 'R3'])
  })

  it('lit un fichier vide : tout manque', () => {
    for (const vide of ['', '\uFEFF', '\r\n  \n']) {
      const fiche = lireLaFiche(vide)
      expect(fiche.manque).toHaveLength(8)
      expect(manquesPourConstruire(fiche).map((m) => m.quoi)).toEqual([
        'pourQui',
        'usage',
        'exclu',
        'promesses'
      ])
    }
  })

  it('lit un PROJET.md écrit librement et dit ce qui manque', () => {
    const fiche = lireLaFiche(
      [
        '# Mon jeu',
        'Un jeu de cartes pour les trajets en train.',
        '',
        '**Pour qui :** mes neveux',
        '',
        '### Notes',
        'rien de sûr',
        '',
        '## 3. REUSSI QUAND',
        'Voilà ce que je veux :',
        '1. quand je pose une carte, le tas change',
        '2. [x] je gagne => un message le dit',
        '   en gros caractères',
        '* c’est beau',
        '',
        '## Pour l’essayer',
        '```bash',
        '# lancer',
        'npm run jeu',
        '```'
      ].join('\r\n')
    )
    expect(fiche.nom).toBe('Mon jeu')
    expect(fiche.idee).toBe('Un jeu de cartes pour les trajets en train.')
    expect(fiche.pourQui).toBe('mes neveux')
    expect(fiche.promesses.map((p) => [p.id, p.texte, p.etat, p.observable])).toEqual([
      ['R1', 'quand je pose une carte, le tas change', 'a-faire', true],
      // Cochée sans preuve : rien n'est prouvé.
      ['R2', 'je gagne => un message le dit en gros caractères', 'a-faire', true],
      ['R3', 'c’est beau', 'a-faire', false]
    ])
    expect(fiche.essai.commande).toBe('npm run jeu')
    expect(fiche.manque).toEqual(['usage', 'exclu', 'allure', 'decisions'])
  })

  it('ne plante ni ne traîne sur une ligne démesurée', () => {
    const long = ' '.repeat(30_000)
    const debut = Date.now()
    for (const ligne of [`- a${long}b → c`, `- R1 ${long}a`, `- ${'— '.repeat(15_000)}a`])
      expect(lireLaFiche(`## Réussi quand\n${ligne}`).promesses).toHaveLength(1)
    lireLaFiche(`# ${'# '.repeat(15_000)}a\n## L’allure\n${'x'.repeat(30_000)}`)
    expect(Date.now() - debut).toBeLessThan(2_000)
    const exotique = '## Réussi quand\n- a\u2028b\rc → d'
    expect(noterUnePreuve(exotique, 'R1', 'prouve', 'vu')).toBe(
      '## Réussi quand\n- R1 (prouvé) : a\u2028b\rc → d — preuve : vu'
    )
  })

  it('accepte un projet sans écran et un fichier à ouvrir', () => {
    const fiche = lireLaFiche('## L’allure\nSans écran\n## Pour l’essayer\nOuvre `index.html`')
    expect(fiche.allure.sansEcran).toBe(true)
    expect(fiche.essai).toEqual({ commande: '', adresse: '', fichier: 'index.html' })
  })
})

describe('ficheInitiale', () => {
  it('garde les mots de l’utilisateur, même s’ils ressemblent à des titres', () => {
    const fiche = lireLaFiche(ficheInitiale('un site\n\n## Exclu\nPour qui : moi', 'Idée'))
    expect(fiche.nom).toBe('Idée')
    expect(fiche.idee).toBe('un site\n\n## Exclu\nPour qui : moi')
    expect(fiche.manque).toHaveLength(7)
  })

  it('une idée vide reste à préciser', () => {
    expect(lireLaFiche(ficheInitiale('  ', '')).manque).toHaveLength(8)
  })
})

describe('manquesPourConstruire', () => {
  const avec = (promesse: string): string[] =>
    manquesPourConstruire(
      lireLaFiche(FICHE.replace('\n## L’allure', () => `- R4 : ${promesse}\n\n## L’allure`))
    ).map((m) => `${m.quoi} ${m.id}`)

  it.each([
    'c’est beau',
    'ça marche bien',
    'Le site est rapide et moderne',
    'J’ouvre le site → c’est joli',
    'Le joueur est content'
  ])('refuse la promesse vague « %s »', (promesse) => {
    expect(avec(promesse)).toEqual(['promesse-vague R4'])
  })

  it.each([
    'Je clique sur Imprimer → la feuille sort',
    'Quand je ferme puis rouvre, mes recettes sont là',
    'J’efface une recette et elle disparaît de la liste'
  ])('accepte la promesse observable « %s »', (promesse) => {
    expect(avec(promesse)).toEqual([])
  })

  it('deux promesses observables ne suffisent pas, trois oui', () => {
    const deux = lireLaFiche(FICHE.replace(/^- R3.*\n/m, ''))
    expect(manquesPourConstruire(deux).map((m) => m.quoi)).toEqual(['promesses'])
  })
})

describe('noterUnePreuve', () => {
  it('ne change que la ligne visée, à l’octet près', () => {
    const avant = `\uFEFF${FICHE}\n## À moi\n\n* du   texte\t  \n`.replace(/\n/g, '\r\n')
    const apres = noterUnePreuve(avant, 'R1', 'prouve', 'essai joué,\n$& 1 recette')!
    const ligne = "- R1 (à faire) : J'ajoute une recette → elle apparaît dans la liste"
    expect(apres).toBe(
      avant.replace(
        ligne,
        () =>
          "- R1 (prouvé) : J'ajoute une recette → elle apparaît dans la liste — preuve : essai joué, $& 1 recette"
      )
    )
    expect(promessesOuvertes(lireLaFiche(apres)).map((p) => p.id)).toEqual(['R3'])
  })

  it('remplace une preuve, et la retire quand la promesse se rouvre', () => {
    const remplacee = noterUnePreuve(FICHE, 'r2', 'prouve', 'capture.png')!
    expect(remplacee).toContain('restent — preuve : capture.png\n')
    const rouverte = noterUnePreuve(remplacee, 'R2', 'a-faire', '')!
    expect(rouverte).toContain(
      '- R2 (à faire) : Je cherche « tarte » → seules les tartes restent\n'
    )
  })

  it.each([
    ['- je clique → ça sort', '- R1 (prouvé) : je clique → ça sort — preuve : vu'],
    ['1. [ ] je clique → ça sort', '1. [x] R1 (prouvé) : je clique → ça sort — preuve : vu'],
    ['* **R1** : je clique → ça sort', '* **R1** (prouvé) : je clique → ça sort — preuve : vu'],
    ['- **R1 :** je clique → ça sort', '- **R1 :** (prouvé) je clique → ça sort — preuve : vu'],
    ['- (à faire) je clique → ça sort', '- R1 (prouvé) je clique → ça sort — preuve : vu'],
    ['R1. je clique → ça sort (à faire)', 'R1. je clique → ça sort (prouvé) — preuve : vu'],
    ['- je coche (à faire) → ça sort', '- R1 (prouvé) : je coche (à faire) → ça sort — preuve : vu']
  ])('respecte l’écriture à la main « %s »', (ligne, attendue) => {
    const avant = `## Réussi quand\n${ligne}\n- autre\n`
    const apres = noterUnePreuve(avant, 'R1', 'prouve', 'vu')!
    expect(apres).toBe(`## Réussi quand\n${attendue}\n- autre\n`)
    const [avantLue, apresLue] = [avant, apres].map((t) => lireLaFiche(t).promesses)
    expect(apresLue[0]).toEqual({ ...avantLue[0], etat: 'prouve', preuve: 'vu' })
    expect(apresLue[1]).toEqual(avantLue[1])
    // Notée deux fois : rien ne s'empile.
    expect(noterUnePreuve(apres, 'R1', 'prouve', 'vu')).toBe(apres)
  })

  it('un numéro en double désigne deux promesses distinctes', () => {
    const avant = '## Réussi quand\n- R1 : a → b\n- R1 : c → d\n'
    expect(lireLaFiche(avant).promesses.map((p) => p.id)).toEqual(['R1', 'R2'])
    const apres = noterUnePreuve(avant, 'R2', 'prouve', 'vu')!
    expect(lignesChangees(avant, apres)).toEqual([2])
    expect(apres).toContain('- R2 (prouvé) : c → d — preuve : vu')
  })

  it('ne note rien sans promesse ni sans preuve', () => {
    expect(noterUnePreuve(FICHE, 'R9', 'prouve', 'vu')).toBeUndefined()
    expect(noterUnePreuve(FICHE, 'R1', 'prouve', ' ')).toBeUndefined()
    expect(noterUnePreuve('', 'R1', 'a-faire', '')).toBeUndefined()
    expect(noterUnePreuve(FICHE, 'R1', 'a-essayer', '')).toContain('- R1 (à essayer par toi) :')
  })
})

describe('ce qui change en route', () => {
  const PROMESSE = 'Je touche « Imprimer » → la recette sort'

  it('ajoute une promesse et une décision sans toucher au reste, fins de ligne comprises', () => {
    for (const texte of [FICHE, FICHE.replace(/\n/g, '\r\n'), FICHE.trimEnd()]) {
      const ajoutee = ajouterUnePromesse(texte, PROMESSE)!
      expect(ajoutee.id).toBe('R4')
      const neuf = ajouterUneDecision(ajoutee.texte, '2027-01-04', 'Imprimer aussi')
      const apres = lireLaFiche(neuf)
      expect(apres.promesses.slice(0, 3)).toEqual(lireLaFiche(texte).promesses)
      expect(apres.promesses[3]).toMatchObject({ texte: PROMESSE, etat: 'a-faire' })
      expect(apres.decisions.at(-1)).toMatchObject({ date: '2027-01-04', choix: 'Imprimer aussi' })
      const restantes = neuf.split(/\r?\n/)
      for (const ligne of texte.split(/\r?\n/)) expect(restantes).toContain(ligne)
      if (texte.includes('\r\n')) expect(neuf).not.toMatch(/[^\r]\n/)
    }
  })

  it('remplace le « à préciser » d’une fiche neuve, et crée la section qui manque', () => {
    const neuve = ajouterUneDecision(ficheInitiale('x', 'X'), '2027-01-04', 'Sans compte')
    expect(lireLaFiche(neuve).decisions).toHaveLength(1)
    expect(neuve.match(/À préciser/g)).toHaveLength(6)
    expect(lireLaFiche(ajouterUneDecision('# X\n', '2027-01-04', 'Oui')).decisions).toHaveLength(1)
  })

  it('refuse une promesse déjà là, ou qui ne s’essaie pas', () => {
    expect(ajouterUnePromesse(FICHE, 'C’est beau')).toBeUndefined()
    const une = ajouterUnePromesse(FICHE, PROMESSE)!.texte
    expect(ajouterUnePromesse(une, PROMESSE.toUpperCase())).toBeUndefined()
  })

  it('réécrit une promesse, à refaire prouver, ou la retire ; jamais une inconnue', () => {
    const changee = changerUnePromesse(FICHE, 'R2', PROMESSE)!
    expect(lignesChangees(FICHE, changee)).toHaveLength(1)
    expect(lireLaFiche(changee).promesses[1]).toMatchObject({
      id: 'R2',
      texte: PROMESSE,
      etat: 'a-faire',
      preuve: ''
    })
    const retiree = lireLaFiche(changerUnePromesse(FICHE, 'R2', undefined)!)
    expect(retiree.promesses.map((p) => p.id)).toEqual(['R1', 'R3'])
    expect(changerUnePromesse(FICHE, 'R9', undefined)).toBeUndefined()
    expect(changerUnePromesse(FICHE, 'R2', 'mieux')).toBeUndefined()
  })

  it('reconnaît nos sections, pas un fichier qui n’a que le nom', () => {
    expect(suitLeFormat(FICHE)).toBe(true)
    expect(suitLeFormat(ficheInitiale('x', 'X'))).toBe(true)
    expect(suitLeFormat('# Mon projet\n\nPour qui : ma famille\n')).toBe(false)
  })
})
