import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { lireLaFiche } from '../../shared/fiche-projet'
import { demandesDuFil, type MessageStockePourLaCarte } from './carte-des-besoins'
import {
  controlesConstates,
  etatDuProjet,
  lireLaRecette,
  messageDeLaRecette,
  NATURES_DE_DEFAUT,
  noterLEssaiDeLUtilisateur,
  recetteDue,
  recevoirLaRecette,
  RECETTES_MAX,
  remiseFinale,
  SUIVI_VIERGE,
  vientDeLaRecette,
  type RecetteRecue,
  type SuiviDeLaRecette
} from './recette-du-projet'

const FICHE = `# Mes recettes

## Pour qui

Ma famille

## L’usage

Retrouver une recette en cuisine.

## Exclu

Pas de comptes.

## Réussi quand

- R1 : J'ajoute une recette → elle est dans la liste
- R2 : Je cherche « tarte » → seules les tartes restent
- R3 : Je pose le téléphone sur le plan → je lis sans me pencher

## Pour l’essayer

Démarrage : npm start
Adresse : http://localhost:4000
`

const capture = { kind: 'action', name: 'navigateur_capture', ok: true, data: { ok: true } }
const commande = (command: string, exitCode: number): unknown => ({
  kind: 'action',
  name: 'verify',
  ok: true,
  data: { command, exitCode, ok: exitCode === 0 }
})

/** Le fil d'une recette, tel que l'app le range. */
const filDe = (
  rapport: unknown,
  controles: unknown[] = [],
  extra: Record<string, unknown> = {}
): MessageStockePourLaCarte[] => [
  { role: 'user', content: 'Essaie', ts: 1 },
  {
    role: 'assistant',
    content: '',
    status: 'completed',
    ts: 2,
    turnId: 't1',
    parts: [
      ...controles,
      { kind: 'text', text: `Vu.\n\n\`\`\`json\n${JSON.stringify(rapport)}\n\`\`\`` }
    ],
    ...extra
  } as unknown as MessageStockePourLaCarte
]

const recevoir = (
  rapport: unknown,
  controles: unknown[] = [],
  avant: { texte?: string; suivi?: SuiviDeLaRecette } = {},
  constructeurs: string[] = ['conv-1']
): RecetteRecue =>
  recevoirLaRecette({
    texte: avant.texte ?? FICHE,
    suivi: avant.suivi ?? SUIVI_VIERGE,
    fil: 'conv-2',
    messages: filDe(rapport, controles),
    constructeurs,
    le: '2027-01-02'
  })

const tenue = (id: string, controle: object = { capture: true }): object => ({
  id,
  resultat: 'tenue',
  geste: 'je le fais',
  vu: 'c’est là',
  ...controle
})
const ecart = (id: string, vu = 'la liste reste vide'): object => ({
  id,
  resultat: 'ecart',
  geste: 'j’ajoute « Tarte » et j’enregistre',
  vu
})
const aEssayer = (id: string): object => ({
  id,
  resultat: 'a-essayer',
  geste: 'pose ton téléphone dans la cuisine',
  vu: 'je n’ai pas de téléphone'
})
const etat = (r: RecetteRecue): string => etatDuProjet(lireLaFiche(r.fiche), r.suivi).etat

describe('une preuve ne compte que si l’app a vu le contrôle', () => {
  it('refuse une promesse dite tenue sans contrôle, sans inventer une réparation', () => {
    const r = recevoir({ promesses: [tenue('R1', {}), tenue('R2'), aEssayer('R3')] })
    expect(r.refusees.map((x) => x.id)).toEqual(['R1', 'R2'])
    expect(r.suivi.promesses.R1.etat).toBe('ratee')
    expect(r.quetes).toEqual([])
    expect(r.fiche).not.toContain('(prouvé)')
    expect(etat(r)).toBe('a-essayer')
  })

  it('accepte la même quand l’app a vu la capture, et l’écrit dans la fiche', () => {
    const r = recevoir({ promesses: [tenue('R1')] }, [capture])
    expect(r.refusees).toEqual([])
    expect(r.fiche).toContain(
      "- R1 (prouvé) : J'ajoute une recette → elle est dans la liste — preuve : capture, 2027-01-02"
    )
  })

  it('une capture ne montre qu’une promesse', () => {
    const r = recevoir({ promesses: [tenue('R1'), tenue('R2')] }, [capture])
    expect(r.suivi.promesses.R1.etat).toBe('prouvee')
    expect(r.refusees.map((x) => x.id)).toEqual(['R2'])
  })

  it('une capture en échec ne compte pas', () => {
    expect(
      recevoir({ promesses: [tenue('R1')] }, [{ ...capture, ok: false }]).refusees
    ).toHaveLength(1)
  })

  it('une commande compte selon sa DERNIÈRE issue', () => {
    const t = { commande: 'node --test r1.test.mjs' }
    const avec = (...codes: number[]): string =>
      recevoir(
        { promesses: [tenue('R1', t)] },
        codes.map((c) => commande(t.commande, c))
      ).suivi.promesses.R1.etat
    expect(avec(0)).toBe('prouvee')
    expect(avec(1, 0)).toBe('prouvee')
    expect(avec(0, 1)).toBe('ratee')
  })

  it('reconnaît la commande que l’app a nettoyée et précédée de son dossier, pas une autre', () => {
    const essai = (citee: string, changementDeDossier?: string): string =>
      recevoirLaRecette({
        texte: FICHE,
        suivi: SUIVI_VIERGE,
        fil: 'conv-2',
        messages: filDe({ promesses: [tenue('R1', { commande: citee })] }, [], {
          testsDuTerminal: [
            {
              commande: 'node --test r1.test.mjs',
              codeDeSortie: 0,
              ...(changementDeDossier ? { changementDeDossier } : {})
            }
          ]
        }),
        constructeurs: [],
        le: '2027-01-02'
      }).suivi.promesses.R1.etat
    expect(essai('timeout 60 node --test r1.test.mjs 2>&1')).toBe('prouvee')
    expect(essai('node --test r1.test.mjs', 'cd C:/tmp/essai')).toBe('prouvee')
    expect(essai('cd C:/tmp/essai && node --test r1.test.mjs', 'cd C:/tmp/essai')).toBe('prouvee')
    expect(essai('cd C:/autre && node --test r1.test.mjs', 'cd C:/tmp/essai')).toBe('ratee')
    expect(essai('node --test r2.test.mjs')).toBe('ratee')
  })

  it('la fiche garde la commande, pas le dossier temporaire du poste', () => {
    const r = recevoir({ promesses: [tenue('R1', { commande: 'node --test r1.test.mjs' })] }, [
      commande('cd C:/Users/moi/Temp/x && node --test r1.test.mjs', 0)
    ])
    expect(r.suivi.promesses.R1.preuve).toBe('node --test r1.test.mjs → code 0, 2027-01-02')
  })

  it('le « prouvé » de la carte ne suffit pas : un fil qui n’a rien contrôlé le reçoit aussi', () => {
    const fil = filDe({ promesses: [tenue('R1')] }, [], { fichiersEcrits: [] })
    expect(demandesDuFil({ id: 'c', title: 't', messages: fil })[0].statut).toBe('prouve')
    expect(controlesConstates(fil)).toEqual({ commandes: [], captures: 0 })
  })

  it('un « prouvé » écrit à la main dans la fiche ne finit pas le projet', () => {
    const texte = FICHE.replace(/- (R\d) : (.*)/g, '- $1 (prouvé) : $2 — preuve : promis juré')
    expect(lireLaFiche(texte).promesses.every((p) => p.etat === 'prouve')).toBe(true)
    expect(recetteDue(lireLaFiche(texte), SUIVI_VIERGE, false)).toBe(true)
  })

  it('le fil qui a construit ne se prouve pas lui-même', () => {
    const r = recevoir({ promesses: [tenue('R1')] }, [capture], {}, ['conv-2'])
    expect(r.suivi.promesses.R1).toMatchObject({ etat: 'ratee' })
    expect(r.suivi.promesses.R1.tentatives[0]).toContain('le fil qui a construit')
  })
})

describe('un écart devient une réparation', () => {
  it('porte les champs d’une quête, le geste et ce qui a été vu', () => {
    const [quete, ...reste] = recevoir({ promesses: [ecart('R1')] }, [
      commande('npm test', 1)
    ]).quetes
    expect(reste).toEqual([])
    expect(quete).toMatchObject({ id: 'recette-1-r1', moment: 'coeur', effort: 'moyen' })
    expect(quete.titre.length).toBeLessThanOrEqual(60)
    expect(quete.pourquoi).toContain('la liste reste vide')
    expect(quete.etapes[0]).toContain('j’ajoute « Tarte »')
    expect(quete.etapes.at(-1)).toContain('elle est dans la liste')
    expect(quete.etapes.length).toBeLessThanOrEqual(4)
  })

  it('un défaut aussi, au moment qui le concerne', () => {
    const r = recevoir({
      promesses: [],
      defauts: [
        { nature: 'demarrage', titre: 'Il faut un geste non écrit', vu: 'Cannot find module' },
        { nature: 'code', titre: 'Un calcul est écrit deux fois', vu: 'le total' }
      ]
    })
    expect(r.quetes.map((q) => q.moment)).toEqual(['bases', 'finition'])
    expect(r.quetes[0].etapes.join()).toContain('Pour l’essayer')
  })

  it('un démarrage écrit nulle part est vu même si la recette l’oublie', () => {
    const texte = FICHE.replace(/Démarrage[\s\S]*/, '')
    expect(recevoir({ promesses: [] }, [], { texte }).suivi.defauts).toMatchObject([
      { nature: 'demarrage' }
    ])
  })

  it('un secret cité n’arrive ni dans la quête ni dans la fiche', () => {
    const cle = 'sk-ant-api03-' + 'a1B2c3D4e5F6g7H8i9J0'.repeat(4)
    const r = recevoir({
      promesses: [ecart('R1', `la clé ${cle} s’affiche`)],
      defauts: [{ nature: 'secret', titre: 'Une clé en clair', vu: cle }]
    })
    expect(JSON.stringify(r)).not.toContain(cle)
  })

  it('une promesse tenue qui ne l’est plus se rouvre ; non citée, elle reste tenue', () => {
    const un = recevoir({ promesses: [tenue('R1'), tenue('R2')] }, [capture, capture])
    const deux = recevoir({ promesses: [ecart('R2')] }, [], { texte: un.fiche, suivi: un.suivi })
    expect(deux.suivi.promesses.R1.etat).toBe('prouvee')
    expect(deux.suivi.promesses.R2.etat).toBe('ratee')
    expect(deux.fiche).toContain('- R2 (à faire) : ')
  })
})

describe('pas de boucle sans fin', () => {
  it('deux échecs de suite : remise à l’utilisateur avec ce qui a été tenté', () => {
    const un = recevoir({ promesses: [ecart('R1'), tenue('R2'), aEssayer('R3')] }, [capture])
    expect(un.remises).toEqual([])
    const deux = recevoir({ promesses: [ecart('R1', 'une erreur s’affiche')] }, [], {
      texte: un.fiche,
      suivi: un.suivi
    })
    expect(deux.quetes).toEqual([])
    expect(deux.remises).toEqual([
      {
        id: 'R1',
        texte: "J'ajoute une recette → elle est dans la liste",
        tentatives: [
          expect.stringContaining('la liste reste vide'),
          expect.stringContaining('une erreur s’affiche')
        ]
      }
    ])
    expect(etat(deux)).toBe('a-toi')
    expect(recetteDue(lireLaFiche(deux.fiche), deux.suivi, false)).toBe(false)
    expect(remiseFinale(lireLaFiche(deux.fiche), deux.suivi)).toContain('une erreur s’affiche')
  })

  it('réussie entre les deux, le compte repart de zéro', () => {
    let r = recevoir({ promesses: [ecart('R1')] })
    r = recevoir({ promesses: [tenue('R1')] }, [capture], { texte: r.fiche, suivi: r.suivi })
    r = recevoir({ promesses: [ecart('R1')] }, [], { texte: r.fiche, suivi: r.suivi })
    expect(r.quetes.map((q) => q.id)).toEqual(['recette-3-r1'])
  })

  it('un défaut revu après réparation est rendu ; corrigé, il disparaît', () => {
    const d = {
      nature: 'robustesse',
      titre: 'Un double clic crée deux recettes',
      vu: 'deux lignes'
    }
    const un = recevoir({ promesses: [], defauts: [d] })
    const avant = { texte: un.fiche, suivi: un.suivi }
    const revu = recevoir({ promesses: [], defauts: [d] }, [], avant)
    expect(revu.suivi.defauts).toMatchObject([{ id: 'D1-1', remis: true }])
    expect(revu.remises.map((r) => r.id)).toContain('D1-1')
    expect(revu.quetes).toEqual([])
    expect(recevoir({ promesses: [], corriges: ['D1-1'] }, [], avant).suivi.defauts).toEqual([])
  })

  it('des recettes sans rapport, ou des défauts qui se relaient, s’arrêtent', () => {
    const jouer = (rapport: (i: number) => unknown): number => {
      let r = recevoir(rapport(0), [capture, capture, capture])
      let tours = 1
      while (etat(r) === 'a-essayer' && tours < 50) {
        r = recevoir(rapport(tours), [capture, capture, capture], {
          texte: r.fiche,
          suivi: r.suivi
        })
        tours++
      }
      return tours
    }
    expect(jouer(() => 'rien')).toBe(2)
    expect(
      jouer((i) => ({
        promesses: ['R1', 'R2', 'R3'].map((id) => tenue(id)),
        defauts: [{ nature: 'code', titre: `Défaut ${i}`, vu: 'x' }],
        corriges: [`D${i}-1`]
      }))
    ).toBe(RECETTES_MAX)
  })
})

describe('fini', () => {
  const toutes = recevoir(
    {
      promesses: [tenue('R1'), tenue('R2', { commande: 'node --test r2.test.mjs' }), aEssayer('R3')]
    },
    [capture, commande('node --test r2.test.mjs', 0)]
  )
  const fiche = lireLaFiche(toutes.fiche)
  const essayer = (
    marche: boolean,
    vu?: string
  ): NonNullable<ReturnType<typeof noterLEssaiDeLUtilisateur>> =>
    noterLEssaiDeLUtilisateur({
      texte: toutes.fiche,
      suivi: toutes.suivi,
      id: 'R3',
      marche,
      ...(vu ? { vu } : {}),
      le: '2027-01-03'
    })!

  it('tout prouvé par l’app : fini', () => {
    const r = recevoir({ promesses: ['R1', 'R2', 'R3'].map((id) => tenue(id)) }, [
      capture,
      capture,
      capture
    ])
    expect(etat(r)).toBe('fini')
    expect(recetteDue(lireLaFiche(r.fiche), r.suivi, false)).toBe(false)
  })

  it('pas fini tant que l’utilisateur n’a pas essayé sa part, fini quand il dit oui', () => {
    expect(etatDuProjet(fiche, toutes.suivi).etat).toBe('a-toi')
    const oui = essayer(true)
    expect(etatDuProjet(lireLaFiche(oui.fiche), oui.suivi).etat).toBe('fini')
    expect(oui.fiche).toContain('preuve : essayé par toi, 2027-01-03')
  })

  it('son non ouvre une réparation avec ses mots', () => {
    const non = essayer(false, 'c’est écrit trop petit')
    expect(non.quetes[0].pourquoi).toContain('c’est écrit trop petit')
    expect(recetteDue(lireLaFiche(non.fiche), non.suivi, false)).toBe(true)
  })

  it('une promesse réécrite ou ajoutée est à essayer', () => {
    const neuve = lireLaFiche(toutes.fiche.replace('elle est dans la liste', 'elle est en tête'))
    expect(etatDuProjet(neuve, toutes.suivi).aEssayer.map((p) => p.id)).toEqual(['R1'])
  })

  it('aucune recette sans promesse, ni quand il reste à construire', () => {
    expect(recetteDue(lireLaFiche('# Vide'), SUIVI_VIERGE, false)).toBe(false)
    expect(recetteDue(lireLaFiche(FICHE), SUIVI_VIERGE, true)).toBe(false)
    expect(recetteDue(lireLaFiche(FICHE), SUIVI_VIERGE, false)).toBe(true)
  })

  it('la remise dit ce qu’il fait, comment l’ouvrir, quoi essayer et ce qui est exclu', () => {
    expect(remiseFinale(lireLaFiche(FICHE), SUIVI_VIERGE)).toBeUndefined()
    expect(remiseFinale(fiche, toutes.suivi)).toBe(
      [
        '**Mes recettes n’attend plus que toi.**',
        '',
        '- Ce qu’il fait : Retrouver une recette en cuisine.',
        '- Pour l’ouvrir : lance `npm start`, puis ouvre http://localhost:4000.',
        '- À essayer toi-même :',
        '  - R3 : Je pose le téléphone sur le plan → je lis sans me pencher (pose ton téléphone dans la cuisine ; je n’ai pas de téléphone).',
        '- Exclu : Pas de comptes.'
      ].join('\n')
    )
    const oui = essayer(true)
    expect(remiseFinale(lireLaFiche(oui.fiche), oui.suivi)).toMatch(
      /est fini\.[\s\S]*À essayer toi-même : rien\./
    )
  })
})

describe('le message et la méthode', () => {
  it('donne les promesses dues, l’essai raté d’avant et le chemin de la méthode', () => {
    const r = recevoir({
      promesses: [ecart('R1')],
      defauts: [{ nature: 'code', titre: 'Un reste', vu: 'x' }]
    })
    const message = messageDeLaRecette(lireLaFiche(r.fiche), r.suivi, 'C:/a/recette.md')
    expect(message).toContain('C:/a/recette.md')
    expect(message).toMatch(/- R1 : .*la dernière fois : .*la liste reste vide/)
    expect(message).toContain('- D1-1 : Un reste. x')
    expect(vientDeLaRecette(message)).toBe(true)
    expect(vientDeLaRecette('Essaie ce projet')).toBe(false)
  })

  it('l’exemple de la méthode se lit, et nomme les mêmes défauts que le code', () => {
    const methode = readFileSync('skills/quetes/references/recette.md', 'utf8')
    const rapport = lireLaRecette(methode)
    expect(rapport?.promesses.map((p) => p.resultat)).toEqual([
      'tenue',
      'tenue',
      'ecart',
      'a-essayer'
    ])
    for (const nature of NATURES_DE_DEFAUT) expect(methode).toContain(`\`${nature}\``)
  })
})
