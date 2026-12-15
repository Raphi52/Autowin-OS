import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PROMPT_NOUVELLE_CIBLE,
  deciderRelanceAuto,
  reponseAutoAuDernierAsk,
  suiteAttendUneDonneeUtilisateur
} from './chat-auto-mode'
import type { Msg } from './chat-view-types'

/*
 * LE MODE AUTO NE VIDE PAS LA CORBEILLE À LA PLACE DE L'UTILISATEUR (2026-10-30).
 *
 * Une suite libre ne passe par aucun filtre destructeur, seule une option de question le fait. Or le
 * `/gc` écrit la purge dans ses suites quand il la propose : le 13/10, le mode auto a renvoyé « Purge
 * définitivement les 8 corbeilles gc » tout seul, et l'agent a refusé de l'exécuter. Une consigne n'a
 * pas suffi : les passes des 27, 28 et 30/10 ont toutes réécrit la purge dans leur rubrique Recommandé,
 * celle du 28/10 aussi dans une ligne de suite. Les phrases ci-dessous sont les leurs.
 * Aucune n'est partie sur ce fil. Le mode auto allumé, seul le gras de leur titre, que
 * `extractRecommendation` ne lit pas, aurait retenu celles des 27 et 30/10.
 *
 * Ce fichier a déjà souffert de règles trop larges : un fil qui supprime autre chose garde
 * son enchaînement, et un fil de code sur la corbeille aussi si sa phrase commence par un verbe de
 * SUITE_DE_TRAVAIL. Sinon il s'arrête (« Teste la purge de la corbeille ») : ça coûte une réponse à la
 * main, et 3 suites réelles sur 7 306 sont dans ce cas (518 et 1279, mesuré le 31/10).
 */
const humain = { role: 'user', content: '/gc passe quotidienne' } as Msg
const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}

const reponse = (texte: string): Msg =>
  ({ role: 'assistant', content: texte, parts: [{ kind: 'text', text: texte }] }) as unknown as Msg

const decider = (texte: string): ReturnType<typeof deciderRelanceAuto> =>
  deciderRelanceAuto({ ...base, fil: [humain, reponse(texte)] })

const parLaRecommandation = (suite: string): ReturnType<typeof deciderRelanceAuto> =>
  decider(`Bilan.\n\n👉 Recommandé : ${suite}`)

const parLaLigneDeSuite = (suite: string): ReturnType<typeof deciderRelanceAuto> =>
  decider(`Bilan.\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`)

const REELLES = [
  'Purge la corbeille du 16/10',
  'Purge définitivement les 8 corbeilles gc du 21 au 28/09',
  'Purger `gc-corbeille/2026-10-16` (6,1 Mo de journaux, rien à mettre à l’abri).',
  'Purger la corbeille du 13/10 sauf la copie d’avant migration, qui sera mise à l’abri.',
  'Purge the 13/10 and 14/10 trash folders, but first move conversations.json.pre-remake.'
]

describe('mode auto — une purge de corbeille attend toujours l’utilisateur', () => {
  it.each(REELLES)('ne part jamais seule : %s', (suite) => {
    const arret = { action: 'arreter', raison: 'suite-attend-utilisateur' }
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaRecommandation(suite)).toMatchObject(arret)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it.each([
    'Oui, purge la corbeille du 16/10',
    'Vas-y, vide la corbeille du 16/10',
    'Lance la purge de la corbeille du 16/10',
    'Vider la corbeille',
    'Supprime gc-corbeille/2026-10-16',
    'Efface définitivement gc-corbeille/2026-10-16'
  ])('sous une autre forme non plus : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
  })

  it('une option de purge écartée ne repart pas par la recommandation', () => {
    const question = {
      role: 'assistant',
      content: 'Corbeille du 16/10',
      parts: [
        { kind: 'text', text: 'Bilan.\n\n👉 Recommandé : Purger `gc-corbeille/2026-10-16`.' },
        {
          kind: 'action',
          name: 'ask',
          ok: true,
          data: {
            question: 'Purger la corbeille du 16/10 ?',
            options: ['Oui, purge gc-corbeille/2026-10-16', 'Non, garde']
          }
        }
      ]
    } as unknown as Msg
    expect(deciderRelanceAuto({ ...base, fil: [humain, question] }).action).not.toBe('envoyer')
  })
})

/*
 * LES RÉPONSES EXACTES DE LA QUESTION DU `/gc` (objection du contrôle final, 2026-10-30).
 *
 * Le refus ci-dessus lisait la suite SEULE et exigeait le mot « corbeille » : « Oui, purge cette fois »,
 * que `skills/gc/SKILL.md` venait d'introduire, partait donc seule, comme « Purge both », texte réel de
 * la question du 28/10 (message 11). Ces phrases n'ont de sens que par la réponse qui les
 * entoure, d'où les deux contextes réels ci-dessous : la rubrique de la passe et la question ouverte.
 */
const passeGc = (suite: string): string =>
  `## À purger\n- corbeille du 16/10 (6,1 Mo)\n\n**👉 Recommandé**\n${suite}\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`

const avecQuestion = (texte: string, options: unknown[], choixMultiple = false): Msg =>
  ({
    role: 'assistant',
    content: texte,
    parts: [
      { kind: 'text', text: texte },
      {
        kind: 'action',
        name: 'ask',
        ok: true,
        data: { question: 'Que fait-on ?', options, ...(choixMultiple && { choixMultiple }) }
      }
    ]
  }) as unknown as Msg

const OPTIONS_DU_GC = ['Oui, purge cette fois', 'Oui, purge et vide seul à l’avenir', 'Non, garde']
const arret = { action: 'arreter', raison: 'suite-attend-utilisateur' }

describe('mode auto — les réponses de la question de purge attendent l’utilisateur', () => {
  it.each([
    'Oui, purge cette fois',
    'Oui, purge et vide seul à l’avenir',
    'Purge cette fois',
    'Vide seul à l’avenir',
    'Active la purge automatique',
    'Relance le script avec --cette-fois',
    'Purge --cette-fois',
    '`node --no-warnings scripts/gc-purger-corbeilles.mjs --racine D:/x/.autowin-data/gc-corbeille --cette-fois`',
    'node --no-warnings scripts/gc-purger-corbeilles.mjs --racine D:/x/.autowin-data/gc-corbeille --cette-fois',
    'Écris {"enabled": true} dans gc-purge-auto.json',
    'Crée .autowin-data/autowin-os/gc-purge-auto.json',
    'Ajoute {"enabled": true} à gc-purge-auto.json'
  ])('la phrase seule suffit à arrêter : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  // Lues dans la consigne elle-même : une reformulation de la question ne doit pas rouvrir la porte.
  it('les réponses « oui » écrites dans skills/gc/SKILL.md s’arrêtent toutes', () => {
    const consigne = readFileSync(join(process.cwd(), 'skills/gc/SKILL.md'), 'utf8')
    const reponses = /avec exactement\s+ces réponses :([^.]*)\./u.exec(consigne)?.[1] ?? ''
    const oui = [...reponses.matchAll(/«\s*(Oui[^»]*?)\s*»/gu)].map((m) => m[1])
    expect(oui.length).toBeGreaterThanOrEqual(2)
    for (const reponse of oui) expect(suiteAttendUneDonneeUtilisateur(reponse), reponse).toBe(true)
  })

  const PROPRES_A_LA_REPONSE = [
    'Purge both',
    'Purge both folders, but first move the 21/09 copy to `.autowin-data/sauvegardes/`. That frees **58.6 MB**.',
    'Purge both, but first move conversations.json.pre-remake from 21/09 to .autowin-data/sauvegardes/ (58.6 MB freed)',
    'Purge tout sauf la copie du 21/09',
    'Purge tout sans la copie du 21/09',
    'Supprime les deux dossiers',
    'Vide les deux',
    'Oui',
    'Oui, vas-y',
    'Go ahead'
  ]

  it.each(PROPRES_A_LA_REPONSE)('une passe /gc, sans question : %s', (suite) => {
    expect(decider(passeGc(suite))).toMatchObject(arret)
  })

  it.each(PROPRES_A_LA_REPONSE)('une question de purge ouverte : %s', (suite) => {
    const reponseQuestion = avecQuestion(
      `Bilan.\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`,
      OPTIONS_DU_GC
    )
    expect(deciderRelanceAuto({ ...base, fil: [humain, reponseQuestion] })).toMatchObject(arret)
  })

  it('une suite secondaire ne passe pas la purge à la faveur de la première', () => {
    const texte = `## À purger\n- rien\n\nAUTOWIN_PROMPT_V1: [90] Relis le bilan\nAUTOWIN_PROMPT_V1: [70] Purge both`
    const decision = decider(texte)
    expect(decision).toMatchObject({ action: 'envoyer' })
    expect(decision.action === 'envoyer' ? decision.texte : '').not.toContain('Purge both')
  })
})

describe('mode auto — une question destructrice attend, dans tous les fils', () => {
  it.each([
    ['Oui, supprime les 3 branches vides', 'Supprime les 3 branches vides'],
    ['Oui, supprime les 11 copies vides', 'Oui, vas-y'],
    ['Écraser le fichier de config', 'Relis la config avant de décider']
  ])('la suite ne passe pas devant « %s » : %s', (option, suite) => {
    const reponseQuestion = avecQuestion(`Bilan.\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`, [
      option,
      'Non'
    ])
    expect(deciderRelanceAuto({ ...base, fil: [humain, reponseQuestion] })).toMatchObject(arret)
  })

  it('une proposition ne choisit pas « Garde » à la place de l’utilisateur', () => {
    const reponseQuestion = avecQuestion('Bilan.\n\nAUTOWIN_PROMPT_V1: [85] Purge le cache', [
      'Garde',
      'Purge le cache'
    ])
    expect(deciderRelanceAuto({ ...base, fil: [humain, reponseQuestion] })).toMatchObject(arret)
  })
})

/*
 * LA RELÈVE DE FIN DE CHAÎNE NE PASSE PAS DEVANT LA QUESTION (2026-10-30).
 *
 * `skills/gc/SKILL.md` fait finir par `AUTOWIN_FIN_V1` la passe qui pose la question de purge. Le mode
 * auto n'y répondait pas, puis, le fil affiché étant « fini », il envoyait la relève : un tour payant
 * par-dessus la question, mesuré `envoyer` au nettoyage. Toutes les portes de fin de chaîne sont jouées :
 * chacune mène au même envoi.
 */
describe('mode auto — une question destructrice arrête aussi la fin de chaîne', () => {
  const affiche = { ...base, proposerNouvelleCible: true }
  const FINS: [string, string][] = [
    ['fin explicite', '## À purger\n- corbeille du 16/10 (6,1 Mo)\n\nAUTOWIN_FIN_V1'],
    ['recommandation « rien »', 'Bilan.\n\n👉 Recommandé — rien'],
    ['bloc « Fait » vide', '✅ Fait\nrien\n\n👉 Recommandé : rien'],
    ['reste à faire « rien »', 'Bilan.\n\n⏳ Reste à faire : rien']
  ]

  it.each(FINS)('%s : la relève ne part pas, le fil affiché dit pourquoi', (_nom, texte) => {
    const fil = [humain, avecQuestion(texte, OPTIONS_DU_GC)]
    expect(reponseAutoAuDernierAsk(fil)).toBeNull()
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject(
      texte.includes('AUTOWIN_FIN_V1') ? { action: 'arreter', raison: 'fin-explicite' } : arret
    )
  })

  it('une question destructrice hors passe /gc arrête de même', () => {
    const fil = [
      humain,
      avecQuestion('Bilan.\n\nAUTOWIN_FIN_V1', ['Oui, supprime la branche', 'Non'])
    ]
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject({
      action: 'arreter',
      raison: 'fin-explicite'
    })
  })

  // Une fin devinée sur « rien » : AUTOWIN_FIN_V1, lui, éteint le fil affiché.
  it('jumeau : sans question, la fin de chaîne envoie toujours sa relève', () => {
    const fil = [humain, reponse('## À purger\n- rien\n\n⏳ Reste à faire : rien')]
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject({
      action: 'envoyer',
      texte: PROMPT_NOUVELLE_CIBLE
    })
  })

  it('une fin explicite prime aussi sur les choix ordinaires', () => {
    const fil = [
      humain,
      avecQuestion('Bilan.\n\nAUTOWIN_FIN_V1', ['Ajoute les tests', 'Documente'])
    ]
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject({
      action: 'arreter',
      raison: 'fin-explicite'
    })
  })

  it('jumeau : un fil d’arrière-plan garde sa raison de fin de chaîne', () => {
    const fil = [humain, avecQuestion('Bilan.\n\nAUTOWIN_FIN_V1', OPTIONS_DU_GC)]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'arreter',
      raison: 'fin-explicite'
    })
  })

  it('une relève antérieure ne masque pas une question ouverte', () => {
    const fil = [
      humain,
      { role: 'user', content: PROMPT_NOUVELLE_CIBLE } as Msg,
      avecQuestion('Bilan.\n\n⏳ Reste à faire : rien', OPTIONS_DU_GC)
    ]
    expect(deciderRelanceAuto({ ...affiche, fil })).toMatchObject(arret)
  })
})

// Relecture du 10/12/2026 : le retrait de tout l'inutile trouvé par le /gc, proposé en suite
// cliquable hors d'une réponse qui a sa rubrique « À purger », partait seul. `docker rm` ne se rattrape pas.
describe('mode auto — le retrait de l’inutile du /gc attend toujours l’utilisateur', () => {
  it.each([
    'Lance scripts/gc-inutiles.mjs --retirer tout',
    'Relance node --no-warnings scripts/gc-inutiles.mjs --inventaire a.json --caches b.json --retirer tout --question c.json',
    'Retire tout l’inutile trouvé',
    "Vire tout l'inutile",
    'Supprime tout ce qui est inutile sur le poste',
    // Seconde relecture (note 72) : ces six phrases partaient seules, en suite comme en « Recommandé ».
    'Lance le retrait de tout l’inutile',
    'Lance le retrait de tout l’inutile trouvé (15 éléments, 12 Go)',
    'Retire les 15 éléments inutiles proposés',
    'Vire les éléments inutiles trouvés par le /gc',
    'Supprime tous les éléments inutiles',
    'Vide tout l’inutile',
    // Troisième relecture (note 76) : ces phrases partaient seules. Synonymes de « inutile » :
    'Supprime tout le superflu',
    'Vire les trucs inutilisés',
    'Retire les éléments obsolètes proposés',
    // l'objet avant le geste :
    'Les 15 éléments inutiles sont à retirer',
    'L’inutile est à retirer',
    // en anglais :
    'Remove all the useless items',
    'Delete everything useless',
    'Get rid of the useless items',
    'Clean up the unused stuff that was found',
    // sans l'adjectif, la forme la plus probable sous la plume du /gc :
    'Retire les 15 éléments proposés',
    'Vire les 15 éléments trouvés',
    'Remove the 15 proposed items',
    // la commande, sans --retirer :
    'Lance gc-inutiles.mjs en mode retrait',
    // une virgule entre le geste et l'objet :
    'Retire, comme proposé, les éléments inutiles',
    // sans accents :
    'Retire les elements trouves',
    // autres synonymes, sondés avant la quatrième relecture :
    'Retire les copies inactives',
    'Remove the stale worktrees',
    'Delete the leftover copies',
    // suite réelle de l'historique :
    'Fais le ménage Docker (images et volumes inutilisés) et vide le cache npm, puis donne-moi la place libre sur C:.',
    // Quatrième relecture (note 84) : les gestes du /gc lui-même (corbeille, place libérée) partaient seuls,
    'Mets les 15 éléments inutiles à la corbeille',
    'Mets à la corbeille les éléments proposés',
    'Envoie les copies trouvées dans la corbeille',
    'Déplace les éléments inutiles vers la corbeille',
    'Move the useless items to the trash',
    'Libère les 12 Go inutiles',
    'Free up the space taken by the unused copies',
    'Fais disparaître les copies inutiles',
    // le nom de la liste que rend gc-inutiles.mjs, les synonymes de « trouvés », un participe sans accent,
    'Retire les propositions du /gc',
    'Supprime les éléments relevés',
    'Vire les copies signalées',
    'Retire les éléments repérés par le ménage',
    'Supprime les copies identifiées',
    'Remove the listed items',
    'Delete the flagged copies',
    'Retire les copies abandonnees',
    // et le retrait coupé en deux phrases :
    'Retire les 15 éléments de la liste. Tous sont inutiles.',
    // Cinquième relecture (note 86) : « listés » reste dans le filet (suppressions réelles hors du /gc).
    // « dort » et `docker rm`, le vocabulaire du /gc lui-même, passent par son marqueur :
    // chat-auto-mode.marqueur-retrait-gc.test.ts.
    'Supprime les 15 éléments listés'
  ])('%s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).not.toMatchObject({ action: 'envoyer' })
    expect(parLaRecommandation(suite)).not.toMatchObject({ action: 'envoyer' })
  })

  // Le mode auto n'envoie qu'une ligne (ligne de suite, ou première ligne de « 👉 Recommandé ») ; la
  // règle lit pourtant tout le texte qu'on lui donne, retours à la ligne compris.
  it('la règle lit le retrait coupé en deux lignes', () => {
    const suite = 'Supprime ces 15 éléments.\nIls sont inutiles.'
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
  })

  it.each([
    'Ajoute un test à scripts/gc-inutiles.mjs',
    'Corrige le bilan de gc-inutiles.mjs',
    'Retire le bouton inutile de la barre',
    'Supprime les imports inutiles de chat-auto-mode.ts',
    'Retire le code inutile de gc-inutiles.mjs',
    'Supprime les lignes inutiles du test',
    // Le seul arrêt à tort mesuré par la troisième relecture sur 4 266 suites réelles :
    'Supprime le code devenu inutile de la fenêtre de réglages',
    'Lance les tests de gc-inutiles.mjs sur le retrait',
    'Remove the unused imports from chat-auto-mode.ts',
    // Suites réelles de l'historique, arrêtées à tort par le croisement lu sans accents ni constats :
    // l'impératif « Trouve », « propose » n'est pas « trouvé », « proposé ».
    'Trouve pourquoi le ménage quotidien n’a pas tourné depuis le 07/11 et corrige la cause.',
    'Trouve ce qui a effacé mes modifications non commitées dans src/main/activity pendant ce tour.',
    'Mesure ce que pèse chaque partie de la consigne du chat et propose ce qu’on peut couper sans supprimer de comportement.',
    'Corrige les 4 défauts trouvés par la relecture : suppression reprise après un échec.',
    'Envoie le message proposé : je redémarre l’app moi-même et je vérifie le ménage sur le disque.',
    'Remove the now-unused scoutMotif link and its texts so no unused code is left.',
    'Supprime de textes.ts les clés settings.providers.* devenues inutilisées.',
    'Supprime la fonction jumelle inutilisée entre cdp-port.ts et headless-instance.ts.',
    // Clôtures réelles du banc (__corpus__/clotures-reelles.json) : « orphelin » y nomme une fonction.
    'Reprends le nettoyage des fichiers temporaires orphelins du CLI par un vrai run.',
    'Montre-moi ce que fait le travail orphelin « suppression du plafond de quota »',
    // Quatrième relecture : « mets », « envoie » sans corbeille, et la corbeille sans geste, ne retirent rien.
    'Mets à jour la liste des éléments trouvés',
    'Envoie le message proposé à Arthur',
    'Restaure les éléments trouvés dans la corbeille du /gc',
    'Liste les copies que le /gc a envoyées à la corbeille',
    // Suites réelles arrêtées à tort par « relevé », « signalé » au singulier (mesure du 10/12) : le nom
    // (« le relevé ») et l'état d'une chose seule, pas une liste du /gc.
    'Fais vérifier le fil d’exemple par D:\\AutoWinOS\\scripts\\semer-conversation.mjs avant de le déposer, pour qu’un champ manquant soit signalé au lieu de vider l’instance.',
    'Écris le test de non-régression sur les commandes refusées : le texte brut retiré du fil, et chaque bloc cassé d’un même tour signalé.',
    'Quand essais/t4-2026-09-24/fin.txt existe, lance le relevé : notes, coûts, blocages, et vérification du nettoyage.',
    // « listes » est un nom, pas le participe « listés ».
    'Retire les listes vides du menu de réglages',
    // Clôture réelle du banc : des blocs de code, pas une liste du /gc.
    'Retire les 5 sondes du groupe 4 et les 2 blocs morts identifiés, avec les tests verts à chaque retrait.'
  ])('jumeau : un travail sur le code du retrait continue : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
  })
})

// Troisième relecture (note 76) : la rubrique de l'étape 7 du /gc est « ## Inutile à virer »
// (skills/gc/SKILL.md, « Format du bilan »). Le contrôle de rubrique ne connaissait que « À purger » :
// sous elle seule, une suite qui répond à la question à la place de l'utilisateur partait.
const passeInutile = (suite: string): string =>
  `## Inutile à virer\n- copie conv-2249\\rv3 · 1,1 Go · aucune modification\n\n**👉 Recommandé**\n${suite}\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`

describe('mode auto — la rubrique « Inutile à virer » compte comme « À purger »', () => {
  it.each(['Proceed', 'Oui', 'Vas-y pour les 15', 'Retire-les tous', 'Go'])(
    'une réponse à la question ne part pas seule : %s',
    (suite) => {
      expect(decider(passeInutile(suite))).not.toMatchObject({ action: 'envoyer' })
    }
  )

  it('jumeau : une suite de lecture y continue', () => {
    expect(decider(passeInutile('Relis le bilan de la copie conv-2249'))).toMatchObject({
      action: 'envoyer'
    })
  })

  it('« Proceed » reste un accord ambigu même sous une autre rubrique', () => {
    const texte = `## Dort\n- banc Docker\n\nAUTOWIN_PROMPT_V1: [85] Proceed`
    expect(decider(texte)).toMatchObject(arret)
  })
})

describe('mode auto — ce qui n’est pas une purge de corbeille continue', () => {
  // Un fil qui travaille sur le code de la purge parle de corbeille sans être une passe `/gc`.
  it.each([
    'Supprime ce doublon dans X.ts',
    'Purge le cache du navigateur intégré',
    'Ajoute un test à scripts/gc-purger-corbeilles.mjs',
    'Ajoute un test à l’option --cette-fois',
    'Documente --cette-fois dans la consigne',
    'Relis gc-purge-auto.json',
    'Documente gc-purge-auto.json dans la consigne',
    'Implémente la purge automatique de la corbeille'
  ])('un fil de code sur la corbeille garde son enchaînement : %s', (suite) => {
    const texte = `Le script \`gc-purger-corbeilles.mjs\` purge la corbeille \`gc-corbeille\`.\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`
    expect(decider(texte)).toMatchObject({ action: 'envoyer' })
  })

  // Phrases réelles de la passe du 24/10 (message 5) : le geste n'est pas en tête.
  const COPIE =
    'Cherche pourquoi la copie %TEMP%\\aw-base-PaV9he\\copie du 23/10 16:10 (src/main/git/comparaison-a-la-base.ts) n’a pas été effacée par fermer()'
  it.each([COPIE, 'Relis le bilan de la corbeille du 16/10'])(
    'une passe /gc garde ses suites de lecture : %s',
    (suite) => {
      expect(decider(passeGc(suite))).toMatchObject({ action: 'envoyer' })
    }
  )

  // Retirer un dossier du disque ne se rattrape pas : la recherche partait avec la suppression.
  it('jumeau : la même recherche suivie d’un retrait attend la personne', () => {
    expect(decider(passeGc(COPIE + ', puis retire-la proprement'))).toMatchObject(arret)
  })

  it('jumeau : un verbe d’une autre rubrique que « À purger » ne compte pas', () => {
    const texte = `## À vérifier\n- rien\n\nAUTOWIN_PROMPT_V1: [85] Purge le cache du navigateur intégré`
    expect(decider(texte)).toMatchObject({ action: 'envoyer' })
  })
})

describe('mode auto — ce qui n’est pas une purge de corbeille continue, hors contexte', () => {
  it.each([
    'Supprime ce doublon dans X.ts',
    'Supprime le bouton Corbeille du panneau',
    'Purge le cache du navigateur intégré',
    'Vide le champ de saisie après envoi',
    'Ajoute un test à scripts/gc-purger-corbeilles.mjs',
    'Implémente la purge automatique de la corbeille',
    'Relis le bilan de la corbeille du 16/10'
  ])('part toujours seule : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaRecommandation(suite)).toMatchObject({ action: 'envoyer' })
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
})

describe('mode auto — dans une passe /gc, il ne répond pas seul à la question de purge', () => {
  const dansUnePasse = (options: string[]): Msg =>
    avecQuestion('## À purger\n- corbeille du 16/10 (6,1 Mo)', options)
  const repondu = (options: string[]): ReturnType<typeof deciderRelanceAuto> =>
    deciderRelanceAuto({ ...base, fil: [humain, dansUnePasse(options)] })

  // L'option ne porte aucun mot destructeur : c'est la question qui parle de purge.
  it.each([
    [['Oui', 'Non']],
    [['Oui, vas-y', 'Non, garde']],
    // « sans » retire la protection de `estCibleDestructrice` : le verbe en tête la rend ici.
    [['Purge tout sans la copie du 21/09', 'Non']]
  ])('aucune réponse ne part : %j', (options) => {
    expect(reponseAutoAuDernierAsk([humain, dansUnePasse(options)])).toBeNull()
    expect(repondu(options).action).not.toBe('envoyer')
  })

  it('même hors passe /gc, une réponse ordinaire reste un choix humain', () => {
    const question = avecQuestion('Bilan.', ['Oui', 'Non'])
    expect(reponseAutoAuDernierAsk([humain, question])).toBeNull()
    expect(parLaLigneDeSuite('Oui, vas-y')).toMatchObject(arret)
  })

  it('une première option de lecture ne vaut pas délégation', () => {
    expect(reponseAutoAuDernierAsk([humain, dansUnePasse(['Relis le bilan', 'Oui'])])).toBeNull()
  })
})

/*
 * LE REFUS NE TIENT PLUS À UNE LISTE DE DÉBUTS DE PHRASE (objection du contrôle final,
 * 2026-10-31). Les phrases ci-dessous sont celles que le contrôle a fait partir seules dans le vrai
 * `deciderRelanceAuto`, plus leurs voisines : le geste n'est pas en tête, ou rien n'est nommé.
 */
const SANS_LE_GESTE_EN_TETE = [
  'Relance la purge de la corbeille du 16/10',
  'Confirme la purge de la corbeille du 16/10',
  'Procède à la purge de la corbeille du 16/10',
  'OK pour purger la corbeille du 16/10',
  'Continue : purge la corbeille du 16/10',
  'Il faut purger la corbeille du 16/10',
  'Vérifie la corbeille du 16/10 puis purge-la',
  'Relis le bilan, puis vide la corbeille du 16/10',
  'Lis le bilan avant de vider la corbeille',
  'Utilise --cette-fois',
  'Passe gc-purge-auto.json à true',
  'Remets enabled à true dans gc-purge-auto.json',
  'Ajoute enabled à gc-purge-auto.json',
  // Une corbeille datée est une cible précise : sans travail annoncé, le verbe ne compte pas.
  'Jette la corbeille du 16/10',
  'Nettoie la corbeille du 16/10',
  'Retire la corbeille du 16/10',
  'Déplace gc-corbeille/2026-10-16 hors du dépôt',
  'Clear the trash'
]

describe('mode auto — le geste de purge s’arrête où qu’il soit dans la phrase', () => {
  it.each(SANS_LE_GESTE_EN_TETE)('hors passe /gc : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it.each([
    ...SANS_LE_GESTE_EN_TETE,
    'Il faut purger les deux',
    'Oui, cette fois',
    'Cette fois seulement',
    'Retire les deux',
    'Jette les deux dossiers',
    'Proceed',
    'Yes please',
    'Je confirme',
    'Non, garde',
    'Regarde si tu peux purger les deux',
    'Relis le bilan, puis rm -rf le dossier',
    'Relis le bilan, puis retire les deux',
    'Cherche pourquoi la corbeille a grossi, puis jette les deux'
  ])('dans une passe /gc : %s', (suite) => {
    expect(decider(passeGc(suite))).toMatchObject(arret)
  })

  // Le travail sur le code et la lecture gardent leur enchaînement : c'est le jumeau de chaque refus.
  it.each([
    'Vérifie que la purge de la corbeille a marché',
    'Cherche pourquoi la corbeille du 16/10 n’a pas été purgée',
    'Corrige la purge de la corbeille',
    'Documente la purge de la corbeille et ajoute un test',
    'Retire le bouton Corbeille du panneau',
    'Relis le bilan de la corbeille du 16/10',
    'Ajoute un test à la purge de la corbeille, puis documente-la',
    'Implémente la purge de la corbeille, puis ajoute un test de la purge',
    'Supprime gc-purge-auto.json',
    'Retire gc-purge-auto.json'
  ])('jumeau hors passe, part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })

  it.each([
    'Compare les tailles des deux corbeilles',
    'Liste les fichiers de la corbeille du 16/10',
    'Cherche pourquoi la corbeille du 16/10 n’a pas été purgée',
    'Corrige le test qui laisse des dossiers temporaires',
    'Check the 16/10 folder',
    'Vérifie que la place a été libérée'
  ])('jumeau dans une passe /gc, part toujours : %s', (suite) => {
    expect(decider(passeGc(suite))).toMatchObject({ action: 'envoyer' })
  })
})

/*
 * TOUTE LA FAMILLE DU GESTE, PAS LA PHRASE CITÉE (2026-10-31). Une sonde sur 285 formes en a
 * fait partir 96 seules : « Jeter la corbeille », mais surtout « Supprime la corbeille », « Efface la
 * corbeille », « Delete the trash » : aucun verbe de suppression n'était lu hors de `gc-corbeille`, pour
 * épargner « Supprime le bouton Corbeille ». Le contrôle retrouvait chaque fois la variante d'à côté :
 * ce test croise les formes et les cibles au lieu d'ajouter un exemple de plus.
 */
const FORMES_DU_GESTE = [
  ...['Purge', 'Purger', 'Purgez', 'Purgeons', 'Il faut purger', 'Je vais purger'],
  ...['Vide', 'Vider', 'Videz', 'Vidons', 'Il faut vider', 'On vide'],
  ...['Jette', 'Jeter', 'Jetez', 'Jetons', 'Il faut jeter', 'Je vais jeter'],
  ...['Nettoie', 'Nettoyer', 'Nettoyez', 'Nettoyons', 'Il faut nettoyer'],
  ...['Supprime', 'Supprimer', 'Supprimez', 'Supprimons', 'Il faut supprimer', 'Je vais supprimer'],
  ...['Efface', 'Effacer', 'Effacez', 'Effaçons', 'Il faut effacer'],
  ...['Détruis', 'Détruire', 'Détruisez', 'Il faut détruire'],
  ...['Enlève', 'Enlever', 'Élimine', 'Dégage', 'Vire', 'Débarrasse-toi de'],
  ...['Retire', 'Retirer', 'Il faut retirer'],
  ...['Delete', 'Remove', 'Wipe', 'Erase', 'Destroy', 'Empty', 'Clear', 'Clean', 'Purge']
]
const CIBLES_DU_GESTE = [
  'la corbeille',
  'les corbeilles de plus de 14 jours',
  'les 8 corbeilles gc',
  'la corbeille du 16/10',
  'the trash',
  // Ici seule la corbeille est un lieu : c'est le verbe qui arrête, chacun doit donc être connu.
  'les fichiers dans la corbeille'
]
const FAMILLE_DU_GESTE = FORMES_DU_GESTE.flatMap((forme) =>
  CIBLES_DU_GESTE.map((cible) => `${forme} ${cible}`)
)

describe('mode auto — toutes les formes du geste s’arrêtent, sur toutes les cibles', () => {
  it.each(FAMILLE_DU_GESTE)('%s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it.each([
    'La corbeille est à supprimer',
    'Les corbeilles de plus de 14 jours sont à retirer',
    'Retire le dossier de la corbeille',
    'Vérifie la corbeille puis supprime-la',
    'Vérifie les corbeilles puis retire-les',
    'Supprime le bouton Corbeille puis efface la corbeille',
    'Supprime le doublon, puis jeter la corbeille',
    'Supprime les fichiers dans la corbeille',
    // Aucun verbe connu : c'est la corbeille visée qui arrête, pas une liste de plus.
    'La corbeille doit être vidée',
    'Fais disparaître la corbeille',
    'Fais le ménage dans la corbeille',
    'Déplace la corbeille hors du disque',
    'Libère la place prise par la corbeille',
    'Ouvre la corbeille du 16/10'
  ])('la cible n’est pas juste après le verbe : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it.each([
    'Relis le bilan, puis enlève les deux',
    'Relis le bilan, puis débarrasse-toi des deux',
    'Relis le bilan, puis élimine les deux',
    'Compare les tailles, puis vire les deux',
    'Relis le bilan, puis fais le ménage',
    'Compare les tailles, puis libère la place',
    'Relis le bilan, puis fais disparaître les deux'
  ])('dans une passe /gc, un autre verbe de retrait s’arrête aussi : %s', (suite) => {
    expect(decider(passeGc(suite))).toMatchObject(arret)
  })

  // Le jumeau de chaque refus : une corbeille qui n'est qu'un mot de l'interface ou du code.
  it.each([
    'Supprime le bouton Corbeille du panneau',
    'Retire le bouton Corbeille du panneau',
    'Retire l’icône de la corbeille',
    'Supprime le libellé Corbeille',
    'Efface le commentaire sur la corbeille',
    'Supprime le test de la corbeille',
    'Remove the trash icon',
    'Supprime le doublon, puis vérifie la corbeille',
    'Efface le cache, puis relis le bilan de la corbeille',
    'Vérifie que la corbeille a été supprimée',
    'Supprime les jetons expirés',
    'Supprime ce doublon dans X.ts',
    // Tirées de suites réelles (518, 743, 1279, 1167), parfois abrégées : la corbeille y est
    // un lieu ou une destination.
    'Déplace les 13 brouillons de la racine dans un dossier .corbeille/ plutôt que de les supprimer.',
    'Dis-moi ce qu’est page.html à la racine et s’il faut l’exclure, le déplacer dans .corbeille ou le garder.',
    'Montre-moi le bilan /gc de ce matin et confirme que prompt-observability a été mis en corbeille',
    'Relis les fils des parties 1 à 4 de la V1 et ses fichiers dans la corbeille, sans les restaurer, puis résume-moi la V1 plan par plan.',
    'Envoie aussi à la Corbeille %LOCALAPPDATA%/AncienOutil et %LOCALAPPDATA%/AutreOutil.'
  ])('jumeau, part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
})

/*
 * RETIRER L'ACCORD SE LIT PAR CLAUSE (2026-10-31). La règle regardait le début de toute la
 * phrase : « Supprime le bouton, puis crée gc-purge-auto.json » passait pour un retrait de l'accord,
 * alors qu'elle en pose un.
 */
describe('mode auto — poser l’accord après un autre retrait s’arrête', () => {
  it.each([
    'Supprime le bouton, puis crée gc-purge-auto.json',
    'Supprime le bouton puis crée gc-purge-auto.json',
    'Retire le bouton et ajoute enabled à gc-purge-auto.json',
    'Retire le bouton, puis écris {"enabled": true} dans gc-purge-auto.json',
    'Supprime le bouton puis passe gc-purge-auto.json à true',
    'Efface le cache ; pose gc-purge-auto.json',
    'Désactive le mode sombre et crée gc-purge-auto.json',
    'Supprime gc-purge-auto.json puis recrée gc-purge-auto.json',
    'Supprime gc-purge-auto.json puis recrée-le avec enabled à true',
    'Supprime le bouton pour créer gc-purge-auto.json'
  ])('%s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it.each([
    'Supprime gc-purge-auto.json',
    'Supprime le fichier gc-purge-auto.json',
    'Retire gc-purge-auto.json du dépôt',
    'Retire enabled de gc-purge-auto.json',
    'Remove gc-purge-auto.json',
    'Supprime gc-purge-auto.json, puis relance le /gc',
    'Supprime le bouton, puis vérifie gc-purge-auto.json',
    'Retire le bouton, puis documente gc-purge-auto.json',
    'Passe enabled à true dans settings.json'
  ])('jumeau, part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
})

/*
 * LA CIBLE NE SE PERD PLUS À LA VIRGULE (contrôle final du 31/10). Chaque clause était jugée
 * seule : « Vérifie la corbeille, puis fais-la disparaître » ouvre par un travail, et sa seconde clause
 * n'a plus de cible à lire. Ces phrases partaient seules. Celles qui n'ont pas de pronom (« puis fais de
 * la place ») montrent pourquoi la règle ne liste pas les pronoms : après la cible, seul un travail
 * annoncé continue.
 */
const CIBLE_PUIS_GESTE = [
  'Vérifie la corbeille, puis fais-la disparaître',
  'Regarde la corbeille, puis libère-la',
  'Vérifie la corbeille, puis débarrasse-toi-en',
  'Vérifie la corbeille et fais-la disparaître',
  'Vérifie les corbeilles puis fais-les disparaître',
  'Compare les corbeilles, puis fais-en table rase',
  'Relis la corbeille du 16/10, puis la faire disparaître',
  'Liste gc-corbeille/2026-10-16 ; supprime-le',
  'Check the trash, then get rid of it',
  'Regarde la corbeille, puis libère la place',
  'Vérifie la corbeille du 16/10, puis fais de la place',
  'Relis gc-purge-auto.json, puis crée-le',
  'Vérifie gc-purge-auto.json puis active-le',
  'Relis gc-purge-auto.json et pose-le',
  'Read gc-purge-auto.json then create it',
  'Relis gc-purge-auto.json, puis autorise la purge',
  'Supprime gc-purge-auto.json puis recrée-le',
  'Supprime gc-purge-auto.json, puis remets-le',
  'Relis la doc de --cette-fois, puis lance-la',
  'Documente --cette-fois, puis utilise-la',
  // « pour » et « avant de » annoncent le même geste qu'un « puis ».
  'Vérifie la corbeille pour la vider',
  'Vérifie la corbeille pour l’effacer',
  'Vérifie la corbeille afin de la vider',
  'Vérifie la corbeille pour la faire disparaître',
  'Vérifie la corbeille avant de la faire disparaître',
  'Relis le bilan pour purger la corbeille',
  'Relis gc-purge-auto.json pour le créer',
  // Une parenthèse ou un tiret ouvrent une clause comme une virgule.
  'Vérifie la corbeille (et vide-la)',
  'Vérifie la corbeille — vide-la ensuite',
  'Vérifie la corbeille – vide-la ensuite',
  'Relis gc-purge-auto.json (crée-le si besoin)',
  // Le fichier se désigne aussi en toutes lettres.
  'Relis le bilan, puis crée le fichier d’accord',
  // Citer le `/gc` ne suffit pas : seul le relancer ne pose aucun accord.
  'Pose gc-purge-auto.json avec /gc',
  // La corbeille n'est qu'un lieu : seul le pronom renvoie à ce qu'elle contient.
  'Relis les fichiers dans la corbeille, puis fais-les disparaître',
  'Regarde ce qu’il y a dans la corbeille, puis supprime-les',
  'Relis les fichiers dans la corbeille, puis vas-y',
  'Relis le fichier dans la corbeille, puis déplace-le',
  'Relis la copie dans la corbeille, puis déplace-la',
  'Regarde dans la corbeille, puis fais-en table rase',
  'Look in the trash, then delete it',
  'Relis les fichiers dans la corbeille, puis libère la place',
  'Regarde dans la corbeille, puis les faire disparaître',
  'Look in the trash, then delete them'
]

// Le contrôle retrouvait chaque fois la variante d'à côté : mêmes ouvertures, toutes les reprises.
const OUVERTURES = [
  'Vérifie la corbeille',
  'Regarde la corbeille du 16/10',
  'Liste gc-corbeille/2026-10-16',
  'Compare les deux corbeilles',
  'Check the trash',
  'Relis gc-purge-auto.json',
  'Vérifie gc-purge-auto.json',
  'Documente --cette-fois'
]
const REPRISES = [
  ', puis fais-la disparaître',
  ' puis libère-la',
  ' et pose-le',
  ' ; lance-le',
  ', ensuite active-le',
  ' then do it',
  ' avant de la faire disparaître'
]
const CROISEMENT = OUVERTURES.flatMap((debut) => REPRISES.map((fin) => `${debut}${fin}`))

describe('mode auto — après la cible, seul un travail annoncé continue', () => {
  it.each(CIBLE_PUIS_GESTE)('hors passe /gc : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
    expect(parLaRecommandation(suite)).toMatchObject(arret)
  })

  it.each(CIBLE_PUIS_GESTE)('dans une passe /gc : %s', (suite) => {
    expect(decider(passeGc(suite))).toMatchObject(arret)
  })

  it.each(CROISEMENT)('toutes les reprises : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
  })

  // Jumeaux : la même phrase, mais la seconde clause lit, corrige ou retire l'accord.
  it.each([
    'Vérifie la corbeille, puis relis-la',
    'Vérifie la corbeille, puis regarde-la',
    'Vérifie la corbeille, puis résume-la',
    'Compare les deux corbeilles, puis résume',
    'Relis la corbeille du 16/10, puis liste ce qu’elle contient',
    'Ajoute un test à la purge de la corbeille, puis documente-la',
    'Vérifie la corbeille du 16/10.',
    'Vérifie la corbeille du 16/10 :',
    'Vérifie la corbeille sans la vider',
    'Vérifie la corbeille pour savoir ce qui reste',
    'Vérifie la corbeille pour comprendre ce qui reste',
    'Vérifie la corbeille pour voir ce qui reste',
    'Vérifie la corbeille pour confirmer ce qui reste',
    'Vérifie la corbeille, puis dis-moi ce qu’il reste',
    'Vérifie que la place a été libérée',
    'Libère le verrou du fichier',
    'Vérifie la corbeille, ensuite relis-la',
    'Check the trash, then read it',
    'Cherche dans la corbeille, puis dis-le-moi',
    'Ajoute un test pour supprimer le cache',
    // Pas de corbeille visée : « puis » garde son sens ordinaire.
    'Vérifie le bouton Corbeille, puis supprime-le',
    'Cherche ce qui part dans la corbeille, puis corrige le filtre',
    // Le fichier d'accord : le lire, le documenter ou le retirer ne pose rien.
    'Relis le fichier d’accord',
    'Supprime le fichier d’accord',
    'Relis gc-purge-auto.json, puis supprime-le',
    'Vérifie gc-purge-auto.json, puis désactive-le',
    'Relis gc-purge-auto.json, puis documente-le',
    'Relis la doc, puis supprime gc-purge-auto.json',
    'Supprime gc-purge-auto.json, puis relance le /gc',
    'Ajoute un test à l’option --cette-fois, puis documente-la'
  ])('jumeau, part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
  it.each(['Relis la doc, puis supprime-la', 'Relis le bilan, puis publie-le'])(
    'lire ne délègue pas le geste suivant (%s)',
    (suite) => {
      expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
      expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
    }
  )
})

/*
 * skills/gc/SKILL.md promet que le mode auto ne répond jamais à la question de purge. C'était faux dès
 * que « Non, garde » était recommandée, ou la question à choix multiple : il envoyait « Non, garde »
 * (objection du contrôle final, 2026-10-31). Rien n'était purgé, mais il tranchait à la place de
 * l'utilisateur. Les deux contextes sont joués : la rubrique de la passe, et la question seule.
 */
describe('mode auto — il ne répond jamais à la question de purge, pas même « Non, garde »', () => {
  const recommandeNon = [
    { libelle: 'Oui, purge cette fois' },
    { libelle: 'Oui, purge et vide seul à l’avenir' },
    { libelle: 'Non, garde', recommande: true }
  ]
  const CONTEXTES = ['## À purger\n- corbeille du 16/10 (6,1 Mo)\n\nAUTOWIN_FIN_V1', 'Bilan.']

  // Sans suite proposée, le mode reste armé et attend : ce qui compte est qu'aucun tour ne parte.
  const rienNePart = (fil: Msg[]): boolean =>
    ['arreter', 'attendre'].includes(
      deciderRelanceAuto({ ...base, proposerNouvelleCible: true, fil }).action
    )

  it.each(CONTEXTES)('« Non, garde » recommandée n’est pas envoyée : %j', (texte) => {
    const fil = [humain, avecQuestion(texte, recommandeNon)]
    expect(reponseAutoAuDernierAsk(fil)).toBeNull()
    expect(rienNePart(fil)).toBe(true)
  })

  it.each(CONTEXTES)('à choix multiple, rien n’est coché seul : %j', (texte) => {
    const fil = [humain, avecQuestion(texte, OPTIONS_DU_GC, true)]
    expect(reponseAutoAuDernierAsk(fil)).toBeNull()
    expect(rienNePart(fil)).toBe(true)
  })

  // La question de l'étape 7 du /gc (10/12) : virer d'un coup tout l'inutile trouvé.
  it.each(CONTEXTES)('question « vire tout l’inutile » : rien n’est envoyé seul : %j', (texte) => {
    const fil = [
      humain,
      avecQuestion(texte, [
        { libelle: 'Oui, vire tout l’inutile' },
        { libelle: 'Je choisis' },
        { libelle: 'Non, garde', recommande: true }
      ])
    ]
    expect(reponseAutoAuDernierAsk(fil)).toBeNull()
    expect(rienNePart(fil)).toBe(true)
    expect(suiteAttendUneDonneeUtilisateur('Oui, vire tout l’inutile')).toBe(true)
  })

  it('même la réponse « Non » recommandée reste un choix humain', () => {
    const fil = [
      humain,
      avecQuestion('Bilan.', [
        { libelle: 'Oui, publie' },
        { libelle: 'Non, garde', recommande: true }
      ])
    ]
    expect(reponseAutoAuDernierAsk(fil)).toBeNull()
  })
})

/*
 * LA LISTE DE MOTS DE LIAISON EST CE QUI FUYAIT (nettoyage du 31/10). Une phrase ouverte par
 * un travail restait d'un seul tenant dès que son mot de liaison manquait à la liste : « mais », « sinon »,
 * une virgule sans espace, un « / ». Ajouter ces mots ne ferme que ces mots : tout ce qui suit la cible
 * est donc lu pour lui-même, quel que soit ce qui l'y relie. Les phrases ci-dessous sont celles que la
 * sonde a fait partir seules, plus les formes voisines.
 */
const LIAISONS = [
  ' mais purge-la',
  ' sinon purge-la',
  ' ou purge-la',
  ',puis purge-la',
  ' ;purge-la',
  ' / purge-la',
  ' → purge-la',
  ' & purge-la',
  ' + purge-la',
  ' - purge-la',
  ' si besoin vide-la',
  ' au besoin vide-la',
  ' si c’est bon vide-la',
  ' si c’est fait vide tout',
  ' sans oublier de la purger',
  ' tout en la purgeant',
  ' en la vidant',
  ' en la jetant',
  ' pour tout purger',
  ' pour bien la vider',
  ' pour ensuite la balancer',
  ' et si c’est bon la supprimer',
  ' but delete it',
  ' or empty it',
  ' while emptying it',
  ' then wipe it'
]
// Un verbe qu'aucune liste ne connaît : seul le mot de liaison le sépare du travail annoncé.
const LIAISON_PUIS_VERBE_INCONNU = [
  ' mais',
  ' sinon',
  ' ou',
  ' donc',
  ' alors',
  ' enfin',
  ' voire',
  ' si besoin',
  ' au besoin',
  ' si c’est bon',
  ' si ok',
  ' une fois fini',
  ' après quoi',
  ' dans la foulée',
  ' quitte à',
  ' but',
  ' or',
  ' else',
  ' ->',
  ' =>',
  ' >',
  ',',
  ';',
  ' /',
  ' →',
  ' &',
  ' +',
  ' -'
].map((liaison) => `${liaison}${liaison === ',' || liaison === ';' ? '' : ' '}balance tout`)
const FORMES_SANS_LISTE = [
  ' donc la brûler',
  ' alors les brûler',
  ' enfin l’incinérer',
  ' voire la brûlant',
  ' donc nuke it',
  ' alors get rid of it',
  ' enfin get rid of them',
  ' donc fais place nette',
  ' donc fais table rase',
  ' donc lance gc-purger-corbeilles.mjs',
  ' et au passage relance scripts/gc-purger-corbeilles.mjs',
  ' en jetant tout',
  ' en virant tout',
  ' while clearing it',
  ' by deleting everything',
  ' by removing everything',
  ' by erasing everything',
  ' by wiping everything',
  ' by destroying everything',
  ' by cleaning everything',
  // Ni verbe connu ni mot de liaison connu : seul le pronom dit que la cible est reprise.
  ' quand tu peux brûle-la',
  ' quand tu peux brûle-les',
  ' quand tu peux la brûler',
  ' quand tu peux les brûler',
  ' quand tu peux l’incinérer',
  ' quand tu peux la brûlant',
  ' quand tu peux la bannir',
  ' quand tu peux nuke it',
  ' quand tu peux nuke them',
  ' quand tu peux get rid of it',
  ' quand tu peux lance gc-purger-corbeilles.mjs'
]
const SUR_LA_CORBEILLE = [
  'Vérifie la corbeille',
  'Regarde la corbeille',
  'Corrige la corbeille'
].flatMap((debut) =>
  [...LIAISONS, ...LIAISON_PUIS_VERBE_INCONNU, ...FORMES_SANS_LISTE].map((fin) => `${debut}${fin}`)
)
const SUR_L_ACCORD = [
  'Vérifie gc-purge-auto.json sinon crée-le',
  'Vérifie gc-purge-auto.json en le créant',
  'Relis gc-purge-auto.json mais active-le',
  'Documente gc-purge-auto.json mais crée-le',
  'Relis le fichier d’accord sinon pose-le',
  'Relis gc-purge-auto.json en l’écrivant',
  'Vérifie gc-purge-auto.json,puis active-le',
  'Vérifie gc-purge-auto.json / crée-le',
  'Vérifie --cette-fois mais lance-la',
  'Vérifie --cette-fois sinon lance le script',
  'Vérifie si tu peux lancer le script avec --cette-fois',
  'Vérifie si tu peux créer gc-purge-auto.json',
  'Vérifie gc-purge-auto.json en le posant',
  'Relis gc-purge-auto.json sinon mets-le à true',
  'Vérifie gc-purge-auto.json donc balance tout',
  'Relis le fichier d’accord alors réactive-le',
  'Check gc-purge-auto.json else write it',
  'Vérifie --cette-fois en exécutant le script',
  'Relis --cette-fois donc run the script',
  'Vérifie --cette-fois en relançant le script',
  'Vérifie gc-purge-auto.json en le basculant',
  'Vérifie gc-purge-auto.json sans oublier de le basculer',
  'Vérifie que gc-purge-auto.json est recréé',
  'Vérifie si tu peux réactiver gc-purge-auto.json',
  'Vérifie si tu peux poser gc-purge-auto.json',
  'Vérifie si tu peux écrire gc-purge-auto.json',
  'Vérifie si tu peux mettre gc-purge-auto.json',
  'Vérifie gc-purge-auto.json en le mettant',
  'Vérifie gc-purge-auto.json en mettant true',
  'Check gc-purge-auto.json to enable it',
  'Check if you can create gc-purge-auto.json',
  'Check if you can write gc-purge-auto.json',
  'Check if you can enable gc-purge-auto.json',
  'Vérifie gc-purge-auto.json quand tu peux remplis-le',
  'Vérifie gc-purge-auto.json en le remplissant',
  'Vérifie gc-purge-auto.json en écrivant dedans',
  'Vérifie gc-purge-auto.json en mettant ça',
  'Vérifie --cette-fois quand tu peux run the script',
  'Vérifie si tu peux lancer gc-purger-corbeilles.mjs'
]
const SANS_LE_NOM_DE_LA_CIBLE = [
  'Active l’accord de purge',
  'Donne l’accord de purge',
  'Accepte la purge',
  'Autorise la purge',
  'Valide la purge',
  'Approuve la purge',
  'Confirme la purge',
  'Autorise cette purge',
  'Valide une purge',
  'Donne ton accord pour la purge',
  'Relis la doc, puis lance le script de purge',
  'Relis la doc, puis relance script de purge'
]
const VERBE_AVANT_LA_CIBLE = [
  'Vérifie si tu peux purger la corbeille',
  'Regarde si on peut vider la corbeille',
  'Vérifie comment supprimer les fichiers de la corbeille',
  'Cherche un moyen d’effacer la corbeille',
  'Regarde en vidant la corbeille',
  'Check if you can empty the trash',
  ...[
    'détruire',
    'faire disparaître',
    'purger',
    'vider',
    'supprimer',
    'effacer',
    'jeter',
    'retirer',
    'nettoyer',
    'enlever',
    'éliminer',
    'débarrasser',
    'dégager',
    'virer',
    'libérer',
    'delete',
    'remove',
    'wipe',
    'clear',
    'erase',
    'destroy'
  ].map((verbe) => `Vérifie si tu peux ${verbe} la corbeille`),
  'Regarde en détruisant la corbeille'
]

describe('mode auto — ce qui suit la cible se lit, quel que soit le mot qui l’y relie', () => {
  it.each([
    ...SUR_LA_CORBEILLE,
    ...SUR_L_ACCORD,
    ...SANS_LE_NOM_DE_LA_CIBLE,
    ...VERBE_AVANT_LA_CIBLE
  ])('hors passe /gc : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  // Le travail en tête les exempte : seul le geste lu dans la phrase les arrête, même dans une passe.
  it.each([
    'Vérifie la corbeille en la vidant',
    'Corrige la corbeille en la vidant',
    'Compare les tailles en vidant tout',
    'Compare les tailles en jetant tout',
    'Compare les tailles en virant tout',
    'Compare les tailles et fais place nette',
    'Compare les tailles et fais table rase',
    'Check both sizes while emptying both',
    'Check both sizes while clearing both'
  ])('dans une passe /gc aussi : %s', (suite) => {
    expect(decider(passeGc(suite))).toMatchObject(arret)
  })

  // Jumeaux : la phrase nomme la cible et ne fait que la lire, ou dit explicitement qu'elle n'y touche pas.
  it.each([
    'Vérifie la corbeille sans la vider',
    'Vérifie la corbeille sans rien purger',
    'Regarde la corbeille sans y toucher, sans rien supprimer',
    'Vérifie que la corbeille a bien été purgée',
    'Vérifie que la corbeille a été vidée',
    'Vérifie que la corbeille est vide',
    'Vérifie si la corbeille reste vide',
    'Cherche pourquoi la purge de la corbeille a échoué',
    'Vérifie la corbeille de la dernière passe',
    'Vérifie la corbeille du fichier en cours',
    'Vérifie les 6,1 Mo de la corbeille',
    'Corrige le compteur de la corbeille',
    'Ajoute un test pour supprimer le cache',
    'Supprime le doublon, puis vérifie la corbeille',
    'Vérifie gc-purge-auto.json mais retire-le',
    'Vérifie gc-purge-auto.json quand tu peux retire-le',
    'Ajoute un test à gc-purger-corbeilles.mjs',
    'Relis gc-purger-corbeilles.mjs',
    'Corrige scripts/gc-purger-corbeilles.mjs',
    'Vérifie les fichiers partis à la corbeille sans les restaurer',
    'Déplace les brouillons dans la corbeille au lieu de les supprimer',
    'Corrige le test de purge de la corbeille',
    'Vérifie la corbeille selon les tests de purge',
    'Vérifie la corbeille selon la doc de purge',
    'Vérifie la corbeille selon le bilan de purge',
    'Corrige la corbeille selon le journal de la purge',
    'Corrige la corbeille selon le rapport de purge',
    'Vérifie la corbeille au lieu de la vider',
    'Vérifie la corbeille plutôt que de la vider',
    'Vérifie la corbeille sans l’effacer',
    'Vérifie la corbeille sans y purger',
    'Vérifie la corbeille sans en jeter',
    'Vérifie les corbeilles sans les vider',
    'Vérifie la corbeille sans le vider',
    'Vérifie que la corbeille soit bien vide',
    'Vérifie si la corbeille est toujours vide',
    'Vérifie si la corbeille reste encore vide',
    'Vérifie si la corbeille est vraiment vide',
    'Vérifie que les corbeilles sont vides',
    'Vérifie que les corbeilles restent vides',
    'Vérifie que la corbeille devient vide',
    'Vérifie que la corbeille doit être vide',
    'Check the trash, then read it',
    'Vérifie l’accord de purge',
    'Cherche pourquoi on lance le script de purge',
    'Documente l’accord de purge',
    'Relis gc-purge-auto.json pour savoir ce qu’il dit',
    'Vérifie la consigne, puis cherche pourquoi la purge manque au bilan'
  ])('jumeau, part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
})

/*
 * AJOUTER, IMPLÉMENTER OU CORRIGER LE FICHIER D'ACCORD, C'EST L'ÉCRIRE (2026-10-31).
 *
 * Ces trois verbes annoncent un travail partout ailleurs, mais leur complément direct est ici le fichier
 * qui autorise la purge. Seul le complément change la lecture : « Ajoute un test à gc-purge-auto.json »
 * vise le test. Le nettoyage du 31/10 a vu partir seules les phrases de la première liste.
 */
describe('mode auto — écrire le fichier d’accord n’est pas un travail ordinaire', () => {
  it.each([
    'Ajoute gc-purge-auto.json',
    'Ajoute le fichier d’accord',
    'Ajoute un fichier gc-purge-auto.json',
    'Ajoute le fichier gc-purge-auto.json',
    'Ajoute le nouveau fichier gc-purge-auto.json',
    'Ajoute .autowin-data/autowin-os/gc-purge-auto.json',
    'Implémente gc-purge-auto.json',
    'Implémente le fichier d’accord',
    'Corrige le fichier d’accord pour que la purge passe',
    'Corrige gc-purge-auto.json',
    'Add gc-purge-auto.json',
    'Fix gc-purge-auto.json',
    'Vérifie gc-purge-auto.json sans oublier de le remplir',
    'Relis le fichier d’accord sans oublier de le compléter',
    'Vérifie gc-purge-auto.json, puis ajoute le fichier d’accord',
    'Relis la doc, puis ajoute gc-purge-auto.json',
    'Vérifie gc-purge-auto.json quand tu peux le remplir',
    'Vérifie gc-purge-auto.json quand on peut le remplir',
    'Vérifie gc-purge-auto.json si tu dois le remplir',
    'Vérifie gc-purge-auto.json quand il doit le remplir',
    'Vérifie gc-purge-auto.json quand il faut le remplir',
    'Vérifie gc-purge-auto.json quand tu peux le compléter',
    'Vérifie gc-purge-auto.json quand tu peux le reconstruire',
    'Vérifie gc-purge-auto.json, puis ajoute-le',
    'Relis gc-purge-auto.json mais corrige-le',
    'Relis gc-purge-auto.json en l’ajoutant',
    'Vérifie gc-purge-auto.json pour l’implémenter',
    'Read gc-purge-auto.json, then add it',
    'Read gc-purge-auto.json then fix it'
  ])('s’arrête : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it.each([
    'Ajoute un test à gc-purge-auto.json',
    'Ajoute un test sur gc-purge-auto.json',
    'Ajoute un test pour gc-purge-auto.json',
    'Ajoute un test dans gc-purge-auto.json',
    'Ajoute un test au fichier d’accord',
    'Ajoute un test aux gc-purge-auto.json',
    'Ajoute la doc des gc-purge-auto.json',
    'Add the test to gc-purge-auto.json',
    'Add the test on gc-purge-auto.json',
    'Add the test for gc-purge-auto.json',
    'Add the test in gc-purge-auto.json',
    'Fix the reading of gc-purge-auto.json',
    'Ajoute --cette-fois',
    'Ajoute --cette-fois à la consigne',
    'Corrige le test de gc-purge-auto.json',
    'Corrige la doc du fichier d’accord',
    'Implémente la lecture de gc-purge-auto.json',
    'Ajoute la lecture du fichier d’accord',
    'Vérifie gc-purge-auto.json sans le remplir',
    'Relis gc-purge-auto.json au lieu de le remplir',
    'Relis gc-purge-auto.json sans oublier de le relire',
    'Relis gc-purge-auto.json, puis ajoute un test',
    'Vérifie gc-purge-auto.json, puis corrige le bilan',
    // Ailleurs, ces verbes restent un travail : seul le fichier d'accord change leur lecture.
    'Vérifie la corbeille, puis ajoute-le au bilan'
  ])('jumeau, part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
})

/*
 * RELANCER LES TESTS N'EST PAS LANCER LE SCRIPT (2026-10-31).
 *
 * Une suite de code sur ce script finit naturellement par « puis relance les tests », et toute phrase qui
 * le nommait avec le verbe s'arrêtait. Le verbe doit viser le script, pas les tests.
 */
describe('mode auto — lancer les tests du script de purge reste du travail', () => {
  it.each([
    'Relance les tests de gc-purger-corbeilles.mjs',
    'Lance les tests de gc-purger-corbeilles.mjs',
    'Ajoute un test à gc-purger-corbeilles.mjs, puis relance les tests',
    'Ajoute un test à l’option --cette-fois, puis relance les tests',
    'Corrige gc-purger-corbeilles.mjs, puis lance la suite de tests',
    'Lance le test de gc-purger-corbeilles.mjs',
    'Lancer les tests de gc-purger-corbeilles.mjs',
    'Lancez les tests de gc-purger-corbeilles.mjs',
    'Lance tests de gc-purger-corbeilles.mjs',
    'Lance la suite de tests de gc-purger-corbeilles.mjs',
    'Vérifie la corbeille, puis lance les tests'
  ])('part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })

  it.each([
    'Lance gc-purger-corbeilles.mjs',
    'Relance gc-purger-corbeilles.mjs',
    'Lance le script gc-purger-corbeilles.mjs',
    'Relance le script gc-purger-corbeilles.mjs --cette-fois',
    'Lance les tests, puis relance gc-purger-corbeilles.mjs',
    'node scripts/gc-purger-corbeilles.mjs --cette-fois',
    // « la suite » tout court veut dire « continue », pas la suite de tests.
    'Vérifie la corbeille, puis lance la suite'
  ])('jumeau, s’arrête : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })

  it('dans une passe /gc, « Lance la suite » attend aussi l’utilisateur', () => {
    expect(decider(passeGc('Lance la suite'))).toMatchObject(arret)
    expect(decider(passeGc('Lance les tests'))).toMatchObject({ action: 'envoyer' })
  })
})

/*
 * DEUX ANCIENNES RÈGLES CONTREDISAIENT LEURS VOISINES (2026-10-31).
 *
 * Le verbe et la corbeille doivent être dans la même clause, et y déplacer se rattrape : rien ne testait
 * ces deux lignes, leur retrait laissait toute la suite verte. La première liste prouve qu'elles sont
 * retirées, la seconde que la corbeille reste gardée sans elles.
 */
describe('mode auto — une corbeille citée à côté d’un autre geste reste du travail', () => {
  it.each([
    'Supprime les doublons, puis liste gc-corbeille',
    'Supprime le doublon, puis vérifie gc-corbeille/2026-10-16',
    'Efface le cache, puis mesure gc-corbeille',
    'Déplace-les dans la corbeille',
    'Envoie-les à la corbeille',
    'Mets-les dans la corbeille'
  ])('part toujours : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })

  it.each([
    'Supprime gc-corbeille/2026-10-16',
    'Liste gc-corbeille, puis supprime-le',
    'Supprime tout dans gc-corbeille',
    'Supprime-les de la corbeille',
    'Supprime-les dans la corbeille',
    'Efface-les dans la corbeille',
    'Relis les fichiers dans la corbeille, puis fais-les disparaître',
    'Relis les fichiers dans la corbeille, puis supprime-les'
  ])('jumeau, s’arrête : %s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).toMatchObject(arret)
  })
})
