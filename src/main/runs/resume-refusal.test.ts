import { describe, expect, it } from 'vitest'
import { classifierRefusDeReprise } from './resume-refusal'

/** Messages copiés des boots réels du 13/08 — pas des reconstructions. */
describe('refus définitifs de reprise', () => {
  it('reconnaît une publication déjà engagée (le run a réussi)', () => {
    expect(
      classifierRefusDeReprise(
        'Reprise du worktree refusée pour run-5f5a75a0208d-1 : publication complete déjà engagée.'
      )
    ).toBe('publication-acquise')
  })

  it.each(['published', 'cleanup-pending'])('« %s » est aussi une publication acquise', (etat) => {
    expect(
      classifierRefusDeReprise(
        `Reprise du worktree refusée pour run-x : publication ${etat} déjà engagée.`
      )
    ).toBe('publication-acquise')
  })

  // Un redémarrage avait coupé l'envoi de deux lots : annoncés « déjà publiés », absents de main.
  it.each(['integrating', 'pending'])('« %s » : envoi commencé, jamais « acquis »', (etat) => {
    expect(
      classifierRefusDeReprise(
        `Reprise du worktree refusée pour run-x : publication ${etat} déjà engagée.`
      )
    ).toBe('publication-inachevee')
  })

  it.each(['held', 'inconnue'])('« %s » ne prouve aucune publication', (etat) => {
    expect(
      classifierRefusDeReprise(
        `Reprise du worktree refusée pour run-x : publication ${etat} déjà engagée.`
      )
    ).toBeUndefined()
  })

  it('reconnaît la copie durable disparue (la reprise ne pourra jamais aboutir)', () => {
    expect(
      classifierRefusDeReprise('Reprise du worktree refusée : La copie durable à reprendre n’existe plus.')
    ).toBe('copie-durable-absente')
    expect(classifierRefusDeReprise("La copie durable à reprendre n'existe plus.")).toBe(
      'copie-durable-absente'
    )
  })

  // Message copié du journal réel (turn-journals, 2026-11-03 → 05) : la copie a perdu
  // son `.git`, git remonte sur le dépôt principal. Non classé, ce refus a rejoué la reprise à
  // CHAQUE démarrage : 33 démarrages, 33 runs rouges identiques sur le Board.
  it('reconnaît la copie qui n’est plus une racine de travail (worktree-manager.ts:459)', () => {
    const reel =
      'Reprise du worktree refusée : La copie D:\\AutoWinOS\\.autowin-data\\autowin-os\\worktrees\\5a94588848d48682\\agent__run-49e50da90997-1 n’est pas une racine de travail : git remonte sur d:/autowinos (arbre partagé) — aucune écriture n’y est faite.'
    expect(classifierRefusDeReprise(reel)).toBe('copie-durable-absente')
    expect(classifierRefusDeReprise(reel.replace(/’/g, "'"))).toBe('copie-durable-absente')
  })

  it('laisse rejouable la racine impossible à PROUVER : git a pu échouer un instant', () => {
    expect(
      classifierRefusDeReprise(
        'Reprise du worktree refusée : Impossible de prouver la racine de travail de la copie D:\\x : aucune écriture n’y est faite.'
      )
    ).toBeUndefined()
  })

  // Message copié de deux fils de lot (redémarrage du 27/11) : deux lots d'un dépôt de
  // l'utilisateur, déjà sur main, repeints « échec » (pastille rouge) à chaque démarrage. Ce refus
  // n'est émis QUE dans la branche `preparedShaIsPublished` (worktree-manager-cycle.ts:658) : le
  // travail est publié, seule la SHA exacte manque pour ranger la copie.
  it('reconnaît la publication prouvée dont la SHA exacte manque (worktree-manager-cycle.ts:663)', () => {
    const reel =
      'Reprise du worktree refusée : La SHA exacte de la publication historique est indisponible.'
    expect(classifierRefusDeReprise(reel)).toBe('publication-acquise')
  })

  it('reconnaît la copie durable absente ou incomplète (coordinator:272)', () => {
    expect(
      classifierRefusDeReprise(
        'Reprise du worktree impossible pour run-5f5a75a0208d-1 : copie durable absente ou incomplète.'
      )
    ).toBe('copie-durable-absente')
  })

  // Un cas par littéral DÉFINITIF de `validateRecoveryContext` (worktree-manager.ts:3422-3444),
  // enveloppé comme le coordinateur le jette (`:385` / `:502`).
  it.each([
    'Le contexte durable ne correspond pas à ce dépôt.',
    'Le SHA de départ durable est invalide.',
    'Le SHA source durable est invalide ou indisponible.',
    'La branche ou le SHA durable n’existe plus dans ce dépôt.',
    'Le SHA durable n’appartient plus à la branche capturée.'
  ])('classe le refus définitif « %s »', (detail) => {
    expect(classifierRefusDeReprise(`Reprise du worktree refusée : ${detail}`)).toBe(
      'contexte-de-reprise-invalide'
    )
  })

  it('accepte l’apostrophe ASCII sur les littéraux à apostrophe', () => {
    expect(
      classifierRefusDeReprise(
        "Reprise du worktree refusée : La branche ou le SHA durable n'existe plus dans ce dépôt."
      )
    ).toBe('contexte-de-reprise-invalide')
  })

  /**
   * LE discriminant de cet incrément. La régression qui menace n'est pas « ça ne classe plus »
   * mais « ça classe TROP » : le 6e `detail` (worktree-manager.ts:3418) ré-emballe une erreur
   * arbitraire, potentiellement TRANSITOIRE. Le classer tuerait le checkpoint d'un run reprenable.
   */
  it('ne classe PAS un detail enveloppant une erreur arbitraire (worktree-manager.ts:3418)', () => {
    expect(
      classifierRefusDeReprise(
        "Reprise du worktree refusée : fatal: Unable to create '.git/index.lock': File exists."
      )
    ).toBeUndefined()
    expect(
      classifierRefusDeReprise('Reprise du worktree refusée : agentId invalide: « run/../x ».')
    ).toBeUndefined()
    expect(
      classifierRefusDeReprise(
        'Reprise du worktree refusée : error: could not lock config file .git/config'
      )
    ).toBeUndefined()
  })

  /**
   * Copie AMPUTÉE (worktree-manager.ts `copieSansRacinePropre`) : le dossier existe mais n'a plus
   * de `.git`, git remonte sur le dépôt de base. Elle ne redeviendra jamais une copie git : sans
   * classement, le checkpoint restait en place et la tentative le RE-DATAIT, si bien que la
   * péremption de 36 h repartait de zéro à chaque boot (run-1dd5c611d976-1, conv-117).
   */
  it('reconnaît la copie amputée, sans racine de travail propre (boot du 26/10)', () => {
    // Message copié du journal de démarrage du 2026-10-26 14:09:10 UTC (PID 27112).
    expect(
      classifierRefusDeReprise(
        'Reprise du worktree refusée : La copie C:\\Users\\viral\\Desktop\\autowin-os\\.autowin-data\\autowin-os\\worktrees\\37b7c746b14f4f11\\agent__run-1dd5c611d976-1 n’est pas une racine de travail : git remonte sur c:/users/viral/desktop/autowin-os (arbre partagé) — aucune écriture n’y est faite.'
      )
    ).toBe('copie-durable-absente')
    expect(
      classifierRefusDeReprise(
        "Reprise du worktree refusée : La copie D:\\x\\agent__run-1 n'est pas une racine de travail : git remonte sur d:/x (arbre partagé) — aucune écriture n'y est faite."
      )
    ).toBe('copie-durable-absente')
  })

  it('ne classe PAS la racine IMPOSSIBLE À PROUVER : git a pu échouer pour une raison passagère', () => {
    expect(
      classifierRefusDeReprise(
        'Reprise du worktree refusée : Impossible de prouver la racine de travail de la copie D:\\x\\agent__run-1 : aucune écriture n’y est faite.'
      )
    ).toBeUndefined()
  })

  it('ne classe RIEN d’autre : un échec transitoire doit rester rejouable', () => {
    expect(classifierRefusDeReprise('ETIMEDOUT: provider injoignable')).toBeUndefined()
    expect(classifierRefusDeReprise('Reprise du worktree refusée : conflit en cours.')).toBeUndefined()
  })
})
