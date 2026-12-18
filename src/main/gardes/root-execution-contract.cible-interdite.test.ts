import { describe, expect, it } from 'vitest'
import { cibleNommeeTouchee, ciblesNommees } from './root-execution-contract'
import type { ExecutionEvidence } from '../providers/types'

/**
 * UN FICHIER QUE LA DEMANDE INTERDIT DE MODIFIER N'EST PAS UNE CIBLE (2026-12-18).
 *
 * Défaut vécu (conv-2759, lot 7 du plan-5f5dda2c, run build-deux-objections-juge-final-plan-mxsm8vz3) :
 * la demande situait le défaut par « Methode (Pont/Fichier.cs:56) », puis, trois phrases plus loin,
 * interdisait « ne modifie pas Pont/Fichier.cs, qui est en cours dans un autre fil ». Le contrôle
 * final a exigé la modification de ce fichier et arrêté un travail fait et prouvé (11,42 $) : la
 * demande devenait insatisfaisable, puisque toucher le fichier violait l'interdiction.
 * `HORS_PERIMETRE` ne lit que les 120 caractères AVANT le chemin cité, et ne connaissait que
 * « ne pas modifier ».
 *
 * Même structure de phrases que la demande vécue ; les noms de fichiers et d'écrans sont remplacés
 * par des noms fictifs (garde de séparation entreprise).
 */
const DEMANDE_CONV_2759 =
  "/build Deux objections du juge final du plan, vérifiées par le chef. (1) Dans la page entière, « Ouvrir » sur un document PDF affiche « Document ouvert » et n'ouvre rien. Factures.Ouvrir (Pont/EcranFactures.cs:56) rend le PDF à l'écran sans l'ouvrir, et Liste.tsx (ouvrirDocument, vers la ligne 196) n'affiche qu'un message. Décision du chef : la page entière montre déjà le document dans l'application (Apercu.tsx, lot 5) ; « Ouvrir » l'ouvre donc dans son logiciel Windows, quel que soit son type : un PDF dans le lecteur PDF du poste, un .doc dans Word. Ajoute pour cela une méthode du pont dans Pont/ApercuFacture.cs (le fichier du lot 5) ; ne modifie pas Pont/EcranFactures.cs, qui est en cours dans un autre fil. Branche-la dans Liste.tsx."

function mutation(paths: string[]): ExecutionEvidence {
  return {
    kind: 'mutation',
    status: 'completed',
    ok: true,
    summary: 'edit',
    paths
  } as unknown as ExecutionEvidence
}

const toujours = () => true

describe('ciblesNommees : un fichier interdit ailleurs dans la demande n’est pas une cible', () => {
  it('demande vécue conv-2759 : le fichier cité puis interdit n’est pas exigé', () => {
    expect(ciblesNommees(DEMANDE_CONV_2759, toujours)).toEqual([])
  })

  it('demande vécue conv-2759 : le travail sur les autres fichiers ne ferme plus en « manquée »', () => {
    const evidence = [mutation(['Pont/ApercuFacture.cs', 'web/src/factures/Liste.tsx'])]
    expect(cibleNommeeTouchee(DEMANDE_CONV_2759, evidence, toujours)).toBe('sans-objet')
  })

  it.each([
    ['ne touche pas à', 'Corrige le calcul (src/a/calcul.ts:12). Ne touche pas à src/a/calcul.ts, il est verrouillé.'],
    ['sans toucher', 'Le défaut est dans src/a/calcul.ts:12. Corrige-le dans l’appelant, sans toucher src/a/calcul.ts.'],
    ['n’y touche pas', 'Le défaut vient de src/a/calcul.ts:12. Le fichier src/a/calcul.ts est figé : n’y touche pas.'],
    ['interdiction avant la citation', 'Ne modifie pas src/a/calcul.ts. Le symptôme se lit en src/a/calcul.ts:12, corrige l’appelant.']
  ])('« %s » retire la cible', (_tournure, demande) => {
    expect(ciblesNommees(demande, toujours)).toEqual([])
  })

  // Jumeaux d'acceptation : l'interdiction ne retire QUE le fichier qu'elle nomme.
  it('un AUTRE fichier interdit laisse la cible exigée', () => {
    const demande = 'Corrige src/a/calcul.ts:12 ; ne modifie pas src/a/autre.ts, qui est en cours ailleurs.'
    expect(ciblesNommees(demande, toujours)).toEqual(['src/a/calcul.ts'])
  })

  it('un homonyme d’un autre dossier interdit laisse la cible exigée', () => {
    const demande = 'Corrige src/a/calcul.ts:12 ; ne modifie pas lib/calcul.ts.'
    expect(ciblesNommees(demande, toujours)).toEqual(['src/a/calcul.ts'])
  })

  it('le même fichier cité sans négation reste une cible', () => {
    const demande = 'Le défaut est en src/a/calcul.ts:12 : modifie src/a/calcul.ts pour lire la date du serveur.'
    expect(ciblesNommees(demande, toujours)).toEqual(['src/a/calcul.ts'])
  })

  it('une négation qui porte sur autre chose que la modification garde la cible', () => {
    const demande = 'Corrige src/a/calcul.ts:12 ; ne lance pas src/a/calcul.ts en production.'
    expect(ciblesNommees(demande, toujours)).toEqual(['src/a/calcul.ts'])
  })
})
