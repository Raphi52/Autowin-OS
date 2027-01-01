import { describe, expect, it, vi } from 'vitest'
import { AgentPilot } from '../agent-pilot/agent-pilot'
import { PIPELINE_PHASES } from '../../shared/pipeline-phases'
import { matchIntentPhase, normalizeIntent } from './intent-phase-routing'
import { buildChatPilotagePrompt } from '../consignes/chat-pilotage-prompt'
import { classifyRegime, phasesForRegime, regimePhases } from './task-regime'
import { courtCircuiteLeModele, routeSkillRequest } from '../skills/skill-routing'
import { bancOrchestrate, TACHE } from '../commands/banc-orchestrate.test-helpers'

/**
 * ROUTER L'INTENTION VERS UNE PHASE.
 *
 * Demande : « je veux = frame auto, cherches = scout auto, audi[te] = judge auto ». Aujourd'hui il faut
 * NOMMER la phase. MESURÉ sur 248 messages réels : « je veux / j'aimerais / il faut » a lancé une
 * orchestration 3 fois sur 3 — donc `frame, build` au minimum, jamais un cadrage seul.
 *
 * CONTRAINTE EXPLICITE de l'utilisateur : « ça doit servir à tout le monde, faut pas te fixer sur moi ».
 * La table est donc GÉNÉRIQUE (FR + EN, conjugaisons, troncatures) et son corpus ne sert qu'à VALIDER
 * la couverture. Les cas ci-dessous incluent volontairement des formulations que cet utilisateur
 * n'emploie PAS.
 */
describe('normalizeIntent — comparer des intentions, pas des chaînes', () => {
  it('accents, casse, apostrophe typographique et espaces multiples sont neutralisés', () => {
    expect(normalizeIntent('  J’AIMERAIS   ça  ')).toBe("j'aimerais ca")
  })

  it('une chaîne vide reste vide', () => {
    expect(normalizeIntent('   ')).toBe('')
  })
})

describe('famille FRAME — une volonté exprimée, pas un ordre d’exécution', () => {
  const cases = [
    'je veux un bouton réparer dans la popup',
    'je voudrais que ça reprenne sans popup',
    "j'aimerais bien que les changements s'affichent sans redémarrer",
    'J’aimerais un tableau lisible', // apostrophe typographique
    'il faut que ce soit ce qui concerne la conversation seulement',
    'faudrait revoir la barre latérale',
    'ça doit reprendre par défaut',
    'on devrait pouvoir annuler',
    "j'ai besoin d'un indicateur de coût",
    'besoin de voir la durée par phase',
    // Formulations que CET utilisateur n'emploie pas — la table doit servir tout le monde.
    'I want a repair button in the dialog',
    'we need a way to cancel a run',
    'it should remember my last tab',
    'je souhaite pouvoir filtrer les tickets'
  ]
  it.each(cases)('« %s » → frame', (message) => {
    expect(matchIntentPhase(message)?.phase).toBe('frame')
  })
})

describe('famille SCOUT — aucune tâche n’est encore choisie', () => {
  const cases = [
    'cherche ce qui cloche dans le routage',
    'cherches des améliorations au chat',
    'trouve moi une tâche sur les providers',
    'explore les pistes de perf',
    'repère les doublons',
    "qu'est-ce qu'on peut améliorer ici",
    'que faire sur les worktrees',
    'par où on commence',
    'où commencer sur le RAG',
    'what could we improve in the pipeline',
    'find opportunities in the renderer',
    'where do i start with the tickets view',
    'any ideas for the observatory'
  ]
  it.each(cases)('« %s » → scout', (message) => {
    expect(matchIntentPhase(message)?.phase).toBe('scout')
  })
})

describe('famille JUDGE — examiner un livrable qui existe déjà', () => {
  const cases = [
    'audite ce livrable',
    'audi le module de coût', // TRONCATURE réelle de l'utilisateur
    'auditer la portée du Brain',
    'juge la qualité du filtre',
    'évalue ce que ça vaut',
    'relis mon commit',
    "est-ce que c'est bon ?",
    'review this change',

    'vérifie la qualité du rendu'
  ]
  it.each(cases)('« %s » → judge', (message) => {
    expect(matchIntentPhase(message)?.phase).toBe('judge')
  })
})

describe('familles TERRAIN et CLEAN', () => {
  it('préparer une boucle autonome → terrain', () => {
    expect(matchIntentPhase('prépare le terrain pour la boucle')?.phase).toBe('terrain')
    expect(matchIntentPhase('set up the harness')?.phase).toBe('terrain')
  })

  it('nettoyer avant validation → clean', () => {
    expect(matchIntentPhase('nettoie avant de finir')?.phase).toBe('clean')
    expect(matchIntentPhase('fais le ménage')?.phase).toBe('clean')
  })
})

describe('ce qu’il ne faut SURTOUT pas router (le défaut de 2026-07-28)', () => {
  const ignored = [
    'corrige le doublon dans cette box', // action directe : le routage d'action existant s'en charge
    'ajoute un test sur la portée',
    'comment marche le cache de prompt', // question : reste conversationnelle
    'pourquoi ça coûte si cher',
    'dis-moi ce que tu en penses',
    'go',
    'vazy',
    'reprend',
    'merci', // conversation pure
    'framework react ou pas', // « framework » ne doit PAS matcher « frame »
    'le cleanup a échoué', // « cleanup » au milieu, pas une demande de clean
    'je me demande si scout aiderait' // intention CITÉE, pas demandée
  ]
  it.each(ignored)('« %s » → aucune route', (message) => {
    expect(matchIntentPhase(message)).toBeNull()
  })

  it('une intention en MILIEU de phrase n’est pas une demande', () => {
    // Mon premier test se contredisait : il attendait `frame` sur une phrase ou l'intention n'est PAS
    // en tete. Les motifs sont ancres sur `^` — c'est la regle, et elle vaut aussi contre moi.
    expect(matchIntentPhase('avant de coder, je veux dire que audite serait utile')).toBeNull()
    expect(matchIntentPhase('le module que audite regarde')).toBeNull()
  })

  it('un mot qui ENGLOBE l’intention n’est pas l’intention', () => {
    // Bug attrape par ces tests : `frame\w*` matchait « framework », `audi\w*` aurait matche « audio ».
    expect(matchIntentPhase('framework react ou pas')).toBeNull()
    expect(matchIntentPhase('audio du micro cassé')).toBeNull()
    expect(matchIntentPhase('cadrage général du projet')?.phase).toBe('frame')
  })
})

/**
 * L'EFFET RÉEL : ce module ne sert à rien s'il ne change pas les phases jouées. Ces cas passent par
 * `regimePhases`, la fonction que l'orchestrateur consulte vraiment.
 */
describe('effet sur les phases jouées — le gain concret', () => {
  it('AVANT/APRÈS : « je veux X » ne joue plus que le cadrage', () => {
    // Sans intention reconnue, une demande equivalente joue frame+build (regime standard).
    expect(regimePhases('modifie la popup pour ajouter un bouton')).toEqual(['frame', 'build'])
    // Avec l'intention : le cadrage SEUL.
    expect(regimePhases('je veux un bouton réparer dans la popup')).toEqual(['frame'])
  })

  it('« cherche … » ne joue que le scout, pas les cinq phases', () => {
    expect(regimePhases('cherche des améliorations au chat')).toEqual(['scout'])
  })

  it('« audite … » saute les phases d’exécution (le juge est la clôture externe)', () => {
    expect(regimePhases('audite le module de portée')).toEqual([])
  })

  it('une phase NOMMÉE garde la priorité sur l’intention', () => {
    expect(regimePhases('scout je veux des idées')).toEqual(['scout'])
  })

  it('une tâche de complexité CRITIQUE sans intention garde ses quatre phases', () => {
    // Garde anti-regression : le routage d'intention ne doit pas amputer une tache critique.
    // Quatre et non plus cinq : terrain a quitté la chaîne par défaut le 2026-10-15.
    expect(regimePhases('refactor la sécurité de l’authentification')).toEqual([
      'scout',
      'frame',
      'build',
      'clean'
    ])
  })
})

describe('priorité — une phase nommée passe avant l’intention', () => {
  it('la même demande suit son intention, sauf si une phase est nommée devant', () => {
    expect(regimePhases('il faut un bouton réparer dans la popup')).toEqual(['frame'])
    expect(regimePhases('/build il faut un bouton réparer dans la popup')).toEqual(['build'])
  })
})

/**
 * DÉFAUT QUE J'AI INTRODUIT LE MÊME JOUR, trouvé en mesurant le routeur sur 251 messages réels.
 *
 * « c'est bon ca marche, nouvelle demande je veux renderer le .md ici » était classé `judge` : le motif
 * attrapait une SATISFACTION au lieu d'une demande d'audit. Conséquence réelle : phases `[]` → seul le
 * juge tournait, au lieu de construire la nouvelle demande.
 */
describe('« c’est bon » n’est un audit que sous forme INTERROGATIVE', () => {
  it('LE CAS RÉEL : une satisfaction suivie d’une demande n’est PAS un audit', () => {
    expect(
      matchIntentPhase("c'est bon ca marche, nouvelle demande je veux renderer le.md ici")?.phase
    ).not.toBe('judge')
  })

  it('un simple remerciement n’est pas un audit', () => {
    expect(matchIntentPhase("c'est bon merci")).toBeNull()
    expect(matchIntentPhase("c'est bon ca marche")).toBeNull()
  })

  it('la forme INTERROGATIVE reste un audit', () => {
    expect(matchIntentPhase("c'est bon ?")?.phase).toBe('judge')
    expect(matchIntentPhase("est-ce que c'est bon")?.phase).toBe('judge')
    expect(matchIntentPhase("c'est correct ?")?.phase).toBe('judge')
  })

  it('les autres formulations d’audit sont intactes', () => {
    expect(matchIntentPhase('audite le module')?.phase).toBe('judge')
    expect(matchIntentPhase('review this change')?.phase).toBe('judge')
  })
})

/**
 * LIGNE 2 du scout — le court-circuit déterministe ne garde que la demande EXPLICITE.
 * MESURE sur 251 messages : la branche heuristique se déclenchait 8 fois, dont 6 à tort (précision
 * 25 %, rappel 2 %), alors que le modèle décidait correctement 101 fois.
 */
describe('le code ne DEVINE plus qu’il faut orchestrer', () => {
  /** Joue le vrai pilote avec un modèle muet : qui a parlé en premier, le modèle ou le lancement ? */
  async function premierGeste(demande: string): Promise<string[]> {
    const gestes: string[] = []
    const pilote = new AgentPilot(
      {
        send: vi.fn(async () => {
          gestes.push('modèle')
          return { text: 'Bien lu.', provider: 'claude' }
        }),
        describePrompt: () => ({ provider: 'claude', messages: [], transport: 't' }),
        honoursSessionResume: () => false
      } as never,
      { getBinding: () => ({ provider: 'claude', model: 'opus-5' }) } as never,
      {
        catalog: () => [{ name: 'orchestrate', args: {}, description: 'orchestrate' }],
        snapshotForPrompt: async () => ({ tab: 'chat' }),
        exec: async (nom: string) => {
          gestes.push(nom)
          return { ok: true, data: { status: 'succeeded', valid: true, result: 'Livré.' } }
        }
      } as never
    )
    await pilote.chat([{ role: 'user', content: demande }], () => undefined)
    return gestes
  }

  it('une commande EXPLICITE part sans consulter le modèle', async () => {
    expect(courtCircuiteLeModele(routeSkillRequest('/scout trouve les failles'))).toBe(true)
    expect((await premierGeste('/scout trouve les failles'))[0]).toBe('orchestrate')
  })

  it('une action seulement DEVINÉE est lue par le modèle, et rien ne part sans lui', async () => {
    const demande = 'corrige le bouton workflows dans la page chat'
    const devinee = routeSkillRequest(demande)
    expect(devinee?.reason).toBe('workspace-action')
    expect(courtCircuiteLeModele(devinee)).toBe(false)
    expect(courtCircuiteLeModele(undefined)).toBe(false)
    const gestes = await premierGeste(demande)
    expect(gestes[0]).toBe('modèle')
    expect(gestes).not.toContain('orchestrate')
  })
})

/**
 * LIGNE 1 du scout — la phase devient une CAPACITÉ du modèle. Il décidait déjà (101 fois sur 103) mais
 * ne pouvait pas nommer la phase : il devait espérer que l'heuristique devine.
 */
describe('le modèle peut NOMMER la phase', () => {
  const recue = async (args: Record<string, unknown>): Promise<unknown> =>
    (await bancOrchestrate().lancer(args)).moteur[0]

  it('la commande orchestrate déclare un argument `phase`, facultatif', () => {
    const orchestrate = bancOrchestrate()
      .bus.catalog()
      .find((commande) => commande.name === 'orchestrate')
    expect(Object.keys(orchestrate?.args ?? {})).toEqual(expect.arrayContaining(['task', 'phase']))
    expect(orchestrate?.argsFacultatifs).toContain('phase')
  })

  // Toutes les phases canoniques : une copie à la main en avait oublié deux, refusées sans un mot.
  it.each([...PIPELINE_PHASES])('« %s » arrive au moteur devant la tâche', async (phase) => {
    expect(await recue({ phase })).toMatch(new RegExp(`^/${phase} `))
  })

  it('une phase INVENTÉE est ignorée : la tâche part telle quelle', async () => {
    expect(await recue({ phase: 'deploie-tout' })).toBe(await recue({}))
    expect(await recue({})).toMatch(new RegExp(`^${TACHE}`))
  })
})

/**
 * L'EFFET COMPLET : une phase nommée par le modèle doit réellement restreindre les phases jouées.
 */
describe('effet — une phase demandée par le modèle restreint le pipeline', () => {
  it('« /scout … » ne joue que le scout', () => {
    expect(regimePhases('/scout des améliorations au chat')).toEqual(['scout'])
  })

  it('« /judge … » saute les phases d’exécution', () => {
    expect(regimePhases('/judge le module de portée')).toEqual([])
  })

  it('sans préfixe, le régime décide comme avant', () => {
    expect(regimePhases('modifie la popup pour ajouter un bouton')).toEqual(['frame', 'build'])
  })
})

/**
 * ═══ LES CAS DE L'AUDIT DU 2026-07-29 ═══
 *
 * Ces phrases viennent d'un juge EXTERNE qui a exécuté le code, pas de mon imagination. Mes 74 tests
 * étaient verts et ne couvraient que ce que j'avais prévu — c'est le défaut de méthode que ces cas
 * verrouillent.
 */
describe('MAJEUR 1 — la négation ne route PAS comme l’affirmation', () => {
  const nies = [
    'je veux pas de framework',
    'je ne veux pas de cadrage',
    'faudrait pas nettoyer',
    'il ne faut pas nettoyer',
    'on devrait pas faire ça',
    'on ne devrait pas toucher à ça',
    "j'ai pas besoin d'un indicateur",
    'pas besoin de nettoyer',
    "i don't want a new button",
    'we should not clean this up',
    'no need to audit that'
  ]
  it.each(nies)('« %s » → aucune route', (message) => {
    expect(matchIntentPhase(message)).toBeNull()
  })

  it('IMPACT PROUVÉ : la demande de correction n’est plus perdue', () => {
    // AVANT : ['frame'] sans build -> le bug demande n'etait JAMAIS corrige.
    expect(regimePhases('je veux pas de framework, corrige le bug dans auth.ts')).toContain('build')
  })

  it('l’affirmation, elle, route toujours', () => {
    expect(matchIntentPhase('je veux un bouton réparer')?.phase).toBe('frame')
    expect(matchIntentPhase('nettoie avant de finir')?.phase).toBe('clean')
  })
})

describe('MAJEUR 2 — un verbe d’examen exige un COMPLÉMENT', () => {
  const generaux = [
    'reviewer un article scientifique',
    'assess the situation please',
    'evaluer une variable',
    'relis-toi stp',
    'critique de cinéma',
    'jugement dernier'
  ]
  it.each(generaux)('« %s » → aucune route', (message) => {
    expect(matchIntentPhase(message)).toBeNull()
  })

  it('IMPACT PROUVÉ : la correction demandée n’est plus perdue', () => {
    // AVANT : [] -> seul le juge tournait, sur rien.
    expect(
      regimePhases('reviewer un article scientifique, corrige le bug dans auth.ts')
    ).not.toEqual([])
  })

  const vraies = [
    'review this change',

    'évalue ce que ça vaut',
    'relis mon commit',
    'audite ce livrable',
    'audi le module de coût',
    'juge la qualité du filtre'
  ]
  it.each(vraies)('« %s » reste un audit', (message) => {
    expect(matchIntentPhase(message)?.phase).toBe('judge')
  })
})

describe('MAJEUR 3 — les politesses et connecteurs en tête sont tolérés', () => {
  const cases: Array<[string, string]> = [
    ['peux-tu chercher ce qui cloche dans le routage', 'scout'],
    ['pourrais-tu auditer ce module', 'judge'],
    ['stp cherche des améliorations', 'scout'],
    ['stp, cherche des idées sur le chat', 'scout'],
    ['svp nettoie le dossier', 'clean'],
    ['merci de chercher les bugs', 'scout'],
    ['bon, il faut revoir la barre latérale', 'frame'],
    ['alors, je veux un bouton', 'frame'],
    ['du coup il faudrait un test', 'frame'],
    ['hey, trouve moi une piste', 'scout'],
    ['please clean up the old script', 'clean'],
    ['can you find issues in the router', 'scout'],
    ['could you look for improvements', 'scout'],
    ['tu peux chercher ce qui manque', 'scout'],
    ['est-ce que tu peux auditer ce livrable', 'judge']
  ]
  it.each(cases)('« %s » → %s', (message, phase) => {
    expect(matchIntentPhase(message)?.phase).toBe(phase)
  })

  it('deux préambules empilés sont tolérés', () => {
    expect(matchIntentPhase('bon, stp cherche des idées')?.phase).toBe('scout')
  })

  it('un préambule SEUL ne route rien', () => {
    expect(matchIntentPhase('stp')).toBeNull()
    expect(matchIntentPhase('bon, alors')).toBeNull()
  })
})

describe('MAJEUR 4 — deux intentions : on refuse de router plutôt que d’amputer', () => {
  it('« audite ça et corrige ce que tu trouves » ne perd PLUS la correction', () => {
    // AVANT : judge -> phases [] -> la correction disparaissait sans un mot.
    expect(matchIntentPhase('audite ça et corrige ce que tu trouves')).toBeNull()
    expect(regimePhases('audite ça et corrige ce que tu trouves')).toContain('build')
  })

  const composes = [
    'regarde le module et nettoie ce qui traîne',
    'cherche les doublons puis supprime-les',
    'review this and fix the bug',
    'je veux un bouton, et ajoute un test'
  ]
  it.each(composes)('« %s » → aucune route (le régime reprend la main)', (message) => {
    expect(matchIntentPhase(message)).toBeNull()
  })

  it('une intention SEULE route toujours', () => {
    expect(matchIntentPhase('audite ce livrable')?.phase).toBe('judge')
  })
})

describe('MAJEUR 5 — une tâche CRITIQUE n’est plus amputée par une intention', () => {
  it('LE CAS RÉEL : « il faut refactorer toute l’architecture » garde ses quatre phases', () => {
    // AVANT : ['frame'] — « il faut » amputait un refactor d'architecture.
    expect(regimePhases("il faut refactorer toute l'architecture")).toEqual([
      'scout',
      'frame',
      'build',
      'clean'
    ])
  })

  it('même chose sur un signal de sécurité', () => {
    expect(regimePhases("je veux revoir la sécurité de l'authentification")).toHaveLength(4)
  })

  it('une phase NOMMÉE garde le droit de réduire une tâche critique (décision explicite)', () => {
    expect(regimePhases("/frame refactorer toute l'architecture")).toEqual(['frame'])
  })

  it('une tâche NON critique se restreint toujours', () => {
    expect(regimePhases('je veux un bouton réparer dans la popup')).toEqual(['frame'])
  })
})

describe('MINEURS de l’audit', () => {
  it('l’anglais informel est couvert', () => {
    expect(matchIntentPhase('take a look at the router')?.phase).toBe('scout')
    expect(matchIntentPhase("what's wrong with the cache")?.phase).toBe('scout')
    expect(matchIntentPhase('brainstorm ideas for the observatory')?.phase).toBe('scout')
    expect(matchIntentPhase('help me decide between the two')?.phase).toBe('scout')
  })

  it('la voix passive ambiguë va au NETTOYAGE, pas au cadrage', () => {
    expect(matchIntentPhase('ça devrait être nettoyé')?.phase).toBe('clean')
  })

  it('les faux positifs anglais hors contexte logiciel ne routent plus', () => {
    expect(matchIntentPhase('terrain de foot')).toBeNull()
  })

  it('LIMITE ASSUMÉE : une faute de frappe au milieu du mot n’est pas rattrapée', () => {
    // Tolerance revendiquee = troncature, PAS distance d'edition. Documente au lieu d'etre tu.
    expect(matchIntentPhase('auddit le module')).toBeNull()
  })
})

/**
 * RENONCEMENT ASSUMÉ, issu de l'audit — écrit noir sur blanc plutôt que tu.
 *
 * `assess` et `terrain` NUS sont abandonnés. Raison : aucune règle de complément ne sépare
 * « assess the situation » de « assess the retrieval design » — même déterminant. Et l'audit a prouvé
 * qu'un faux positif `judge` rend des phases VIDES, donc fait PERDRE une demande de correction.
 * Perdre un peu de rappel vaut mieux que perdre du travail demandé.
 */
describe('renoncements assumés — rappel sacrifié pour éviter un faux positif coûteux', () => {
  it('« assess … » ne route plus, même sur un vrai livrable', () => {
    expect(matchIntentPhase('assess the retrieval design')).toBeNull()
    // La formulation univoque, elle, marche toujours.
    expect(matchIntentPhase('review this design')?.phase).toBe('judge')
    expect(matchIntentPhase('audite ce design')?.phase).toBe('judge')
  })

  it('« terrain » nu ne route plus — la phase se NOMME (`/terrain`)', () => {
    expect(matchIntentPhase('terrain de foot')).toBeNull()
    expect(matchIntentPhase('prépare le terrain pour la boucle')?.phase).toBe('terrain')
    expect(regimePhases('/terrain prépare la boucle')).toEqual(['terrain'])
  })
})

/**
 * Mineur du cycle 2 de l'audit : le REFUS de router (négation, double intention) faisait retomber sur
 * `classifyRegime` — comportement voulu, mais aucun test ne le couvrait au niveau de `regimePhases`.
 * Le juge a vérifié que le repli fonctionne ; ce test le verrouille pour qu'il le reste.
 */
describe('le REFUS de router retombe bien sur le régime complet', () => {
  it('double intention → le pipeline du régime reprend la main', () => {
    const phases = regimePhases('audite ça et corrige ce que tu trouves')
    expect(phases).toContain('build')
    expect(phases).not.toEqual([])
  })

  it('intention niée → le pipeline du régime reprend la main', () => {
    expect(regimePhases('je veux pas de framework, corrige le bug dans auth.ts')).toContain('build')
  })

  it('les phases rendues sont bien celles du régime, pas une liste inventée', () => {
    expect(regimePhases('audite ça et corrige ce que tu trouves')).toEqual(
      phasesForRegime(classifyRegime('audite ça et corrige ce que tu trouves'))
    )
  })
})

/**
 * ═══ BALAYAGE INDÉPENDANT — cycle 2 de l'audit ═══
 *
 * Le juge a relevé que mes 58 tests précédents reprenaient SES phrases : le défaut de calibrage était
 * déplacé du corpus d'un utilisateur vers les exemples d'un juge, pas corrigé. Ces cas sont donc
 * GÉNÉRÉS par combinaison (tête d'intention × adverbe de degré), pas recopiés d'un rapport.
 *
 * Ce balayage a trouvé un bug DANS MA PROPRE CORRECTION : sans borne de mot, le « ne » de « NEttoie »
 * et de « NEed » était pris pour une négation.
 */
describe('balayage généré — adverbes de degré et quantificateurs ne bloquent pas le routage', () => {
  const tetes: Array<[string, string]> = [
    ['je veux', 'frame'],
    ["j'aimerais", 'frame'],
    ['il faut', 'frame'],
    ['il faudrait', 'frame'],
    ['on devrait', 'frame'],
    ['ça doit', 'frame'],
    ['i want', 'frame'],
    ['we need', 'frame'],
    ['cherche', 'scout'],
    ['trouve', 'scout'],
    ['explore', 'scout'],
    ['find', 'scout'],
    ['audite', 'judge'],
    ['juge', 'judge'],
    ['nettoie', 'clean']
  ]
  const degres = [
    '',
    'plus de ',
    'moins de ',
    'très ',
    'vraiment ',
    'un peu ',
    'encore ',
    'aussi ',
    'beaucoup de ',
    'trop de '
  ]
  const cas = tetes.flatMap(([tete, phase]) =>
    degres.map((degre) => [`${tete} ${degre}tests dans le module`, phase] as [string, string])
  )
  it.each(cas)('« %s » → %s', (message, phase) => {
    expect(matchIntentPhase(message)?.phase).toBe(phase)
  })
})

describe('MAJEUR cycle 2 — « plus » est un quantificateur, pas une négation', () => {
  it('LE CAS RÉEL : « je veux plus de tests » route (c’est l’exemple canonique du besoin)', () => {
    expect(matchIntentPhase('je veux plus de tests')?.phase).toBe('frame')
    expect(matchIntentPhase('il faudrait plus de tests unitaires')?.phase).toBe('frame')
  })

  it('IMPACT PROUVÉ : le module restreint à nouveau au lieu d’imposer le pipeline complet', () => {
    // AVANT : ['frame','build'] — echec SILENCIEUX a restreindre, donc le pipeline payant.
    expect(regimePhases('je veux plus de details sur le rendu')).toEqual(['frame'])
  })

  it('« ne … plus » reste une VRAIE négation et bloque', () => {
    expect(matchIntentPhase('on ne devrait plus tester ça')).toBeNull()
    expect(matchIntentPhase("je n'ai plus besoin de ce module")).toBeNull()
    expect(matchIntentPhase('ça ne doit plus arriver')).toBeNull()
  })

  it('le « ne » à l’INTÉRIEUR d’un mot n’est pas une négation', () => {
    // Bug de MA correction, attrape par mon balayage : « NEttoie », « NEed ».
    expect(matchIntentPhase('nettoie plus de fichiers')?.phase).toBe('clean')
    expect(matchIntentPhase('we need plus context')?.phase).toBe('frame')
  })

  it('une négation dans une SUBORDONNÉE ne bloque pas la demande', () => {
    expect(matchIntentPhase('cherche pourquoi ça ne marche pas')?.phase).toBe('scout')
    expect(matchIntentPhase('je veux que ça ne casse plus')?.phase).toBe('frame')
    expect(matchIntentPhase('nettoie ce qui ne sert plus')?.phase).toBe('clean')
  })
})

/**
 * LE PROMPT DE PILOTAGE doit APPRENDRE au modèle quand nommer une phase — c'est le mécanisme de
 * claude.exe transposé : là-bas, une skill se déclenche parce que sa DESCRIPTION dit quand l'employer,
 * et c'est le modèle qui décide. Mesuré ici : le modèle décide 101 fois sur 103, le code 2 fois. Lui
 * donner la capacité sans lui dire quand l'employer, c'est livrer une façade.
 */
describe('le prompt enseigne le choix de phase, sans pousser vers l’orchestration', () => {
  const prompt = buildChatPilotagePrompt([])

  // Revue règle par règle (2026-11-06) : le mode d'emploi détaillé (exemples par phase) a quitté la
  // consigne — 8 phases nommées sur 94 `orchestrate` depuis le 16/10 — ; restent les valeurs.
  it('les six phases sont nommées, chacune avec son rôle en un mot', () => {
    for (const phase of ['scout', 'frame', 'terrain', 'build', 'clean', 'judge']) {
      expect(prompt).toContain(`\`${phase}\``)
    }
    expect(prompt).toMatch(/`scout` \(chercher quoi faire\)/u)
    expect(prompt).toMatch(/`frame` \(cadrer\)/u)
  })

  it('il dit d’OMETTRE la phase en cas de doute (pas de choix forcé)', () => {
    expect(prompt).toMatch(/omets-la en doute/i)
  })

  it('il réserve `judge` à un livrable qui existe déjà', () => {
    expect(prompt).toMatch(/`judge` \(auditer un livrable existant\)/u)
  })

  it('la garde anti-biais reste INTACTE — ce bloc ne doit pas pousser à orchestrer', () => {
    // Le biais mesure le 2026-07-28 : trois consignes poussaient vers `orchestrate` (114 spawns,
    // 26,65 $/h). Ce test echoue si la regle de retenue disparait.
    expect(prompt).toContain("ANALYSER, ce n'est pas MODIFIER")
    expect(prompt).toMatch(/JAMAIS avec `orchestrate`/)
  })
})

/**
 * GARDE DE SÛRETÉ : une phase choisie par le MODÈLE ne doit pas amputer une tâche à risque.
 * Défaut que j'ai failli livrer — vérifié : `regimePhases('/frame refactorer toute l'architecture de
 * securite')` rend `['frame']` au lieu des cinq phases. Légitime venant de l'utilisateur (décision
 * explicite), inacceptable venant du modèle.
 */
describe('le modèle ne peut pas réduire une tâche critique', () => {
  const recue = async (args: Record<string, unknown>): Promise<string> =>
    String((await bancOrchestrate().lancer(args)).moteur[0])

  it('la phase du modèle est refusée sur un régime critique', async () => {
    const task = "refactorer toute l'architecture de securite"
    expect(classifyRegime(task)).toBe('critical')
    expect(await recue({ task, phase: 'frame' })).toMatch(/^refactorer/)
  })

  it('ni sur la demande jointe de l’utilisateur, sauf `judge`, qui ne modifie rien', async () => {
    const rootTask = 'modifie la popup de reprise'
    expect(await recue({ rootTask, phase: 'frame' })).toMatch(/^modifie la popup de reprise/)
    expect(await recue({ rootTask, phase: 'judge' })).toMatch(
      /^\/judge modifie la popup de reprise/
    )
  })

  it('une phase naturelle composee avec une mutation reste dans un pipeline complet', () => {
    expect(regimePhases('Scout les defauts puis corrige-les et lance les tests')).toEqual([
      'scout',
      'frame',
      'build'
    ])
  })

  it('une phase NOMMÉE par l’utilisateur garde son pouvoir de réduire', () => {
    // La distinction est le coeur de la garde : l'humain decide, le modele propose.
    expect(regimePhases("/frame refactorer toute l'architecture de securite")).toEqual(['frame'])
    expect(regimePhases("refactorer toute l'architecture de securite")).toHaveLength(4)
  })
})
