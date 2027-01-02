import { describe, expect, it } from 'vitest'
import { lireLaFiche } from './fiche-projet'
import { composerLeGuide, MOMENTS_DU_GUIDE, type EtatDuChemin } from './guide-du-projet'

/** ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : une question cachée par un travail en cours, un « fini »
 * alors qu'une promesse n'est pas prouvée, une ligne pour un projet qui ne suit aucun chemin. */
const chemin = (surplus: Partial<EtatDuChemin> = {}): EtatDuChemin => ({
  cle: 'C:\\Recettes',
  quetes: [],
  finies: 0,
  enchaine: true,
  abouti: false,
  etude: 'faite',
  ...surplus
})
const fiche = (promesses: string, essai = ''): ReturnType<typeof lireLaFiche> =>
  lireLaFiche(`# Recettes\n\n## Réussi quand\n\n${promesses}\n\n## Pour l’essayer\n\n${essai}\n`)

describe('composerLeGuide', () => {
  it('sans chemin, ou sans étude ni quête : rien', () => {
    expect(composerLeGuide(null, undefined, 'conv-1')).toBeNull()
    expect(composerLeGuide(null, null, 'conv-1')).toBeNull()
    expect(composerLeGuide(null, chemin({ etude: 'jamais' }), 'conv-1')).toBeNull()
    expect(composerLeGuide(null, chemin({ etude: 'jamais', finies: 2 }), 'conv-1')).not.toBeNull()
  })

  it.each(MOMENTS_DU_GUIDE.map((moment, i) => [moment, i + 1] as const))(
    'le moment « %s » est le %i sur 6',
    (moment, rang) => {
      const guide = composerLeGuide(null, chemin({ quetes: [{ titre: 'Une quête', moment }] }), 'x')
      expect(guide).toMatchObject({ rang, total: 6, moment })
      expect(guide?.etapes.map((e) => e.etat)).toEqual(
        MOMENTS_DU_GUIDE.map((_, i) => (i + 1 < rang ? 'fait' : i + 1 === rang ? 'ici' : 'apres'))
      )
    }
  )

  it('qui a la main : Autowin travaille, attend une réponse, ou bute', () => {
    const avec = (etat: 'en-cours' | 'a-toi' | 'bloquee'): unknown =>
      composerLeGuide(
        null,
        chemin({ quetes: [{ titre: 'La page', moment: 'bases', suivi: { fil: 'conv-1', etat } }] }),
        'conv-1'
      )
    expect(avec('en-cours')).toMatchObject({ situation: 'travaille', main: 'rien' })
    expect(avec('a-toi')).toMatchObject({ situation: 'question', main: 'repondre' })
    expect(avec('bloquee')).toMatchObject({ situation: 'bloquee', main: 'debloquer' })
    expect(avec('a-toi')).not.toHaveProperty('autreFil')
  })

  it('une question passe devant un travail en cours, et nomme son fil', () => {
    expect(
      composerLeGuide(
        null,
        chemin({
          quetes: [
            { titre: 'A', moment: 'bases', suivi: { fil: 'conv-1', etat: 'en-cours' } },
            { titre: 'B', moment: 'coeur', suivi: { fil: 'conv-2', etat: 'a-toi' } }
          ]
        }),
        'conv-1'
      )
    ).toMatchObject({ sujet: 'B', rang: 3, main: 'repondre', autreFil: 'conv-2' })
  })

  it('une quête pas encore lancée part seule si le chemin s’enchaîne, sauf une idée en plus', () => {
    const quetes = [{ titre: 'A', moment: 'bases' as const }]
    expect(composerLeGuide(null, chemin({ quetes }), 'x')).toMatchObject({
      situation: 'va-lancer',
      main: 'rien'
    })
    expect(composerLeGuide(null, chemin({ quetes, enchaine: false }), 'x')).toMatchObject({
      situation: 'prete',
      main: 'quetes'
    })
    const enPlus = [{ titre: 'A', moment: 'depassement' as const }]
    expect(composerLeGuide(null, chemin({ quetes: enPlus }), 'x')?.main).toBe('quetes')
  })

  it('étude en cours ou ratée', () => {
    expect(composerLeGuide(null, chemin({ etude: 'en-cours' }), 'x')).toMatchObject({
      situation: 'etude',
      main: 'rien'
    })
    expect(composerLeGuide(null, chemin({ etude: 'echec' }), 'x')).toMatchObject({
      situation: 'etude-ratee',
      main: 'quetes'
    })
  })

  it('un chemin parcouru n’est pas un projet fini tant qu’une promesse reste sans preuve', () => {
    const fini = chemin({ abouti: true })
    const prouvee = "- R1 (prouvé) : J'ajoute une recette → elle est dans la liste — preuve : test"
    expect(composerLeGuide(fiche(prouvee), fini, 'x')?.situation).toBe('parcouru')
    expect(
      composerLeGuide(fiche(`${prouvee}\n- R2 : Je cherche → je trouve la tarte`), fini, 'x')
    ).toMatchObject({ situation: 'promesses-ouvertes', main: 'dire' })
    const aEssayer = `${prouvee}\n- R2 (à essayer par toi) : J'imprime → la feuille est lisible`
    expect(composerLeGuide(fiche(aEssayer), fini, 'x')).toMatchObject({
      situation: 'promesse-a-essayer',
      main: 'essayer',
      promesses: [
        { id: 'R1', etat: 'prouve' },
        { id: 'R2', etat: 'a-essayer' }
      ]
    })
  })

  it('se dit essayable dès que la fiche dit comment ouvrir le projet', () => {
    const essayable = (essai: string): boolean | undefined =>
      composerLeGuide(fiche('- R1 : A → B', essai), chemin(), 'x')?.essayable
    expect(essayable('_À préciser_')).toBe(false)
    expect(essayable('Démarrage : npm run dev')).toBe(true)
    expect(essayable('Fichier : index.html')).toBe(true)
  })
})
