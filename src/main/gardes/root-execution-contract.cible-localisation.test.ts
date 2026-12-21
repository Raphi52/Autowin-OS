import { describe, expect, it } from 'vitest'
import { ciblesNommees } from './root-execution-contract'

/**
 * UN PARAGRAPHE « LOCALISATION DE DÉPART : » SITUE L'ENQUÊTE, IL NE DÉSIGNE PAS LE FICHIER À MODIFIER
 * (2026-12-21, conv-3029, lot 1 du plan-1a31064e).
 *
 * La demande ouvrait un paragraphe par « Localisation de départ : le message est X.AccesRefuse
 * (Serveur/Socle/EcransMain/Adresses.cs:19), rendu par … », puis demandait de TROUVER si le refus
 * venait de ce contrôle ou des données du banc. La cause était dans les données : le contrôle,
 * juste, devait rester tel quel. Le contrôle final a exigé la modification de ce fichier et arrêté
 * deux fois un travail fait et prouvé (13,68 $ puis 3,04 $) ; le statut rouge qui en découlait
 * ajoutait en plus « Échec déjà déclaré ».
 *
 * Texte recopié de la demande, à un détail près : les noms propres au métier sont neutralisés
 * (garde de séparation entreprise).
 */
const DEMANDE_CONV_3029 = [
  "/build Dans D:\\Projet, le banc tests/EcransBaseCheck a 9 échecs sur les commandes web, tous avec le refus « Commande inaccessible pour cet agent. » (code de sortie -532462766, plantage en fin de banc).",
  '',
  "Localisation de départ : le message est Adresses.AccesRefuse (Serveur/Socle/EcransMain/Adresses.cs:19), rendu par Adresses.cs:252, 278, 306 ; Ecriture.cs:159, 165, 202 (CODE comparé au site) ; Decisions.cs:30, 118 ; Automate.cs:268. Commits récents à regarder d'abord : d9713f63 (« Ajouté le contrôle dans Adresses.cs »), c58a036c. Les tests sont dans tests/EcransBaseCheck/Lot20.cs et Parcours.cs.",
  '',
  "Trouve si le refus vient d'un contrôle d'accès ajouté qui ne reconnaît pas l'agent du banc (régression du code), ou des données préparées par le banc ; corrige à la cause. Le contrôle d'accès doit continuer à refuser un agent étranger : garde ou ajoute le contrôle qui le prouve."
].join('\n')

describe('ciblesNommees : un paragraphe « Localisation de départ : » n’exige aucun fichier', () => {
  it('demande conv-3029 : le chemin qui situe le message n’est pas une cible', () => {
    expect(ciblesNommees(DEMANDE_CONV_3029)).toEqual([])
  })

  it('« Localisation : » et « Point de départ : » ouvrant le paragraphe valent de même', () => {
    expect(ciblesNommees('Localisation : la valeur vient de `src/app/source.ts:40`.')).toEqual([])
    expect(ciblesNommees('Point de départ : `src/app/source.ts:40` lit la config.')).toEqual([])
  })

  it('jumeau : une cible demandée dans un AUTRE paragraphe reste exigée', () => {
    const demande = [
      'Localisation de départ : le message est défini dans `src/app/messages.ts:19`.',
      '',
      'Corrige `src/app/garde.ts:42`, qui refuse le cas légal.'
    ].join('\n')
    expect(ciblesNommees(demande)).toEqual(['src/app/garde.ts'])
  })

  it('jumeau : « localisation » au milieu d’une phrase d’action ne lève pas la cible', () => {
    expect(
      ciblesNommees('Corrige la localisation de départ calculée dans `src/app/carte.ts:12`.')
    ).toEqual(['src/app/carte.ts'])
  })
})
