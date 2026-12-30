import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  detectRawSleep,
  detectBlindFixLoop,
  requireProofBeforeGreen,
  requireMotionProofForAnimationDiff,
  requireVisualProofForFrontDiff,
  runHooks
} from './hooks'
import {
  createDefaultHookBus,
  estEchecDeVerification,
  fichiersEditesApresEchec
} from '../hooks/default-gate-hooks'
import type { ExecutionEvidence } from '../providers/types'

// Fixtures construites par concaténation : ce sont des DONNÉES de test du détecteur,
// pas de vrais sleeps — la concat évite que le hook anti-flaky statique se déclenche ici.
const SLEEP = 'Start-' + 'Sleep'
const DELAY = 'Task.' + 'Delay'

describe('hooks déterministes in-app (repro kit)', () => {
  it('anti-flaky : flag un sleep brut ajouté, ignore l’escape sleep-ok', () => {
    const diff = [
      '+++ b/x.ps1',
      `+${SLEEP} -Seconds 5`,
      `+${SLEEP} -Milliseconds 2000`,
      `+await ${DELAY}(3000)`,
      `+${SLEEP} -Milliseconds 200`, // < 1000 -> OK
      `+${SLEEP} -Seconds 30 # sleep-ok: attente reseau bornee`, // escape
      `-${SLEEP} -Seconds 9` // ligne SUPPRIMEE -> pas flaggee
    ].join('\n')
    const v = detectRawSleep(diff)
    expect(v).toHaveLength(3)
    expect(v.every((x) => x.hook === 'anti-flaky')).toBe(true)
  })

  it('fix-gate : block sur édits répétés sans cause, laisse passer avec cause', () => {
    const v = detectBlindFixLoop({ 'a.ts': 3, 'b.ts': 5, 'c.ts': 2 }, { 'b.ts': true })
    expect(v.map((x) => x.detail).join(' ')).toContain('a.ts')
    expect(v.some((x) => x.detail.includes('b.ts'))).toBe(false) // cause présente
    expect(v.some((x) => x.detail.includes('c.ts'))).toBe(false) // sous le seuil
  })

  // tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb : le refus ne disait pas le geste qui le leve,
  // la reparation l'a recu 2 fois sans agir. Le refus doit nommer le fichier ET le commentaire a y deposer.
  it('fix-gate : le refus dit le geste de sortie (fichier + fix-ok)', () => {
    const [v] = detectBlindFixLoop({ 'src/main/juge/objections-juge.ts': 4 })
    expect(v.detail).toMatch(/pour lever ce refus, dépose dans src\/main\/juge\/objections-juge\.ts un commentaire `fix-ok: /)
  })

  // Un fichier supprimé par le run ne peut plus porter la ligne `fix-ok:` : le refus doit dire aussi la
  // voie qui marche sans fichier, nommer la cause dans la réponse.
  it('fix-gate : le refus nomme aussi la voie de la réponse, pour un fichier supprimé', () => {
    const [v] = detectBlindFixLoop({ 'src/main/sonde-supprimee.ts': 4 })
    expect(v.detail).toMatch(/nomme sa cause dans ta réponse : `CausalHypothesis: src\/main\/sonde-supprimee\.ts/)
  })

  it('done-without-proof : refuse le green sans preuve, passe avec ≥1 preuve', () => {
    expect(requireProofBeforeGreen(0)).toHaveLength(1)
    expect(requireProofBeforeGreen(2)).toHaveLength(0)
  })

  it('runHooks : agrège et reste vide quand tout est propre', () => {
    expect(runHooks({ producedDiff: '+const x = 1', editsByFile: { 'a.ts': 1 } })).toEqual([])
    expect(runHooks({ requireProof: true, evidenceOkCount: 0 })).toHaveLength(1)
  })
})

/**
 * REGRESSION trouvee par un SCOUT de l'agent Autowin (2026-07-28), verifiee avant correction.
 *
 * `detectRawSleep` filtrait d'abord les lignes ajoutees, PUIS numerotait avec l'index du tableau
 * FILTRE. Des qu'un diff contient du contexte, des suppressions ou un en-tete — c'est-a-dire tout
 * diff unifie reel — le numero rapporte ne designe AUCUNE ligne du diff. Le pointeur de violation
 * envoie donc l'utilisateur au mauvais endroit, ce qui est pire qu'une absence de numero.
 */
describe('detectRawSleep — le numero de ligne doit designer le VRAI diff', () => {
  it('compte les lignes de contexte qui precedent', () => {
    const diff = ['--- a/x.ps1', '+++ b/x.ps1', ' inchangee', '+Start-Sleep 5'].join('\n')
    const [violation] = detectRawSleep(diff)
    expect(violation).toBeDefined()
    // La ligne fautive est la 4e du diff, pas la 1re des lignes ajoutees.
    expect(violation.line).toBe(4)
  })

  it('compte aussi les SUPPRESSIONS', () => {
    const diff = [' contexte', '-ancienne', '+Thread.Sleep(5000)'].join('\n')
    expect(detectRawSleep(diff)[0].line).toBe(3)
  })

  it('reste juste avec plusieurs violations dispersees', () => {
    const diff = [' a', '+Start-Sleep 3', ' b', ' c', '+Task.Delay(9999)'].join('\n')
    expect(detectRawSleep(diff).map((v) => v.line)).toEqual([2, 5])
  })
})

/**
 * KAIZEN (2026-08-21). Defaut de PROCESS observe : le run `accueil-widgets` (remake du
 * fond d'ecran de l'Accueil) est passe le gate `done-without-proof` avec un simple exit-code de
 * test unitaire, puis s'est ferme `degraded` — l'utilisateur a du signaler lui-meme que le rendu
 * n'allait pas. La lecon retenue dans la conversation ("une modif front ne se valide que par une
 * capture reellement lue") n'etait PAS opposable, faute d'exister en CODE deterministe.
 *
 * Ce test est ecrit ROUGE avant la correction.
 */
describe('visual-proof : un diff de RENDU exige une preuve visuelle, pas un exit-code', () => {
  const frontDiff = [
    '--- a/x',
    '+++ b/src/renderer/src/components/home-decor-scene.ts',
    '+const bg = 1'
  ].join('\n')

  it('block quand le diff touche le rendu et qu aucune preuve visuelle n est observee', () => {
    const v = requireVisualProofForFrontDiff(frontDiff, 0)
    expect(v).toHaveLength(1)
    expect(v[0].hook).toBe('visual-proof-missing')
    expect(v[0].detail).toContain('home-decor-scene.ts')
  })

  it('laisse passer des qu une preuve visuelle est observee', () => {
    expect(requireVisualProofForFrontDiff(frontDiff, 1)).toEqual([])
  })

  // ENTREES QUI DOIVENT FAIRE ECHOUER CE TEST SI LA CORRECTION EST FAUSSE (detection trop large) :
  // un diff de test seul, un diff main/, un diff sans fichier front.
  it('n exige rien sur un diff qui ne touche AUCUN fichier de rendu', () => {
    const testOnly = [
      '+++ b/src/renderer/src/components/home-decor-scene.test.ts',
      '+expect(1).toBe(1)'
    ].join('\n')
    const mainOnly = ['+++ b/src/main/gates/hooks.ts', '+const x = 1'].join('\n')
    expect(requireVisualProofForFrontDiff(testOnly, 0)).toEqual([])
    expect(requireVisualProofForFrontDiff(mainOnly, 0)).toEqual([])
  })

  it('n exige rien pour une aide aux tests, mais toujours pour un écran au nom voisin', () => {
    const diff = (nom: string): string => `+++ b/src/renderer/src/components/${nom}\n+const x = 1`
    for (const aide of ['chat-view-ctx.test-helpers.ts', 'ChatView.harness.tsx'])
      expect(requireVisualProofForFrontDiff(diff(aide), 0), aide).toEqual([])
    for (const ecran of ['test-helpers.tsx', 'HarnessView.tsx', 'chat-view-ctx.ts'])
      expect(requireVisualProofForFrontDiff(diff(ecran), 0), ecran).toHaveLength(1)
  })

  it('runHooks : le hook visuel reste INACTIF par defaut (zero regression sur les runs existants)', () => {
    expect(runHooks({ producedDiff: frontDiff })).toEqual([])
    expect(
      runHooks({ producedDiff: frontDiff, requireVisualProof: true, visualProofOkCount: 0 })
    ).toHaveLength(1)
    expect(
      runHooks({ producedDiff: frontDiff, requireVisualProof: true, visualProofOkCount: 1 })
    ).toEqual([])
  })
})

/**
 * KAIZEN (2026-08-28). Defaut de PROCESS mesure : le chantier « spinner » a
 * livre une animation declaree correcte sur la foi d'un `tsc` vert et d'une capture PNG FIXE. Une
 * image immobile ne peut pas dire si ce qu'elle montre tourne — c'est l'utilisateur qui a du
 * signaler « c'est cense bouger, la il est static », puis refuter d'un « nn » l'hypothese de cause
 * qui a suivi. Le fil s'est arrete sans verdict.
 *
 * `visual-proof` ne suffisait pas : une capture fixe SATISFAIT ce gate tout en etant aveugle a la
 * chose meme qui etait demandee. Un diff qui touche une ANIMATION exige donc une preuve d'un autre
 * genre — `ui-capture --motion`, qui mesure la fraction de pixels changeant entre frames.
 *
 * Ce test est ecrit ROUGE avant la correction.
 */
describe('motion-proof : un diff d ANIMATION exige une preuve de MOUVEMENT', () => {
  const diffAnimation = [
    '--- a/x',
    '+++ b/src/renderer/src/assets/theme.css',
    '+@keyframes aw-orbit-a { to { transform: rotate(360deg) } }'
  ].join('\n')

  it('block quand le diff introduit une animation sans preuve de mouvement', () => {
    const v = requireMotionProofForAnimationDiff(diffAnimation, 0)
    expect(v).toHaveLength(1)
    expect(v[0].hook).toBe('motion-proof-missing')
    expect(v[0].detail).toContain('theme.css')
    // Le motif doit NOMMER l'instrument : un gate qui bloque sans dire par quoi le lever renvoie
    // le producteur exactement la ou le chantier spinner s'est arrete.
    expect(v[0].detail).toContain('--motion')
  })

  it('reconnait aussi une propriete animation/transition, pas seulement @keyframes', () => {
    const parPropriete = [
      '+++ b/src/renderer/src/components/Spinner.tsx',
      '+  animation: spin 1s linear infinite'
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(parPropriete, 0)).toHaveLength(1)
  })

  it('laisse passer des qu une preuve de mouvement est observee', () => {
    expect(requireMotionProofForAnimationDiff(diffAnimation, 1)).toEqual([])
  })

  // ENTREES QUI DOIVENT FAIRE ECHOUER CE TEST SI LA DETECTION EST TROP LARGE.
  it('n exige rien d un diff de rendu SANS animation — une capture fixe y suffit', () => {
    const sansAnimation = [
      '+++ b/src/renderer/src/components/HomeView.tsx',
      '+const titre = "Accueil"'
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(sansAnimation, 0)).toEqual([])
  })

  it('ignore une animation touchee dans un fichier de TEST', () => {
    const test = [
      '+++ b/src/renderer/src/components/Spinner.test.tsx',
      '+  animation: spin 1s linear infinite'
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(test, 0)).toEqual([])
  })

  // fix-ok: ANIMATION_AJOUTEE (hooks.ts) prenait une mention enumeree des mots-cles (suivie de « , » « ) » ou « | ») pour une declaration ; mesure : l'ancien motif refuse ces deux entrees, le nouveau non, et refuse toujours @keyframes et transition reels
  // Faux positif mesure le 2026-10-16 : ajouter une vue a la liste de la consigne
  // de pipeline-discipline.ts a fait refuser le run, parce que la MEME ligne source cite les
  // mots-cles entre parentheses. Une mention enumeree n'a pas de valeur : elle ne declare rien.
  it('ignore une MENTION enumeree des mots-cles (texte de consigne), sans valeur declaree', () => {
    const mention = [
      '+++ b/src/main/orchestration/pipeline-discipline.ts',
      '+PREUVE DE MOUVEMENT : si ce que tu changes est ANIME (@keyframes, animation:, transition:), cette capture ne suffit PAS'
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(mention, 0)).toEqual([])
  })

  // Meme faux positif, deuxieme forme (2026-10-16) : la ligne qui DEFINIT le motif
  // enumere les mots-cles separes par « | ». Toute retouche du detecteur le faisait se refuser
  // lui-meme. On lit la VRAIE ligne du source pour que le test suive le motif s'il change.
  it('ignore la ligne qui DEFINIT le motif (alternative « | »), et bloque toujours @keyframes reel', () => {
    const source = readFileSync(new URL('./hooks.ts', import.meta.url), 'utf8').split(/\r?\n/)
    const ligneDuMotif =
      source[source.findIndex((l) => l.startsWith('const ANIMATION_AJOUTEE')) + 1]
    expect(ligneDuMotif).toContain('@keyframes|')
    const definition = ['+++ b/src/main/gates/hooks.ts', `+${ligneDuMotif}`].join('\n')
    expect(requireMotionProofForAnimationDiff(definition, 0)).toEqual([])
    const vraieRegle = [
      '+++ b/src/main/gates/hooks.ts',
      '+const css = `@keyframes tourne { to {} }`'
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(vraieRegle, 0)).toHaveLength(1)
  })

  it('bloque toujours une VRAIE declaration dans un fichier .ts (style en objet, sans capture)', () => {
    const styleObjet = [
      '+++ b/src/renderer/src/styles/carte.ts',
      "+  transition: 'opacity 0.2s ease',"
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(styleObjet, 0)).toHaveLength(1)
  })

  it('ignore une ligne SUPPRIMEE — retirer une animation ne demande pas de prouver qu elle bouge', () => {
    const suppression = [
      '+++ b/src/renderer/src/assets/theme.css',
      '-  animation: spin 1s linear infinite'
    ].join('\n')
    expect(requireMotionProofForAnimationDiff(suppression, 0)).toEqual([])
  })

  it('runHooks : le hook mouvement reste INACTIF par defaut (zero regression)', () => {
    expect(runHooks({ producedDiff: diffAnimation })).toEqual([])
    expect(
      runHooks({ producedDiff: diffAnimation, requireMotionProof: true, motionProofOkCount: 0 })
    ).toHaveLength(1)
    expect(
      runHooks({ producedDiff: diffAnimation, requireMotionProof: true, motionProofOkCount: 1 })
    ).toEqual([])
  })
})

// Chemin « style Windows » construit a l'execution : evite toute ambiguite d'echappement.
const win = (p: string): string => p.split('/').join(String.fromCharCode(92))

describe('fix-gate : les chemins Windows et POSIX designent le MEME fichier', () => {
  it('agrege les variantes de separateur avant de compter le seuil', () => {
    const violations = detectBlindFixLoop({
      [win('src/main/x.ts')]: 2,
      'src/main/x.ts': 1
    })
    expect(violations).toHaveLength(1)
    expect(violations[0].detail).toContain('src/main/x.ts')
  })

  it('un jeton de cause depose sous une variante de chemin dedouane le fichier', () => {
    expect(detectBlindFixLoop({ [win('src/main/x.ts')]: 3 }, { 'src/main/x.ts': true })).toEqual([])
  })

  it('runHooks : meme agregation vue depuis l entree publique', () => {
    expect(runHooks({ editsByFile: { [win('a/b.ts')]: 2, 'a/b.ts': 1 } })).toHaveLength(1)
  })
})

// Tour 82a4f5d1-d92f-4d73-9f6f-cac70db65ecb : le refus a compte le meme fichier sous
// « D:/AutoWinOS/src/main/orchestration/orchestrator.ts » (08:52:58) puis « src/main/juge/objections-juge.ts »
// (09:06:41) ; le jeton fix-ok depose sous le chemin court ne dedouanait pas le chemin absolu.
describe('fix-gate : chemin absolu et chemin relatif au depot designent le MEME fichier', () => {
  const abs = `${process.cwd().split(String.fromCharCode(92)).join('/')}/src/main/x.ts`

  it('agrege le chemin absolu avec le chemin relatif avant de compter le seuil', () => {
    const violations = detectBlindFixLoop({ [abs]: 2, 'src/main/x.ts': 1 })
    expect(violations).toHaveLength(1)
  })

  it('un jeton depose sous le chemin relatif dedouane le compte du chemin absolu', () => {
    expect(detectBlindFixLoop({ [abs]: 4 }, { 'src/main/x.ts': true })).toEqual([])
  })
})

/**
 * Fix-gate ne compte les retouches d'un même fichier qu'APRÈS un échec de vérification (test,
 * typecheck, lint ou refus du contrôle final), afin qu'une construction normale en plusieurs
 * étapes ne déclenche plus de faux blocage.
 *
 * Entrées qui feraient échouer ces tests si la correction était fausse :
 * - 4 édits d'un fichier avec `apresEchecVerification: false` (échoue si `detectBlindFixLoop` ignore le drapeau) ;
 * - 3 édits suivis d'un `vitest` vert (`ok: true`) sans échec préalable dans `createDefaultHookBus`
 *   (échoue si `syncGateHooksHandler` compte encore les édits de construction) ;
 * - 3 édits de construction + 1 échec de vérification + 2 édits de reprise (échoue si les édits avant
 *   l'échec sont encore additionnés à ceux d'après) ;
 * - jumeau : 1 échec de vérification (test, typecheck, lint ou refus du contrôle final) + 3 édits
 *   sans cause (échoue si la correction désarme fix-gate de façon inconditionnelle).
 */
describe('fix-gate : ne compter les retouches qu’après un échec de vérification', () => {
  const edit = (fichier: string): ExecutionEvidence => ({
    type: 'Edit',
    kind: 'mutation',
    status: 'ok',
    ok: true,
    summary: 'edit',
    paths: [fichier]
  })
  const verif = (command: string, ok: boolean, exitCode = ok ? 0 : 1): ExecutionEvidence => ({
    type: 'command_execution',
    kind: 'verification',
    status: ok ? 'done' : 'failed',
    ok,
    command,
    exitCode,
    summary: `${command} exit=${exitCode}`
  })

  it('detectBlindFixLoop et runHooks : 3+ édits sans échec préalable ne bloquent pas', () => {
    expect(detectBlindFixLoop({ 'src/main/a.ts': 4 }, {}, 3, () => true, false)).toEqual([])
    expect(
      runHooks({ editsByFile: { 'src/main/a.ts': 4 }, apresEchecVerification: false })
    ).toEqual([])
  })

  it('jumeau : avec échec préalable, 3+ édits sans cause bloquent toujours', () => {
    expect(detectBlindFixLoop({ 'src/main/a.ts': 3 }, {}, 3, () => true, true)).toHaveLength(1)
    expect(
      runHooks({ editsByFile: { 'src/main/a.ts': 3 }, apresEchecVerification: true })
    ).toHaveLength(1)
    expect(
      runHooks({
        editsByFile: { 'src/main/a.ts': 3 },
        causeTokensByFile: { 'src/main/a.ts': true },
        apresEchecVerification: true
      })
    ).toEqual([])
  })

  it('estEchecDeVerification reconnaît test, typecheck, lint et refus du contrôle final, pas un succès ni un Edit raté', () => {
    expect(estEchecDeVerification(verif('npx vitest run a.test.ts', false, 1))).toBe(true)
    expect(estEchecDeVerification(verif('npm run typecheck', false, 2))).toBe(true)
    expect(estEchecDeVerification(verif('npm run lint', false, 1))).toBe(true)
    expect(
      estEchecDeVerification({
        type: 'gate_refusal',
        kind: 'other',
        status: 'blocked',
        ok: false,
        summary: 'Refus du contrôle final : test rouge'
      })
    ).toBe(true)
    expect(estEchecDeVerification(verif('npx vitest run a.test.ts', true, 0))).toBe(false)
    expect(
      estEchecDeVerification({
        type: 'Edit',
        kind: 'mutation',
        status: 'failed',
        ok: false,
        summary: 'old_string introuvable',
        path: 'src/main/a.ts'
      })
    ).toBe(false)
  })

  it('fichiersEditesApresEchec ignore les édits de construction et ne compte que ceux après l’échec', () => {
    const constructionSeule = [
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      verif('npx vitest run a.test.ts', true)
    ]
    expect(fichiersEditesApresEchec(constructionSeule)).toEqual({})

    const troisAvantDeuxApres = [
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      verif('npm run typecheck', false, 2),
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      verif('npm run typecheck', true, 0)
    ]
    expect(fichiersEditesApresEchec(troisAvantDeuxApres)).toEqual({ 'src/main/a.ts': 2 })

    const troisApresEchec = [
      edit('src/main/a.ts'),
      verif('npm run lint', false, 1),
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      edit('src/main/a.ts'),
      verif('npm run lint', true, 0)
    ]
    expect(fichiersEditesApresEchec(troisApresEchec)).toEqual({ 'src/main/a.ts': 3 })
  })

  it('bus pre-green : 4 édits en construction normale passent, 3 édits après échec sans cause bloquent', async () => {
    const bus = createDefaultHookBus(async () => ({ exitCode: 0 }))
    const sansEchec = await bus.run('pre-green', {
      task: 'construis la fonctionnalité',
      cwd: 'D:\\depot',
      requireProof: true,
      evidenceOkCount: 1,
      evidence: [
        edit('src/main/construction.ts'),
        edit('src/main/construction.ts'),
        edit('src/main/construction.ts'),
        edit('src/main/construction.ts'),
        verif('npx vitest run', true)
      ],
      editsByFile: { 'src/main/construction.ts': 4 },
      fichiersTouchesAvantLeRun: []
    })
    expect(sansEchec.reasons.join(' ')).not.toContain('fix-gate')

    const apresEchec = await bus.run('pre-green', {
      task: 'corrige le bug',
      cwd: 'D:\\depot',
      requireProof: true,
      evidenceOkCount: 1,
      evidence: [
        verif('npx vitest run', false),
        edit('src/main/reprise.ts'),
        edit('src/main/reprise.ts'),
        edit('src/main/reprise.ts'),
        verif('npx vitest run', true)
      ],
      editsByFile: { 'src/main/reprise.ts': 3 },
      fichiersTouchesAvantLeRun: []
    })
    expect(apresEchec.blocked).toBe(true)
    expect(apresEchec.reasons.join(' ')).toContain('fix-gate')
  })

  it('bus pre-green : mentionner « contrôle final » ou « hook fix-gate » dans la tâche ou le résumé ne vaut pas refus préalable', async () => {
    const bus = createDefaultHookBus(async () => ({ exitCode: 0 }))
    const proseSansRefus = await bus.run('pre-green', {
      task: 'Ne compter les retouches qu’après un échec de vérification ou un refus du contrôle final (hook fix-gate)',
      output: 'Le blocage au contrôle final a été ajusté sans faux positif.',
      cwd: 'D:\\depot',
      requireProof: true,
      evidenceOkCount: 1,
      evidence: [
        edit('src/main/construction.ts'),
        edit('src/main/construction.ts'),
        edit('src/main/construction.ts'),
        edit('src/main/construction.ts'),
        verif('npx vitest run', true)
      ],
      editsByFile: { 'src/main/construction.ts': 4 },
      fichiersTouchesAvantLeRun: []
    })
    expect(proseSansRefus.reasons.join(' ')).not.toContain('fix-gate')

    // Jumeau : un vrai passage [RÉPARATION 1] après refus du contrôle final arme bien le compteur.
    const apresRefusReel = await bus.run('pre-green', {
      task: '[RÉPARATION 1] Le gate a bloqué : test rouge',
      cwd: 'D:\\depot',
      requireProof: true,
      evidenceOkCount: 1,
      evidence: [
        edit('src/main/reprise.ts'),
        edit('src/main/reprise.ts'),
        edit('src/main/reprise.ts'),
        verif('npx vitest run', true)
      ],
      editsByFile: { 'src/main/reprise.ts': 3 },
      fichiersTouchesAvantLeRun: []
    })
    expect(apresRefusReel.blocked).toBe(true)
    expect(apresRefusReel.reasons.join(' ')).toContain('fix-gate')
  })
})
