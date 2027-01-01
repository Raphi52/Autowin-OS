import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import {
  appels,
  appelUnique,
  chercher,
  evaluer,
  lireLeCode,
  nomDe,
  nomDonneA
} from '../app/structure-du-code.test-helpers'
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
const pilote = lireLeCode('src/main/agent-pilot/agent-pilot.ts')
const relances = lireLeCode('src/main/agent-pilot/relances-du-tour.ts')
const fonctionDe = (code: ts.SourceFile, nom: string): ts.FunctionDeclaration => {
  const [trouvee] = chercher(code, ts.isFunctionDeclaration).filter((f) => f.name?.text === nom)
  expect(trouvee, `${nom} absent de ${code.fileName}`).toBeDefined()
  return trouvee!
}

/** Motif rendu par chaque contrôle, lu dans son corps (`motif: '…'`). */
function motifDe(nom: string): string {
  const [motif] = chercher(fonctionDe(relances, nom), ts.isPropertyAssignment)
    .filter((propriete) => propriete.name.getText() === 'motif')
    .map((propriete) => evaluer(propriete.initializer))
  expect(motif, `${nom} : aucun motif`).toBeTruthy()
  return String(motif)
}

/** Les contrôles de fond de `relanceDeFin`, dans l'ordre de la chaîne `a(…) ?? b(…) ?? …`. */
function ordreDuFond(): string[] {
  const maillons = (noeud: ts.Expression): string[] =>
    ts.isBinaryExpression(noeud) && noeud.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken
      ? [...maillons(noeud.left), ...maillons(noeud.right)]
      : [ts.isCallExpression(noeud) ? nomDe(noeud.expression) : `hors chaîne : ${noeud.getText()}`]
  const chaines = chercher(fonctionDe(relances, 'relanceDeFin'), ts.isVariableDeclaration)
    .map((variable) => (variable.initializer ? maillons(variable.initializer) : []))
    .filter((chaine) => chaine.length > 1)
  expect(chaines).toHaveLength(1)
  return chaines[0]!
}

/** Les textes et motifs de recherche assez longs pour signer un code recopié, noms et mise en page exclus. */
const signatures = (code: ts.Node): string[] =>
  chercher(
    code,
    (n): n is ts.LiteralLikeNode | ts.RegularExpressionLiteral =>
      ts.isStringLiteralLike(n) || ts.isRegularExpressionLiteral(n) || ts.isTemplateHead(n)
  )
    .map((n) => n.text)
    .filter((texte) => texte.length >= 20 && !/^\.{1,2}\//u.test(texte))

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
    for (const nom of ['relanceDeFin', 'relanceApresRemember'])
      expect(nomDonneA(appelUnique(pilote, nom)), nom).toBeTruthy()
  })

  // [fonction, son module, qui l'appelle]
  it.each([
    ['appelDuModele', 'envoi-du-tour', 'agent-pilot'],
    ['iterationDuTour', 'iteration-du-tour', 'envoi-du-tour'],
    ['reprendreApresErreur', 'reprise-apres-erreur', 'envoi-du-tour'],
    ['reinjecterLesDirectivesTardives', 'reponse-du-tour', 'agent-pilot'],
    ['executerLesCommandes', 'execution-des-commandes', 'agent-pilot'],
    ['relanceDeFin', 'relances-du-tour', 'agent-pilot']
  ])('%s vit dans %s, et chat() n’en garde aucune copie', (nom, module, appelant) => {
    const code = lireLeCode(`src/main/agent-pilot/${module}.ts`)
    fonctionDe(code, nom)
    expect(appels(lireLeCode(`src/main/agent-pilot/${appelant}.ts`), nom).length).toBeGreaterThan(0)
    // Une copie garde ses fonctions internes ou ses textes, quels que soient sa mise en page et son ordre.
    const internes = chercher(code, ts.isVariableDeclaration)
      .filter((v) => v.initializer && ts.isArrowFunction(v.initializer))
      .map((v) => v.name.getText())
    const auPilote = chercher(pilote, ts.isVariableDeclaration).map((v) => v.name.getText())
    expect(internes.filter((interne) => auPilote.includes(interne))).toEqual([])
    const textes = new Set(signatures(code))
    // chat() écrit lui-même cet en-tête UNE fois, pour les consignes reçues avant l'appel : une copie en ferait deux.
    const partages = module === 'reponse-du-tour' ? [expect.stringMatching(/^UTILISATEUR /u)] : []
    expect(signatures(pilote).filter((texte) => textes.has(texte))).toEqual(partages)
  })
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
