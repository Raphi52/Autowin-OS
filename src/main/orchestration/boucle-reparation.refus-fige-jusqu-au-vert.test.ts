import { describe, expect, it } from 'vitest'
import {
  deciderDuPassage,
  reservesLivreesAuFrein,
  type EtatDeBoucleDeReparation
} from './boucle-reparation'
import { evaluateClosure } from '../gates/stopgate'
import { memesReservesMineures } from '../juge/memoire-juge'
import { dodDuVerdict, reservesMineuresAuFrein } from '../juge/objections-juge'

/**
 * 2026-11-05 : 202 passages build Opus, 364 $, le MÊME refus du contrôle final à chaque
 * passage, en mode « jusqu'au vert » (le mode de production). Choix utilisateur :
 * « le même refus revenu 3 fois de suite arrête la boucle, même en mode jusqu'au vert ».
 *
 * Ce test rejoue la BOUCLE telle que l'orchestrateur la mène (`orchestrator-parcours-sequentiel.ts` :
 * `deciderDuPassage` appelé après chaque refus, l'état reporté d'un passage au suivant), pas la seule
 * règle d'arrêt : le compteur que la boucle transmet est compté avant le refus courant, et un test
 * qui fournirait ce compteur à la main passerait à côté du décalage.
 *
 * Le refus est produit par `evaluateClosure` comme en production. Chemins neutralisés (garde de
 * séparation entreprise) : seuls comptent le motif et sa répétition.
 */
const CIBLE_NOMMEE_CONV_1618 =
  'Cible nommee dans la demande reellement modifiee : projet/src/infra/verrouillage/ombreverrou.cs, projet/src/application/commandes/traitercommandeservice.cs'

const REFUS_CONV_1618 = evaluateClosure({
  status: 'red',
  dod: [{ label: CIBLE_NOMMEE_CONV_1618, hasContent: true, checked: false }]
}).reasons

/** Joue la boucle jusqu'à l'arrêt : combien de refus le run a-t-il payés, et pourquoi s'arrête-t-il ? */
function jouerLaBoucle(refusDuPassage: (attempt: number) => readonly string[], max = 60) {
  let etat: EtatDeBoucleDeReparation = { motifsPrecedents: [], refusIdentiquesConsecutifs: 0 }
  for (let attempt = 0; attempt < max; attempt++) {
    const passage = deciderDuPassage({
      attempt,
      reparationsAccordees: 2,
      plafondDur: 24,
      motifsCourants: refusDuPassage(attempt),
      etat,
      jusquAuVert: true
    })
    if (passage.arret) return { refusPayes: attempt + 1, arret: passage.arret }
    etat = passage.etatSuivant
  }
  return { refusPayes: max, arret: undefined }
}

describe('jusqu au vert : le même refus 3 fois de suite arrête la boucle (conv-1618)', () => {
  it('le refus de conv-1618 est bien un refus mixte : échec relayé + promesse non tenue', () => {
    expect(REFUS_CONV_1618).toHaveLength(2)
    expect(REFUS_CONV_1618[1]).toContain(CIBLE_NOMMEE_CONV_1618)
  })

  it('le 3e refus identique d affilée arrête la boucle, et le motif le dit', () => {
    const { refusPayes, arret } = jouerLaBoucle(() => REFUS_CONV_1618)
    expect(refusPayes).toBe(3)
    expect(arret).toMatch(/même refus est revenu 3 fois de suite/)
  })

  it('jumeau : un refus qui CHANGE à chaque passage continue (le progrès reste sans plafond)', () => {
    // Le texte cité entre « » est neutralisé par `memeRefus` (reformulé d'un passage à l'autre) :
    // le changement doit porter HORS citation pour être un vrai changement de refus.
    const { refusPayes, arret } = jouerLaBoucle(
      (attempt) => [
        `Vérification en échec : la commande de contrôle a rendu le code ${attempt + 1} (0 = réussi).`
      ],
      40
    )
    expect(arret).toBeUndefined()
    expect(refusPayes).toBe(40)
  })

  it('jumeau : deux refus identiques puis un autre remettent le compte à un', () => {
    const autre = [
      'Vérification en échec : la commande de contrôle a rendu le code 1 (0 = réussi).'
    ]
    const suite = [REFUS_CONV_1618, REFUS_CONV_1618, autre, REFUS_CONV_1618, REFUS_CONV_1618]
    const { refusPayes, arret } = jouerLaBoucle((attempt) => suite[attempt] ?? REFUS_CONV_1618)
    // Le 3e refus identique D'AFFILÉE n'arrive qu'au 6e passage.
    expect(refusPayes).toBe(6)
    expect(arret).toMatch(/3 fois de suite/)
  })
})

/**
 * Verdicts réels, abrégés, de trois passages qui se suivent dans un travail d'octobre 2026 : 88
 * passages, 270 $. Le juge validait à chaque fois avec les mêmes réserves, réécrites. La comparaison
 * mot pour mot ne les reconnaît pas ; c'est le frein du refus répété qui doit arrêter la boucle.
 */
const VERDICTS_REFORMULES = [
  [
    "le message d'arrêt est un bandeau en haut du fil. Il reste affiché après un redémarrage, mais il n'est pas écrit dans l'historique de la conversation. Dis si ça te suffit.",
    "personne n'a encore vu une vraie chaîne se couper toute seule. Seuls des tests de l'écran le prouvent.",
    "`scripts/ui-capture.mjs` a été modifié alors qu'il ne fait pas partie de la demande."
  ],
  [
    "« Un message d'arrêt dans le fil » est rendu par un bandeau en haut du fil. Rien n'est écrit dans l'historique de la conversation. C'est à toi de dire si ce bandeau te suffit.",
    "`scripts/ui-capture.mjs` a été modifié alors qu'il ne fait pas partie de la demande. Laisse-le hors du commit, ou relis-le avant."
  ],
  [
    "La capture montre l'ancien texte d'arrêt : on n'a jamais vu une vraie chaîne se couper toute seule.",
    "Le message d'arrêt est un bandeau en haut du fil, pas écrit dans l'historique de la conversation. C'est à l'utilisateur de dire si ça correspond à « dans le fil ».",
    "`scripts/ui-capture.mjs` (l'outil de capture d'écran) a été modifié hors de la demande. Il faut le relire avant le commit."
  ]
].map((r) => `VALIDE\nSCORE: 84\nOBJECTIONS:\n${r.map((x) => `- MINEUR: ${x}`).join('\n')}`)

describe('réserves mineures reformulées à chaque passage', () => {
  const refus = VERDICTS_REFORMULES.map(
    (verdict) => evaluateClosure({ status: 'green', dod: dodDuVerdict(false, verdict) }).reasons
  )

  it('la comparaison mot pour mot ne les reconnaît pas', () => {
    expect(memesReservesMineures(VERDICTS_REFORMULES[1], VERDICTS_REFORMULES[0])).toBe(false)
    expect(memesReservesMineures(VERDICTS_REFORMULES[2], VERDICTS_REFORMULES[1])).toBe(false)
  })

  it('le frein du refus répété arrête au 3e passage, et le travail est livré avec ses réserves', () => {
    const { refusPayes, arret } = jouerLaBoucle((attempt) => refus[attempt % refus.length])
    expect(refusPayes).toBe(3)
    expect(arret).toMatch(/même refus est revenu 3 fois de suite/)
    const livrees = reservesLivreesAuFrein({
      arret,
      verdictDuPassage: VERDICTS_REFORMULES[2],
      refusDuVerdictSeul: true
    })
    // Les trois, y compris celle que le mot « bandeau » classe en remarque de forme : elle ne bloque
    // pas, mais elle pose une question à l'utilisateur.
    expect(livrees).toHaveLength(3)
    expect(livrees[0]).toContain('jamais vu une vraie chaîne se couper toute seule')
    expect(livrees[1]).toContain("C'est à l'utilisateur de dire si ça correspond")
    expect(livrees[2]).toContain('modifié hors de la demande')
  })

  it('une remarque de forme ne lève aucun blocage, et une puce OK n’est pas une réserve', () => {
    const forme = "MINEUR: le message d'arrêt est un bandeau en haut du fil."
    const rendues = (...puces: string[]): string[] =>
      reservesMineuresAuFrein(`DEFAUT: x\n\nOBJECTIONS:\n${puces.map((x) => `- ${x}`).join('\n')}`)
    expect(rendues(forme)).toEqual([])
    expect(rendues(forme, 'MAJEUR: le calcul est faux')).toEqual([])
    expect(rendues(forme, 'une citation inventée')).toEqual([])
    expect(rendues(forme, 'MINEUR: ÉTENDUE — la deuxième partie manque')).toEqual([])
    expect(
      rendues(
        forme,
        'MINEUR: un compte faux',
        'OK: le reste tient',
        'OK: forme — le bandeau manque de marge, c’est acceptable'
      )
    ).toEqual([forme.slice('MINEUR: '.length), 'un compte faux'])
  })
})
