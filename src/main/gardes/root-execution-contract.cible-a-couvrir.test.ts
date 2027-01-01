import { describe, expect, it } from 'vitest'
import { ciblesNommees } from './root-execution-contract'

/**
 * UNE LISTE « À COUVRIR » D'UNE DEMANDE DE TESTS DÉSIGNE LE CODE SURVEILLÉ, PAS LE CODE À MODIFIER
 * (2026-12-30, lot 22 d'un plan de tests).
 *
 * La demande voulait des tests qui attrapent des défauts remis exprès, et citait les lignes à
 * surveiller. Le contrôle final a exigé la modification de ces sources, pourtant justes, et refusé
 * deux fois un travail qui ne devait livrer que des tests. Extrait de la demande.
 */
const DEMANDE_LOT_22 = [
  '/build But : que des tests attrapent les défauts qui passent encore dans le code qui retire une copie de travail, compare des fichiers et envoie un tour.',
  '',
  'À couvrir, dans cet ordre :',
  "1) src/main/store/worktree-manager-copies.ts, retrait de la copie d'un agent : lignes 1492, 1537 (deux défauts), 1538. C'est une suppression : priorité.",
  '2) src/main/store/worktree-manager-empreintes.ts : 244, 254, 259, 292, 293, 294, 343, 345, 357.',
  '3) src/main/chat/chat-turn-publication.ts : 1467, 1497, 1498, 1502.',
  '4) src/main/conversations/conversation-demandee.ts:41, src/main/store/conversations-recherche.ts:386, src/main/conversations/dossiers-regenerables-des-copies.ts:229.',
  'Les numéros datent de 1a66a04c9 : retrouve la ligne si le fichier a bougé.',
  '',
  "Pour chacun : remets le défaut, joue d'abord les tests existants du fichier, sinon écris un test de comportement, vu rouge avec le défaut puis vert sans."
].join('\n')

describe('ciblesNommees : la liste « À couvrir » d’une demande de tests n’exige aucun fichier', () => {
  it('demande du lot 22 : les sources surveillées ne sont pas des cibles', () => {
    expect(ciblesNommees(DEMANDE_LOT_22)).toEqual([])
  })

  it('jumeau : une correction demandée dans un autre paragraphe reste exigée', () => {
    expect(ciblesNommees(`${DEMANDE_LOT_22}\n\nCorrige \`src/app/garde.ts:42\`.`)).toEqual([
      'src/app/garde.ts'
    ])
  })

  it('jumeau : un point de la liste qui demande une correction reste exigé', () => {
    expect(
      ciblesNommees(
        'Écris les tests manquants.\n\nÀ couvrir :\n1) src/app/a.ts:12\n2) corrige src/app/b.ts:30'
      )
    ).toEqual(['src/app/b.ts'])
  })

  it('jumeau : sans demande de tests, une liste « À couvrir » garde ses cibles', () => {
    expect(ciblesNommees('Traduis les libellés.\n\nÀ couvrir :\n1) src/app/a.ts:12')).toEqual([
      'src/app/a.ts'
    ])
  })

  it('jumeau : « à couvrir » au milieu d’une phrase ne lève pas la cible', () => {
    expect(ciblesNommees('Ajoute des tests et répare le cas à couvrir : src/app/a.ts:12')).toEqual([
      'src/app/a.ts'
    ])
  })
})
