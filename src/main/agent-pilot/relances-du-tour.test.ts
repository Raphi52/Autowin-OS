import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { ContexteDuTour } from './contexte-du-tour'
import { etatInitialDuTour, type EtatDuTour } from './etat-du-tour'
import {
  consignesDuBudget,
  relanceApresRemember,
  relanceDeFin,
  relanceQuestionSansLecture,
  relanceTourMuet
} from './relances-du-tour'
import { RELANCE_CONCLUSION_ABSENTE } from './issue-des-commandes'

/**
 * La boucle d'itérations de AgentPilot.chat() vit dans `agent-pilot/*.ts` (lot 4) :
 * envoi au modèle, reprise après erreur, lecture de la réponse, exécution des `<cmd>` et relances.
 * chat() ne garde que l'envoi de la relance ; l'ORDRE des contrôles vit avec eux (`relanceDeFin`).
 *
 * Ce que le typage ne voit pas, et que ce fichier refuse :
 * - deux contrôles échangés : l'ordre décide quelle relance part quand plusieurs s'appliquent
 *   (« corrige, puis poursuis » AVANT l'aveu d'échec, une lecture manquante AVANT toute réécriture).
 *   Entrée qui fait échouer le premier test : `relanceEchecTaise(tour) ??` remonté au-dessus de
 *   `relanceCorrectionApresEchec(tour, echecTu) ??` dans relances-du-tour.ts.
 * - une copie laissée dans agent-pilot.ts au lieu de l'appel au module. Entrée qui fait échouer le
 *   deuxième : `const repartirSansSession = (): void => {` encore écrit dans agent-pilot.ts.
 */
const lire = (chemin: string): string => readFileSync(chemin, 'utf8').replace(/\r\n/g, '\n')
const pilote = (): string => lire(join(__dirname, 'agent-pilot.ts'))
const relances = (): string => lire(join(__dirname, 'relances-du-tour.ts'))

/** Motif rendu par chaque contrôle, lu dans son corps (`motif: '…'`). */
function motifDe(nom: string): string {
  const texte = relances()
  const debut = texte.indexOf(`export function ${nom}(`)
  expect(debut, `${nom} absent de relances-du-tour.ts`).toBeGreaterThan(-1)
  const motif = texte.slice(debut, texte.indexOf('\n}\n', debut)).match(/motif: '([a-z-]+)'/u)
  expect(motif, `${nom} : aucun motif`).not.toBeNull()
  return motif?.[1] ?? ''
}

/** Les contrôles de fond de `relanceDeFin`, dans l'ordre de la chaîne `a(…) ?? b(…) ?? …`. */
function ordreDuFond(): string[] {
  const texte = relances()
  const debut = texte.indexOf('  const fond =\n')
  expect(debut, 'chaîne absente de relances-du-tour.ts').toBeGreaterThan(-1)
  const lignes = texte.slice(debut).split('\n').slice(1)
  const derniere = lignes.findIndex((ligne) => !ligne.trimEnd().endsWith('??'))
  return lignes
    .slice(0, derniere + 1)
    .map((ligne) => ligne.match(/^\s*(relance[A-Z]\w*)\(/u)?.[1] ?? `ligne hors chaîne : ${ligne}`)
}

describe('relances de fin d’itération sorties de chat() (conv-1580, lot 4)', () => {
  // Ordre d'avant, deux contrôles remontés : une question ou un chiffre sans lecture fait relire, donc
  // refaire la réponse. Derniers, ils la faisaient refaire APRÈS une réécriture de forme ou d'aveu
  // (43 tours en 30 jours). La page HTML ouverte n'y est plus : elle se referme sans le modèle.
  it('le fond passe dans cet ordre, et la mise en forme n’y est pas', () => {
    expect(ordreDuFond().map(motifDe)).toEqual([
      'commande-illisible',
      'muted-turn',
      'outil-pretendu-absent',
      'annonce-sans-action',
      'correction-apres-echec',
      'question-sans-lecture',
      'chiffre-non-verifie',
      'echec-taise',
      'geste-rendu',
      'preuve-absente',
      'preuve-promise'
    ])
    expect(pilote()).toContain('relanceDeFin(tour, { blocsIllisibles, texteProvider, reponse })')
    expect(pilote()).toContain('relanceApresRemember(tour, reponse)')
  })

  const DEPLACES: Array<[string, string, string]> = [
    ['envoi-du-tour.ts', 'appelDuModele', 'const repartirSansSession = (): void => {'],
    [
      'iteration-du-tour.ts',
      'iterationDuTour',
      'const retirerLaReponse = (remplacee: boolean): void => {'
    ],
    [
      'reprise-apres-erreur.ts',
      'reprendreApresErreur',
      'const promptTropLong = /prompt is too long|prompt too long/i.test(message)'
    ],
    [
      'reponse-du-tour.ts',
      'reinjecterLesDirectivesTardives',
      'const lateDirectives = drainDirectives'
    ],
    ['execution-des-commandes.ts', 'executerLesCommandes', 'const closureNotice = deliveryClosed'],
    ['relances-du-tour.ts', 'relanceTourMuet', "'SYSTÈME: tu as agi mais tu n’as rien dit"]
  ]

  it.each(DEPLACES)(
    '%s porte %s, et chat() n’en garde aucune copie',
    async (fichier, nom, repere) => {
      const module = await vi.importActual<Record<string, unknown>>(`./${fichier}`)
      expect(typeof module[nom], `${nom} absent de ${fichier}`).toBe('function')
      expect(lire(join(__dirname, fichier)), `repère absent de ${fichier}`).toContain(repere)
      expect(pilote(), `copie laissée dans agent-pilot.ts : ${repere}`).not.toContain(repere)
    }
  )
})

describe('un contrôle ne mord qu’une fois, et ne touche à rien quand il ne mord pas', () => {
  const etat = (): EtatDuTour =>
    etatInitialDuTour({
      resumeSessionId: undefined,
      compteAuDepart: undefined,
      blocsDuTour: [],
      maxIter: 12,
      conversationId: undefined,
      snapshot: { runs: [] } as unknown as Parameters<typeof etatInitialDuTour>[0]['snapshot']
    })

  const tour = (e: EtatDuTour, demande = 'corrige le panneau'): ContexteDuTour =>
    ({
      etat: e,
      exigerExperienceSoignee: true,
      latestUserMessage: demande,
      history: [],
      catalog: [],
      workspaceDuTour: ''
    }) as unknown as ContexteDuTour
  const fin = (e: EtatDuTour, demande?: string): ReturnType<typeof relanceDeFin> =>
    relanceDeFin(tour(e, demande), {
      blocsIllisibles: [],
      texteProvider: e.visibleTextThisTurn,
      reponse: e.visibleTextThisTurn
    })

  it('tour muet : relance, crédit consommé, puis plus rien', () => {
    const e = etat()
    expect(relanceTourMuet(tour(e))).toBeUndefined()
    expect(e.conclusionRecoveryAvailable).toBe(true)
    e.anyActionExecuted = true
    const relance = relanceTourMuet(tour(e))
    expect(relance?.motif).toBe('muted-turn')
    expect(relance?.consignes[0]).toContain('exit codes')
    expect(e.conclusionRecoveryAvailable).toBe(false)
    expect(e.relanceDeFormeUtilisee).toBe(true)
    expect(relanceTourMuet(tour(e))).toBeUndefined()
  })

  /*
   * Un tour qui a modifié des fichiers par les outils natifs du modèle (Edit, Write, Bash qui
   * écrit) a AGI autant qu'un `<cmd>` : l'utilisateur attend le bloc de fin. Vécu : trois tours de
   * suite livrés en code sans « ✅ Fait », parce que la garde ne regardait que les commandes de l'app.
   */
  describe('bloc de fin', () => {
    const prose = 'J’ai retiré les trois panneaux, les tests passent.'
    const avec = (champs: Partial<EtatDuTour>, texte = prose): EtatDuTour =>
      Object.assign(etat(), { visibleTextThisTurn: texte, anySpokenText: true }, champs)

    it.each<[string, Partial<EtatDuTour>]>([
      ['une lecture du disque', { anyReadExecuted: true }],
      ['un outil appelé qui n’écrit rien', { anyActionExecuted: true }],
      [
        'une clôture déjà posée par une page',
        { changementCeTour: true, cloturePoseeDansLeFil: true }
      ]
    ])('non demandé après %s', (_cas, champs) => {
      expect(fin(avec(champs))).toBeUndefined()
    })

    it.each<[string, Partial<EtatDuTour>]>([
      ['une commande de l’app qui écrit', { changementCeTour: true }],
      ['un fichier modifié par le modèle', { actionNativeCeTour: true }]
    ])('demandé après %s, une fois', (_cas, champs) => {
      const e = avec(champs)
      expect(fin(e)).toEqual({
        motif: 'conclusion-absente',
        consignes: [expect.stringContaining(RELANCE_CONCLUSION_ABSENTE)],
        remplace: true
      })
      expect(fin(e)).toBeUndefined()
    })

    it('la demande dit ce qui manque exactement', () => {
      const e = avec(
        { changementCeTour: true },
        '✅ Fait : a\n📍 Maintenant : b\n👉 Recommandé : c'
      )
      expect(fin(e)?.consignes[0]).toContain('Constat : il manque « ⏳ Reste à faire ».')
    })

    it('non demandé quand les quatre rubriques sont là', () => {
      const clos = `${prose}\n\n✅ Fait\n1. Panneaux retirés.\n\n📍 Maintenant\nEn place.\n\n⏳ Reste à faire\nRien.\n\n👉 Recommandé\nRelis l’écran.`
      expect(fin(avec({ actionNativeCeTour: true }, clos))).toBeUndefined()
    })

    it('jamais ajouté à un format strict demandé', () => {
      const e = avec({ changementCeTour: true }, '{"ok":true}')
      expect(fin(e, 'corrige puis réponds uniquement en JSON')).toBeUndefined()
    })
  })

  it('une relance de fond emporte la forme et l’échec tu ; la suite ne redemande rien', () => {
    const e = Object.assign(etat(), {
      visibleTextThisTurn: 'Il y a 12 fichiers, voir `src/a.ts`.',
      anySpokenText: true,
      anyActionExecuted: true,
      changementCeTour: true,
      anyActionFailed: true,
      reprisesApresEchecRestantes: 0
    })
    e.commandesEnEchecNonRattrape.add('get_state')
    const relance = fin(e, 'combien de fichiers ?')
    expect(relance?.motif).toBe('chiffre-non-verifie')
    const jointe = relance?.consignes.at(-1) ?? ''
    expect(jointe).toContain('quelle action a échoué')
    expect(jointe).toContain('✅ Fait')
    expect(jointe).toContain('`src/a.ts`')
    // L'échec toujours tu garde son contrôle ; la forme, elle, a eu sa passe.
    e.anyReadExecuted = true
    expect(fin(e, 'combien de fichiers ?')?.motif).toBe('echec-taise')
    expect(fin(e, 'combien de fichiers ?')).toBeUndefined()
  })

  it('question sans lecture : une seule relance', () => {
    const e = etat()
    e.questionPoseeCeTour = true
    expect(relanceQuestionSansLecture(e)?.motif).toBe('question-sans-lecture')
    expect(relanceQuestionSansLecture(e)).toBeUndefined()
  })

  it('budget : annonce à mi-parcours, clôture forcée une fois au dernier appel', () => {
    const e = etat()
    e.iterationLimit = 6
    expect(consignesDuBudget(e, 1)).toEqual([])
    expect(consignesDuBudget(e, 3)[0]).toContain('SYSTÈME — BUDGET DU TOUR : appel 4 sur 6')
    expect(consignesDuBudget(e, 5)[0]).toContain('DERNIÈRE ITÉRATION DE CE TOUR (6/6)')
    expect(consignesDuBudget(e, 5)).toEqual([])
  })

  it('après un dépôt de mémoire : le refus d’abord, la forme avec lui, une seule fois', () => {
    const refuse = Object.assign(etat(), {
      visibleTextThisTurn: 'Je retiens.',
      changementCeTour: true,
      refusRememberAuxiliaire: 'portée manquante'
    })
    refuse.echecsASignaler.set('remember', refuse.refusRememberAuxiliaire)
    refuse.echecsASignaler.set('verify::a.test.ts', 'introuvable')
    const reprise = relanceApresRemember(tour(refuse), 'Je retiens.')
    expect(reprise?.motif).toBe('correction-apres-echec')
    expect(reprise?.consignes[0]).toContain('portée manquante')
    expect(reprise?.consignes[1]).toContain('✅ Fait')
    expect([...refuse.echecsASignaler]).toEqual([['verify::a.test.ts', 'introuvable']])
    expect(refuse.refusRememberAuxiliaire).toBe('portée manquante')
    expect(relanceApresRemember(tour(refuse), 'Je retiens.')).toBeUndefined()

    const depose = Object.assign(etat(), {
      visibleTextThisTurn: 'Je retiens.',
      changementCeTour: true
    })
    expect(relanceApresRemember(tour(depose), 'Je retiens.')?.motif).toBe('conclusion-absente')
    expect(relanceApresRemember(tour(depose), 'Je retiens.')).toBeUndefined()
  })
})
