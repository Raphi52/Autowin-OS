import { existsSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { estUneRepriseAutomatique } from './relance-taches-de-fond'
import {
  APP_FERMEE_AVANT,
  COMMIT_INTERDIT,
  DEJA_UNE_PUBLICATION,
  DEMANDE_INTROUVABLE,
  PUBLICATION_INTERDITE,
  REGLAGE_INCOMPLET,
  SUITE_NOUVEL_ESSAI,
  TOUR_DE_FOND,
  TOUR_SUIVANT_ARRETE
} from '../../shared/echec-publication'
import {
  REPARATIONS_MAX,
  SUITE_QUAND_LA_PORTE_RETENTE_SEULE,
  arreteParLaPersonne,
  composerPromptDeTri,
  lancerLeTriDuReste,
  composerPromptDeReparation,
  decisionDeReparation,
  estUneReparationDuRefus,
  lancerLaReparationDuRefus
} from './reparation-du-refus'

const DETAIL =
  'Commit refusé : ce qui est commité porte un nom ou un terme d’entreprise (src/a.test.ts (contenu)). Retirer le nom ou le terme, puis relancer.'

const refusDeLaPorte = (detail?: string): unknown => ({
  runId: 'conv-1 · tour abcdef12',
  project: { status: 'skipped', reason: 'porte-refusee', ...(detail ? { detail } : {}) }
})

const tour = (
  plus: Partial<Parameters<typeof decisionDeReparation>[0]> = {}
): Parameters<typeof decisionDeReparation>[0] => ({
  rapport: refusDeLaPorte(DETAIL),
  demande: 'corrige le lanceur',
  deFond: false,
  lotDePlan: false,
  filOccupe: false,
  ...plus
})

describe('réparation lancée par l’app après un refus de la porte', () => {
  it('lance un tour qui porte la raison réelle du refus, signé par Autowin', () => {
    const decision = decisionDeReparation(tour())
    expect(decision.lancer).toBe(true)
    if (!decision.lancer) return
    expect(decision.prompt).toContain(DETAIL)
    // Écrit par l'app, pas par l'utilisateur : les contrôles et l'interface le reconnaissent à cet en-tête.
    expect(estUneRepriseAutomatique(decision.prompt)).toBe(true)
    expect(estUneReparationDuRefus(decision.prompt)).toBe(true)
    // Le tour ne publie pas lui-même : l'app refait l'entrée à sa fin.
    expect(decision.prompt).toMatch(/Ne commite pas/u)
    // Seule une tête posée sur main fait repartir le fil de main : le geste est nommé.
    expect(decision.prompt).toMatch(/git checkout --detach <commit>/u)
  })

  // Cas réel du 2026-11-19 : tour dans le dossier partagé, commit refusé pour un nom réservé laissé
  // dans un commentaire de test ; aucun tour de réparation ne partait, l'utilisateur restait bloqué.
  it('un tour hors copie dont le commit porte un nom réservé : la réparation part aussi, fichier nommé', () => {
    const rapport = {
      project: { status: 'skipped', reason: 'separation-entreprise', detail: DETAIL }
    }
    const decision = decisionDeReparation(tour({ rapport }))
    expect(decision.lancer).toBe(true)
    if (decision.lancer) expect(decision.prompt).toContain('src/a.test.ts (contenu)')
  })

  it('un commit du rejeu déjà fait (« commit ») : aucun fichier du tour à corriger, le tour finit l’envoi', () => {
    const rapport = {
      project: { status: 'skipped', reason: 'separation-entreprise', detail: 'commit' }
    }
    const decision = decisionDeReparation(tour({ rapport }))
    expect(decision.lancer && decision.prompt).toMatch(/un commit local porte un nom/u)
    expect(decision.lancer && decision.prompt).toMatch(/finis l’envoi toi-même/u)
  })

  it('un refus sans détail lance quand même le tour, qui devra retrouver la cause', () => {
    const decision = decisionDeReparation(tour({ rapport: refusDeLaPorte() }))
    expect(decision.lancer).toBe(true)
    if (decision.lancer) expect(decision.prompt).toMatch(/non précisée/u)
  })

  // Vécu le 2026-12-18 (conv-2771) : la réparation a réglé ses tests, puis la porte a refusé pour un conflit,
  // et la demande s'est terminée sur ce refus. Un refus du tour de réparation en relance un autre.
  it('un refus du tour de réparation relance une réparation de rang suivant', () => {
    let demande = 'corrige le lanceur'
    for (let rang = 1; rang <= REPARATIONS_MAX; rang++) {
      const decision = decisionDeReparation(tour({ demande }))
      expect(decision.lancer).toBe(true)
      if (!decision.lancer) return
      expect(decision.prompt).toContain(`(essai ${rang}/${REPARATIONS_MAX})`)
      expect(estUneReparationDuRefus(decision.prompt)).toBe(true)
      demande = decision.prompt
    }
    expect(decisionDeReparation(tour({ demande }))).toEqual({
      lancer: false,
      raison: 'deja-tentee'
    })
  })

  it('au-delà de la borne, le refus revient à l’utilisateur ; un ancien message sans rang compte pour 1', () => {
    const derniere = composerPromptDeReparation(DETAIL, null, REPARATIONS_MAX)
    expect(decisionDeReparation(tour({ demande: derniere }))).toEqual({
      lancer: false,
      raison: 'deja-tentee'
    })
    const ancien = composerPromptDeReparation(DETAIL, null, 1).replace(
      ` (essai 1/${REPARATIONS_MAX})`,
      ''
    )
    const suite = decisionDeReparation(tour({ demande: ancien }))
    expect(suite.lancer && suite.prompt).toContain(`(essai 2/${REPARATIONS_MAX})`)
  })

  it('la dernière réparation se sait dernière', () => {
    expect(composerPromptDeReparation(DETAIL, 'x.mjs', REPARATIONS_MAX)).toMatch(
      /dernière réparation/u
    )
    expect(composerPromptDeReparation(DETAIL, 'x.mjs', 1)).not.toMatch(/dernière réparation/u)
  })

  // Cas réel du 2026-11-19 (conv-2032) : app.css écrit dans le dossier partagé avant l'ouverture de la
  // copie. La passe horaire attendait un commit que personne ne ferait, et aucun tour ne partait : trois
  // « Envoi refusé » de suite, l'utilisateur bloqué. Le tour de réparation part donc aussi ici.
  it('un fichier modifié dans le dossier partagé : la réparation part, avec le geste propre à ce cas', () => {
    const rapport = refusDeLaPorte(
      `Modifié et non commité dans le dossier partagé : src/a.ts. Rien n’y a été écrit ; la copie reste. ${SUITE_QUAND_LA_PORTE_RETENTE_SEULE}`
    )
    const decision = decisionDeReparation(tour({ rapport }))
    expect(decision.lancer).toBe(true)
    if (!decision.lancer) return
    expect(decision.prompt).toContain('src/a.ts')
    // Le tour cherche à qui est le fichier avant d'y toucher, et ne touche jamais celui d'un autre.
    expect(decision.prompt).toMatch(/proprietaire_fichier/u)
    expect(decision.prompt).toMatch(/autre fil ou à l’utilisateur : n’y touche pas/u)
    // Un fichier retenu ne retient pas ce qui n'en dépend pas, et ce qui attend est gardé hors de la copie.
    expect(decision.prompt).toMatch(/tient seule, fais-la entrer maintenant/u)
    expect(decision.prompt).toMatch(/refs\/sauvegardes/u)
  })

  // La réparation ne part qu'une fois : le tour doit savoir AVANT sa fin si la porte refusera encore.
  // Vécu le 2027-01-02 : la garde refusait le geste demandé, et six tours de réparation ont rendu le même
  // compte rendu, mot pour mot, sur les mêmes fichiers.
  it('le même refus du dossier partagé après une réparation n’en relance pas une autre', () => {
    const refusPour = (fichiers: string): unknown =>
      refusDeLaPorte(
        `Modifié et non commité dans le dossier partagé : ${fichiers}. Rien n’y a été écrit ; la copie reste. ${SUITE_QUAND_LA_PORTE_RETENTE_SEULE}`
      )
    const premiere = decisionDeReparation(tour({ rapport: refusPour('src/a.ts, src/b.ts') }))
    if (!premiere.lancer) throw new Error(premiere.raison)
    const demande = premiere.prompt
    expect(
      decisionDeReparation(tour({ rapport: refusPour('src/a.ts, src/b.ts'), demande }))
    ).toEqual({ lancer: false, raison: 'refus-inchange' })
    // La réparation a réglé un des deux fichiers, ou l'utilisateur a repris la main : un tour repart.
    expect(decisionDeReparation(tour({ rapport: refusPour('src/b.ts'), demande })).lancer).toBe(
      true
    )
    expect(decisionDeReparation(tour({ rapport: refusPour('src/a.ts, src/b.ts') })).lancer).toBe(
      true
    )
  })

  it('le tour rejoue la porte à blanc avant de finir, par un chemin complet', () => {
    const prompt = composerPromptDeReparation(DETAIL)
    const script = /node "([^"]+entree-a-blanc\.mjs)"/u.exec(prompt)?.[1]
    expect(script && isAbsolute(script) && existsSync(script)).toBe(true)
    expect(prompt).toMatch(/Code 0/u)
    // Après un conflit aussi : la fusion peut passer et un test rouge refuser encore.
    expect(prompt).toMatch(/entree-a-blanc\.mjs" --tests/u)
    // Un Autowin installé sans ses scripts ne renvoie pas vers un fichier absent.
    expect(composerPromptDeReparation(DETAIL, null)).not.toContain('entree-a-blanc')
  })

  it('un conflit ne reçoit pas le geste du dossier partagé', () => {
    const decision = decisionDeReparation(tour())
    expect(decision.lancer && decision.prompt).not.toMatch(/proprietaire_fichier/u)
  })

  it.each([
    ['un envoi parti', { project: { status: 'committed', files: 2 } }],
    ['rien à envoyer', { project: { status: 'skipped', reason: 'no-changes' } }],
    [
      'un contrôle que l’app rejoue elle-même',
      {
        project: {
          status: 'skipped',
          reason: 'controle-indisponible',
          detail: `Tests non vérifiés : npm introuvable${SUITE_NOUVEL_ESSAI}`
        }
      }
    ],
    ...[
      REGLAGE_INCOMPLET,
      DEMANDE_INTROUVABLE,
      PUBLICATION_INTERDITE,
      COMMIT_INTERDIT,
      TOUR_DE_FOND,
      DEJA_UNE_PUBLICATION
    ].map(
      (detail) =>
        [
          `« ${detail} » : c’est son choix`,
          { project: { status: 'skipped', reason: 'publication-interdite', detail } }
        ] as [string, unknown]
    ),
    ['une attente', { project: { status: 'skipped', reason: 'porte-en-attente' } }],
    [
      'un envoi laissé au tour suivant',
      { project: { status: 'skipped', reason: 'tour-plus-recent' } }
    ],
    ['aucun rapport', undefined]
  ])('ne lance rien pour %s', (_nom, rapport) => {
    expect(decisionDeReparation(tour({ rapport }))).toEqual({
      lancer: false,
      raison: 'pas-un-refus-reparable'
    })
  })

  it.each([
    ['tour-de-fond', { deFond: true }],
    ['lot-de-plan', { lotDePlan: true }],
    ['fil-occupe', { filOccupe: true }]
  ] as const)('ne lance rien : %s', (raison, plus) => {
    expect(decisionDeReparation(tour(plus))).toEqual({ lancer: false, raison })
  })
})

/*
 * LES TESTS ET LE TYPAGE SE RÉPARENT AUSSI. Vécu le 2026-12-16 : un test resté sur l'ancien texte du code a
 * retenu 39 fichiers, et l'app a répondu « Corrige les tests en échec, puis relance /git » sans le nommer.
 * Elle connaissait pourtant le test, et savait déjà lancer une réparation pour un conflit.
 */
describe('réparation d’un contrôle rouge avant l’envoi', () => {
  const TEST_ROUGE = 'src/main/index.enchainement-chat.cablage.test.ts'
  const controleRouge = (reason: string, obstacles: object): unknown => ({
    project: { status: 'skipped', reason, detail: '1 suite rendue rouge par le tour', obstacles }
  })

  it('des tests rouges nommés lancent la réparation, avec leur nom', () => {
    const rapport = controleRouge('tests-rouges', { testsEnEchec: [TEST_ROUGE] })
    const decision = decisionDeReparation(tour({ rapport }))
    expect(decision.lancer).toBe(true)
    if (!decision.lancer) return
    expect(decision.prompt).toContain(TEST_ROUGE)
    expect(estUneReparationDuRefus(decision.prompt)).toBe(true)
    // Le rouge se règle à sa cause, jamais en desserrant l'attente.
    expect(decision.prompt).toMatch(/sans l’affaiblir/u)
    // L'aperçu de la porte ne suffit pas ici : le contrôle à rejouer est celui des tests.
    expect(decision.prompt).toMatch(/entree-a-blanc\.mjs" --tests/u)
    // Le geste d'un conflit n'a rien à faire dans ce tour.
    expect(decision.prompt).not.toContain('checkout --detach')
  })

  it('un test déjà rouge avant n’est pas dit absent de main : la raison de l’app est reprise', () => {
    const detail = '1 test(s) déjà rouge(s) avant le tour, raison différente'
    const rapport = {
      project: {
        status: 'skipped',
        reason: 'tests-rouges',
        detail,
        obstacles: { testsEnEchec: [TEST_ROUGE] }
      }
    }
    const decision = decisionDeReparation(tour({ rapport }))
    expect(decision.lancer && decision.prompt).toContain(`Raison donnée par l’app : ${detail}`)
    expect(decision.lancer && decision.prompt).not.toMatch(/absente?s de main/u)
  })

  it('une erreur de typage nommée lance la réparation, avec son texte', () => {
    const erreur = 'src/main/a.ts: TS2304: Cannot find name x'
    const rapport = controleRouge('typage-rouge', { erreursDeTypage: [erreur] })
    const decision = decisionDeReparation(tour({ rapport }))
    expect(decision.lancer && decision.prompt).toContain(erreur)
  })

  it('la même borne, là aussi', () => {
    const rapport = controleRouge('tests-rouges', { testsEnEchec: [TEST_ROUGE] })
    let demande = 'corrige le lanceur'
    for (let rang = 1; rang <= REPARATIONS_MAX; rang++) {
      const decision = decisionDeReparation(tour({ rapport, demande }))
      expect(decision.lancer && decision.prompt).toContain(`(essai ${rang}/${REPARATIONS_MAX})`)
      demande = decision.lancer ? decision.prompt : ''
    }
    expect(decisionDeReparation(tour({ rapport, demande }))).toEqual({
      lancer: false,
      raison: 'deja-tentee'
    })
  })
})

describe('lancerLaReparationDuRefus', () => {
  it('envoie le tour dans le fil du refus', async () => {
    const envoyerTour = vi.fn().mockResolvedValue({ ok: true })
    const lance = lancerLaReparationDuRefus(
      { envoyerTour, journal: vi.fn() },
      { ...tour(), conversationId: 'conv-1' }
    )
    expect(lance).toBe(true)
    expect(envoyerTour).toHaveBeenCalledTimes(1)
    expect(envoyerTour.mock.calls[0]?.[0]).toBe('conv-1')
    expect(envoyerTour.mock.calls[0]?.[1]).toContain(DETAIL)
  })

  it('n’envoie rien quand la décision est non', () => {
    const envoyerTour = vi.fn()
    const lance = lancerLaReparationDuRefus(
      { envoyerTour, journal: vi.fn() },
      { ...tour({ filOccupe: true }), conversationId: 'conv-1' }
    )
    expect(lance).toBe(false)
    expect(envoyerTour).not.toHaveBeenCalled()
  })

  it('un tour en échec ou un envoi qui lève va au journal, sans jamais lever', async () => {
    const journal = vi.fn()
    lancerLaReparationDuRefus(
      { envoyerTour: vi.fn().mockRejectedValue(new Error('coupé')), journal },
      { ...tour(), conversationId: 'conv-1' }
    )
    lancerLaReparationDuRefus(
      { envoyerTour: vi.fn().mockResolvedValue({ ok: false, error: 'quota' }), journal },
      { ...tour(), conversationId: 'conv-2' }
    )
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(journal).toHaveBeenCalledTimes(2)
  })
})

/*
 * AUCUN REFUS NE FINIT SUR L'UTILISATEUR. Vécu les 10 et 25/12/2026 : « Envoi échoué : Permission denied to
 * deploy key. Relance /git » a clos deux fils, sans que rien ne reparte.
 */
describe('toutes les causes se réparent seules', () => {
  const refus = (project: object): string => {
    const decision = decisionDeReparation(tour({ rapport: { project } }))
    expect(decision.lancer).toBe(true)
    const prompt = decision.lancer ? decision.prompt : ''
    expect(estUneReparationDuRefus(prompt)).toBe(true)
    expect(prompt).toContain(`(essai 1/${REPARATIONS_MAX})`)
    return prompt
  }
  /** Un tour qui envoie lui-même reçoit les limites de l'accord, chacune. */
  const borne = (prompt: string): void => {
    for (const limite of [/--force/u, /interdit de publier/u, /autre fil/u, /mise en ligne/u])
      expect(prompt).toMatch(limite)
  }

  it('un envoi échoué : la cause est dite, le tour finit l’envoi, sans essayer d’autre clé', () => {
    const prompt = refus({ status: 'failed', error: 'ERROR: Permission denied to deploy key.' })
    expect(prompt).toContain('Permission denied to deploy key')
    expect(prompt).toMatch(/finis l’envoi toi-même/u)
    expect(prompt).toMatch(/n’en essaie aucune autre/u)
    borne(prompt)
  })

  it.each(['protected-branch', 'invalid-publication-range', 'concurrent-commits'])(
    '%s : le commit existe, il reste à le faire partir',
    (reason) => borne(refus({ status: 'skipped', reason, detail: 'x' }))
  )

  it('un secret : seule sa nature est dite, et l’historique ne se réécrit pas', () => {
    const prompt = refus({ status: 'skipped', reason: 'secret-detected', detail: 'clé API' })
    expect(prompt).toContain('clé API')
    expect(prompt).toMatch(/sans jamais recopier sa valeur/u)
    expect(prompt).toMatch(/ne réécris pas l’historique/u)
    expect(prompt).toMatch(/Ne commite pas/u)
  })

  it.each([
    ['contrôle impossible', { reason: 'controle-indisponible', detail: 'npm introuvable' }],
    ['tests rouges sans nom', { reason: 'tests-rouges', detail: 'suite coupée' }]
  ])('%s : le contrôle se remet en marche avant tout envoi', (_cas, projet) => {
    const prompt = refus({ status: 'skipped', ...projet })
    expect(prompt).toContain(projet.detail)
    expect(prompt).toMatch(/Seulement si le projet n’a aucun test/u)
    borne(prompt)
  })

  it.each([TOUR_SUIVANT_ARRETE, APP_FERMEE_AVANT])(
    'un travail coupé en route (« %s ») est relu avant de partir',
    (detail) =>
      expect(refus({ status: 'skipped', reason: 'publication-interdite', detail })).toMatch(
        /resté à moitié se termine/u
      )
  )

  it('après un Stop de la personne, rien ne repart seul', () => {
    const message = (status: string): { role: string; turnId: string; status: string } => ({
      role: 'assistant',
      turnId: 't',
      status
    })
    expect(arreteParLaPersonne([message('completed'), message('cancelled')])).toBe(true)
    expect(arreteParLaPersonne([message('cancelled'), message('failed')])).toBe(false)
    expect(arreteParLaPersonne([])).toBe(false)
  })
})

describe('ce que la passe automatique laisse à trier part seul', () => {
  const banc = (): {
    trier: (plus?: Partial<Parameters<typeof lancerLeTriDuReste>[1]>) => boolean
    envoyerTour: ReturnType<typeof vi.fn>
  } => {
    const confies = new Set<string>()
    const envoyerTour = vi.fn(async () => ({ ok: true }))
    return {
      envoyerTour,
      trier: (plus = {}) =>
        lancerLeTriDuReste(
          {
            envoyerTour,
            journal: () => undefined,
            dejaConfies: {
              lire: () => new Set(confies),
              noter: (motifs) => motifs.forEach((motif) => confies.add(motif))
            }
          },
          {
            conversationId: 'conv-1',
            motifs: ['origin/main a avancé'],
            demande: 'Corrige',
            retenu: false,
            ...plus
          }
        )
    }
  }

  it('un tour part, signé par Autowin, avec chaque motif et les limites de l’accord', () => {
    const { trier, envoyerTour } = banc()
    expect(trier({ motifs: ['a.ts : changé en amont', 'copie de travail run-1 : b.ts'] })).toBe(
      true
    )
    const [fil, prompt] = envoyerTour.mock.calls[0] as unknown as [string, string]
    expect(fil).toBe('conv-1')
    expect(estUneRepriseAutomatique(prompt)).toBe(true)
    expect(prompt).toContain('- a.ts : changé en amont')
    expect(prompt).toContain('- copie de travail run-1 : b.ts')
    expect(prompt).toMatch(/interdit de publier/u)
    expect(prompt).toMatch(/une suppression/u)
  })

  it('le même motif n’est confié qu’une fois, quel que soit le fil', () => {
    const { trier, envoyerTour } = banc()
    expect(trier()).toBe(true)
    expect(trier({ conversationId: 'conv-2' })).toBe(false)
    expect(envoyerTour).toHaveBeenCalledOnce()
  })

  it('un accord qui manque, ou la borne atteinte, ne lance rien', () => {
    const { trier, envoyerTour } = banc()
    expect(trier({ retenu: true })).toBe(false)
    expect(trier({ demande: composerPromptDeTri(['x'], REPARATIONS_MAX) })).toBe(false)
    expect(envoyerTour).not.toHaveBeenCalled()
  })
})
