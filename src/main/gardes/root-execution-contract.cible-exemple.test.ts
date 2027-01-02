import { describe, expect, it } from 'vitest'
import { ciblesNommees } from './root-execution-contract'

/**
 * UN FICHIER CITÉ EN EXEMPLE N’EST PAS UNE CIBLE (2026-11-05).
 *
 * La demande citait deux fichiers comme POINTS DE COMPARAISON, au format « chemin:ligne » :
 * « alors que le verrou V2 prend celle du serveur de base (X:31) » et « utilise le TimeProvider
 * déjà employé dans Y:77 ». Le contrôle final les a pris pour les fichiers à modifier, et a refusé 202
 * fois de suite un travail juste et publié (364 $). Les vrais fichiers à corriger étaient cités par
 * leur seul nom, sans dossier : la règle ne les voit pas (faux négatif toléré, voir `CIBLE_ANCREE`).
 *
 * Texte de la demande recopié mot pour mot, à un détail près : le nom de l’application métier
 * est remplacé par « Projet » (garde de séparation entreprise).
 */
const DEMANDE_CONV_1618 = [
  "/build Traite ENSEMBLE ces 2 candidats issus du scout interne d'Autowin. C'est la reprise du lot 3 : sa copie de travail avait expiré avant tout travail (« Opération worktree interrompue après 182000 ms »), rien n'a été fait.",
  '',
  "1. Les dates de suppression viennent de l'horloge du poste (`DateTime.Now`). Fichiers, tous dans `D:\\Projet-V3\\src\\Projet.Infrastructure\\Persistence\\Repositories\\` : `InstanceSuppressionRepository.cs:610`, `MesureSuppressionRepository.cs:350`, `PreventionSuppressionRepository.cs:358`, `ProcedureCollectiveSuppressionRepository.cs:444`. — pertinence 30/100",
  "   Pourquoi : elles prennent l'horloge du serveur de bureau à distance, alors que le verrou V2 prend celle du serveur de base (`D:\\Projet-V3\\src\\Projet.Infrastructure\\Verrouillage\\OmbreVerrouLegacySql.cs:31`). Les deux peuvent diverger, et ce n'est pas testable sans changer l'horloge. Impact faible.",
  '   Comment : utilise le `TimeProvider` déjà employé dans `D:\\Projet-V3\\src\\Projet.Application\\Rcs\\CommandesWeb\\TraiterCommandeWebService.cs:77`.',
  '   Preuve : un test avec une horloge figée sur au moins un des quatre dépôts.',
  '2. Mauvaise dépendance citée dans un commentaire de paquet : `D:\\Projet-V3\\Directory.Packages.props:37`. — pertinence 25/100',
  "   Pourquoi : il dit que Rebus.OpenTelemetry 1.4.0 tire `OpenTelemetry.Api` 1.6.0 ; NuGet indique `OpenTelemetry (>= 1.6.0)` (https://www.nuget.org/packages/Rebus.OpenTelemetry/). L'épinglage de version reste nécessaire : seule la formulation est fausse.",
  '   Comment : corrige le commentaire, sans toucher aux versions.',
  '   Preuve : le commentaire cite `OpenTelemetry (>= 1.6.0)`, et `dotnet restore D:\\Projet-V3\\Projet.sln` passe.'
].join('\n')

describe('ciblesNommees : un fichier cité en exemple n’est pas un fichier à modifier', () => {
  it('demande verbatim conv-1618 : aucune des deux références ne devient une cible', () => {
    expect(ciblesNommees(DEMANDE_CONV_1618)).toEqual([])
  })

  it('« déjà employé dans X:77 » est un modèle, pas une cible', () => {
    expect(
      ciblesNommees(
        'Comment : utilise le `TimeProvider` déjà employé dans `src/app/service.ts:77`.'
      )
    ).toEqual([])
  })

  it('« prend celle de Y:31 » est une comparaison, pas une cible', () => {
    expect(
      ciblesNommees(
        'alors que le verrou prend celle du serveur de base (`src/infra/verrou.cs:31`).'
      )
    ).toEqual([])
  })

  it('chemin Windows absolu : la phrase avant le lecteur D: est bien lue', () => {
    const demande =
      'Comment : utilise le `TimeProvider` déjà employé dans `D:\\Projet\\src\\Service.cs:77`.'
    expect(ciblesNommees(demande)).toEqual([])
  })

  it('jumeau : le même chemin Windows, demandé à corriger, reste une cible', () => {
    expect(ciblesNommees('Corrige `D:\\Projet\\src\\Service.cs:77`.')).toEqual([
      'projet/src/service.cs'
    ])
  })

  it('jumeau : la même référence suivie d’une vraie cible dans la même phrase garde la cible', () => {
    expect(
      ciblesNommees(
        'Utilise le TimeProvider déjà employé dans le service et corrige src/main/x.ts:12'
      )
    ).toEqual(['src/main/x.ts'])
  })

  // 2026-11-05 : phrase recopiée mot pour mot de sa demande. Le
  // fichier était cité comme LECTEUR à mesurer ; le contrôle a exigé sa modification 220 fois (402 $).
  it('demande verbatim conv-1613 : un lecteur cité entre parenthèses d’une mesure n’est pas une cible', () => {
    expect(
      ciblesNommees(
        "Mesure d'abord qui lit encore ces SKILL.md (skill_charger, appel par le nom sans barre dans D:\\AutoWinOS\\src\\main\\agent-pilot\\message-du-tour.ts:107, usage hors Autowin) ; ne retire aucun contenu encore lu."
      )
    ).toEqual([])
  })

  it('jumeau : « le module qui lit la config (X:12) » à corriger reste une cible', () => {
    expect(ciblesNommees('Corrige le module qui lit la config (`src/config.ts:12`).')).toEqual([
      'src/config.ts'
    ])
  })

  it('jumeau : la mesure suivie d’un « et corrige » avant la parenthèse garde la cible', () => {
    expect(ciblesNommees('Vérifie qui appelle foo et corrige-le (`src/a.ts:3`).')).toEqual([
      'src/a.ts'
    ])
  })

  it('jumeau : une cible hors parenthèse après une mesure reste une cible', () => {
    expect(ciblesNommees('Mesure qui lit ce fichier, puis corrige src/a.ts:3')).toEqual([
      'src/a.ts'
    ])
  })

  it('jumeau : une cible ancrée sans marqueur de référence reste une cible', () => {
    expect(
      ciblesNommees('Comment : remplace `DateTime.Now` dans `src/infra/repo.cs:610`.')
    ).toEqual(['src/infra/repo.cs'])
  })

  // 2026-12-10 : motif de refus d'un fil chef, recopié mot pour mot (plan-d1422f81, lot 4, conv-2440).
  // Le fichier était cité comme MODÈLE de forme ; le contrôle a exigé sa modification à deux runs
  // verts de suite (11,82 $).
  it('motif verbatim conv-2440 : « comme VueParametres (X:33) » est un modèle, pas une cible', () => {
    expect(
      ciblesNommees(
        "À rendre : (1) Mode et Message dans la vue de l'écran, comme VueParametres (Pont/EcranParametres.cs:33, convention Pont/LectureEcranMain.cs) ; (2) une sonde tests/ParcoursCompletCheck/Sondes/VisibiliteRecherche.cs sur le modèle de Sondes/Parametres.cs."
      )
    ).toEqual([])
  })

  it('« comme `Nom` (`X:12`) » entre accents graves est aussi un modèle', () => {
    expect(ciblesNommees('Ajoute un Mode, comme `VueParametres` (`src/vue.cs:12`).')).toEqual([])
  })

  it('jumeau : le même nom entre parenthèses, demandé à corriger, reste une cible', () => {
    expect(ciblesNommees('Corrige VueParametres (Pont/EcranParametres.cs:33).')).toEqual([
      'pont/ecranparametres.cs'
    ])
  })

  it('jumeau : « comme » sans parenthèse devant le chemin garde la cible', () => {
    expect(ciblesNommees('Affiche la valeur comme texte dans src/main/x.ts:12')).toEqual([
      'src/main/x.ts'
    ])
  })

  // 2026-12-18 : demande d'un lot de plan, recopiée mot pour mot (plan-d1e0a60a, lot 6, conv-2749).
  // Le fichier était cité comme SOURCE à lire (« voir … ») ; le contrôle a exigé sa modification et
  // arrêté un banc fait et prouvé (9,07 $).
  it('demande verbatim conv-2749 : « voir X:125-182 » renvoie à une lecture, pas à une cible', () => {
    expect(
      ciblesNommees(
        "Décision = état de la demande + motif de l'événement attendu (v2.EVENEMENT_ATTENDU, v2.MOTIF_EVENEMENT, voir Serveur/Socle/EcransGeneres/ReclamationRefusV2.cs:125-182 ; vérifie cette hypothèse du cadrage sur la base)."
      )
    ).toEqual([])
  })

  it('« see the file X:12 » est aussi un renvoi de lecture', () => {
    expect(ciblesNommees('Keep the same order, see the file src/order.ts:12.')).toEqual([])
  })

  it('jumeau : « voir et corrige X:12 » garde la cible', () => {
    expect(ciblesNommees('Va voir et corrige src/main/x.ts:12')).toEqual(['src/main/x.ts'])
  })

  it('jumeau : « voir » à plus de deux mots du chemin garde la cible', () => {
    expect(ciblesNommees('Fais voir le panneau replié dans src/vue.tsx:40')).toEqual([
      'src/vue.tsx'
    ])
  })

  // 2026-12-31 : piste d'un lot de plan, recopiée mot pour mot. Les deux tests illustraient qui se
  // sert de l'aide à corriger ; le contrôle a exigé leur modification et arrêté deux fois un travail
  // fait et prouvé, l'aide elle-même étant citée sans numéro de ligne.
  it('piste verbatim : « Exemples : X:74 et :106, Y:53 » illustre, sans rien exiger', () => {
    expect(
      ciblesNommees(
        '2. `tempRepo` (src/main/store/worktree-manager.test-helpers.ts, utilisée par environ 70 fichiers) : un dépôt modèle créé une fois par fichier puis copié, au lieu de init, add et commit à chaque cas. Exemples : src/main/chat/chat-turn-publication.test.ts:74 et :106, src/main/chat/commits-du-lot.test.ts:53.'
      )
    ).toEqual([])
  })

  it('jumeau : des exemples d’endroits à corriger restent des cibles', () => {
    expect(
      ciblesNommees('Remplace les appels bloquants. Exemples : src/a.ts:12, src/b.ts:30.')
    ).toEqual(['src/a.ts', 'src/b.ts'])
  })

  it('jumeau : la correction demandée dans la liste d’exemples garde la cible', () => {
    expect(ciblesNommees('Exemples : src/a.ts:12, et corrige src/b.ts:30.')).toEqual(['src/b.ts'])
  })

  it('jumeau : la phrase qui suit les exemples garde sa cible', () => {
    expect(ciblesNommees('Exemples : src/a.ts:12. Le défaut est dans src/b.ts:30.')).toEqual([
      'src/b.ts'
    ])
  })

  it('jumeau : « exemples » sans deux-points ne protège rien', () => {
    expect(ciblesNommees('Les exemples de src/a.ts:12 sont faux.')).toEqual(['src/a.ts'])
  })
  // 2027-01-02 : cause d'un rouge, recopiée mot pour mot d'un lot de plan. Le fichier était cité comme
  // APPELANT, pour expliquer ce qui manquait au test ; le contrôle a exigé sa modification, que la
  // demande interdisait (« Ne touche pas au code de production »), et refusé un travail juste.
  it('cause verbatim : « cette fonction, que X:295 appelle » situe l’appelant, sans rien exiger', () => {
    expect(
      ciblesNommees(
        "Rouge stable : « os.autoCloseEnabled is not a function ». Le faux os du test n'a pas cette fonction, que src/main/ipc/chat-dossier-du-tour.ts:295 appelle. Compléter le faux os comme dans src/main/ipc/chat-dossier-du-tour.test.ts:77."
      )
    ).toEqual([])
  })

  it('l’appelant est reconnu entre accents graves, avec une plage de lignes ou un lecteur', () => {
    expect(ciblesNommees('Il manque la fonction que `src/a.ts:12-15` utilise.')).toEqual([])
    expect(ciblesNommees('Il manque la fonction que `D:\\Projet\\src\\a.ts:12` appelle.')).toEqual(
      []
    )
  })

  it('jumeau : une correction demandée dans la phrase de l’appelant garde la cible', () => {
    for (const demande of [
      'Corrige la fonction que src/a.ts:12 appelle.',
      'Cette fonction, que src/a.ts:12 appelle deux fois : retire le second appel.'
    ])
      expect(ciblesNommees(demande)).toEqual(['src/a.ts'])
  })

  it('jumeau : l’appelant demandé à corriger dans une autre phrase reste une cible', () => {
    expect(
      ciblesNommees('Le test ignore la fonction que src/a.ts:12 appelle. Corrige src/a.ts:12.')
    ).toEqual(['src/a.ts'])
  })

  it('jumeau : « que X:12 » sans verbe d’appel garde la cible', () => {
    expect(ciblesNommees('Il faut que src/a.ts:12 rende un nombre.')).toEqual(['src/a.ts'])
  })
})
