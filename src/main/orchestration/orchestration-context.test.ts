import { describe, expect, it } from 'vitest'
import { collectOrchestrationContext } from './orchestration-context'

describe('collecte de contexte d’orchestration', () => {
  it('porte conversation, état et workflows ouverts avant le framing', () => {
    const context = collectOrchestrationContext({
      task: 'implémenter une évolution',
      conversation: { id: 'conv-1', title: 'Paiement', runPaths: ['C:/workflow/RUN.md'] },
      app: { tab: 'workflows' },
      runs: [{ subject: 'paiement', status: 'open', blocked: false }]
    })
    expect(context).toMatch(/^\[COLLECTE DE CONTEXTE/)
    expect(context).toContain('Conversation: conv-1 — Paiement')
    expect(context).toContain('Workflows attachés: 1')
    expect(context).toContain('paiement (open)')
  })

  /**
   * Défaut mesuré le 2026-10-22 (run « option-c-fichier-poste-agent-tient-mvjxdkx3 ») : le
   * cadrage avait été rattaché au fil par `attach_run`, mais la collecte n'en donnait que le NOMBRE
   * (« Workflows attachés: 1 », lu dans la trace du run). Le run a cherché le RUN.md ailleurs, ne l'a
   * pas trouvé, et a refait un cadrage (10 $) qui s'écartait de l'option choisie.
   */
  it('donne le CHEMIN des RUN.md rattachés, le plus récent d’abord, borné', () => {
    const runPaths = Array.from({ length: 7 }, (_, i) => `C:/runs/conv-9/r${i}-workspace/RUN.md`)
    const context = collectOrchestrationContext({
      task: 'construis l’option C',
      conversation: { id: 'conv-9', runPaths }
    })
    expect(context).toContain('Workflows attachés: 7')
    const lignes = context.split('\n')
    const r6 = lignes.findIndex((l) => l.includes('r6-workspace/RUN.md'))
    const r2 = lignes.findIndex((l) => l.includes('r2-workspace/RUN.md'))
    expect(r6).toBeGreaterThan(-1)
    expect(r2).toBeGreaterThan(r6)
    expect(context).not.toContain('r1-workspace/RUN.md')
    expect(context).toMatch(/lis-le avant de cadrer/)
  })

  /**
   * Défaut mesuré le 2026-08-23 : le sous-agent recevait la phrase-tâche NUE, sans une
   * ligne du fil qui l'avait produite — le type d'entrée n'avait même pas de champ `messages`. Il ne
   * pouvait donc pas LIRE l'intention de l'utilisateur, seulement la deviner à partir d'une phrase
   * hors contexte. C'est le mécanisme qui fait exécuter la lettre plutôt que le besoin.
   */
  it('porte les échanges récents de la conversation, pour que l’intention soit lisible', () => {
    const context = collectOrchestrationContext({
      task: 'corrige l’historique',
      conversation: {
        id: 'conv-1376',
        messages: [
          { role: 'user', content: 'quand je reviens dans ma conversation je vois plus l’historique' },
          { role: 'assistant', content: 'Diagnostic : le cache est écrasé avant d’être amorcé.' }
        ]
      }
    })
    expect(context).toContain('je vois plus l’historique')
    expect(context).toContain('le cache est écrasé')
  })

  it('borne le fil repris et n’invente aucune fenêtre à lui', () => {
    const messages = Array.from({ length: 40 }, (_, i) => ({
      role: 'user' as const,
      content: `message numéro ${i} ${'x'.repeat(2000)}`
    }))
    const context = collectOrchestrationContext({ task: 't', conversation: { id: 'c', messages } })
    // La fenêtre est celle du routeur (10 derniers messages) — pas une seconde vérité.
    // Une demande de l'utilisateur y passe ENTIÈRE (orchestration-context.demande-entiere.test.ts).
    expect(context).toContain('message numéro 39')
    expect(context).not.toContain('message numéro 29')
    expect(context).toContain(`message numéro 39 ${'x'.repeat(2000)}`)
  })

  it('reste tolérant quand la conversation n’a aucun message', () => {
    const vide = collectOrchestrationContext({ task: 't', conversation: { id: 'c', messages: [] } })
    const absent = collectOrchestrationContext({ task: 't', conversation: { id: 'c' } })
    expect(vide).toContain('Conversation: c')
    expect(absent).toContain('Conversation: c')
    expect(vide).not.toContain('Échanges récents')
    expect(absent).not.toContain('Échanges récents')
  })

  it('conserve un fallback explicite quand une source est indisponible', () => {
    const context = collectOrchestrationContext({ task: 'tâche', unavailable: ['état application'] })
    expect(context).toContain('Runs en cours/bloqués: aucun observé')
    expect(context).toContain('Sources indisponibles (fallback sûr): état application')
  })
})

/**
 * Défaut mesuré : les objections du juge sont INTRA-run (`phaseOutputs`), donc perdues
 * au run suivant de la même conversation, et tout tour antérieur à la fenêtre reprise disparaît
 * sans trace. Le contexte doit porter les deux — c'est le seul texte qui traverse vers les phases.
 */
describe('mémoire inter-runs dans le contexte', () => {
  it('porte les findings du juge des runs précédents de la conversation', () => {
    const context = collectOrchestrationContext({
      task: 'reprendre le travail',
      conversation: { id: 'conv-1405' },
      runsPrecedents: [
        {
          besoin: 'cadrer la mémoire',
          status: 'red',
          verdict: 'REJET',
          findings: ['F1 aucun test rouge fourni', 'F2 le wiring n’est pas prouvé']
        }
      ]
    })
    expect(context).toContain('FINDINGS DU JUGE — runs précédents de cette conversation')
    expect(context).toContain('REJET')
    expect(context).toContain('F1 aucun test rouge fourni')
    expect(context).toContain('F2 le wiring n’est pas prouvé')
  })

  it('porte un résumé d’une ligne des tours antérieurs à la fenêtre', () => {
    const context = collectOrchestrationContext({
      task: 'reprendre',
      conversation: { id: 'conv-1405' },
      toursAnterieurs: ['U: premier besoin exprimé au tour 1', 'A: diagnostic initial']
    })
    expect(context).toContain('Tours antérieurs (résumé — hors fenêtre reprise)')
    expect(context).toContain('premier besoin exprimé au tour 1')
  })

  it('n’ajoute aucun bloc quand la conversation n’a ni run passé ni tour hors fenêtre', () => {
    const context = collectOrchestrationContext({ task: 'x', conversation: { id: 'conv-1' } })
    expect(context).not.toContain('FINDINGS DU JUGE')
    expect(context).not.toContain('Tours antérieurs')
  })

  it('joint la dernière réponse de l’assistant en entier (conv-798, tour d97a3d36)', () => {
    const reponse = `Stack
| Format stocké | JSON |
${'y'.repeat(1500)}
FIN-DE-REPONSE`
    const context = collectOrchestrationContext({
      task: 'judge cette archi',
      conversation: {
        id: 'c',
        messages: [
          { role: 'user', content: 'quelle stack ?' },
          { role: 'assistant', content: reponse },
          { role: 'user', content: 'judge cette archi' }
        ]
      }
    })
    expect(context).toContain('FIN-DE-REPONSE')
    expect(context).toContain('| Format stocké | JSON |\n')
  })
})

/**
 * 2026-10-22 : le contexte d'un run joignait la derniere reponse EN ENTIER, page
 * `html-render` comprise — balises et `<style>` jusqu'a 12 000 caracteres. Le run lit desormais le
 * texte VISIBLE de la page. Entree qui ferait echouer une mauvaise correction : la couleur `#e3ba55`.
 */
describe('contexte d’un run : les pages html-render y arrivent en texte visible', () => {
  const page = `Bilan :\n\`\`\`html-render\n<style>.c{color:#e3ba55}</style>\n${'<p class="c">LIGNE-VUE</p>\n'.repeat(900)}\`\`\`\nFIN-DU-BILAN`

  it('la dernière réponse jointe en entier ne porte plus le code de la page', () => {
    const context = collectOrchestrationContext({
      task: 'juge ça',
      conversation: {
        id: 'conv-1074',
        messages: [
          { role: 'user', content: 'montre le bilan' },
          { role: 'assistant', content: page }
        ]
      }
    })
    expect(context).toContain('LIGNE-VUE')
    expect(context).toContain('FIN-DU-BILAN')
    expect(context).not.toContain('#e3ba55')
    expect(context).not.toMatch(/<\/?(p|style)\b/i)
  })

  it('les échanges récents (600 caractères) ne montrent pas non plus de balises', () => {
    const context = collectOrchestrationContext({
      task: 'continue',
      conversation: {
        id: 'conv-1074',
        messages: [
          {
            role: 'assistant',
            content: '```html-render\n<div style="color:#e3ba55">COURT</div>\n```'
          }
        ]
      }
    })
    expect(context).toContain('COURT')
    expect(context).not.toContain('#e3ba55')
  })
})

/**
 * « Runs en cours/bloqués » disait « green, bloqué » d'un run validé qui attend une réponse de
 * l'utilisateur. L'agent suivant le prenait pour un échec à réparer.
 * L'entrée qui ferait échouer ce test si la correction était fausse : un run bloqué sans décision
 * attendue, qui doit garder « bloqué ».
 */
describe('la décision attendue dans la liste des runs', () => {
  it('nomme la décision attendue au lieu de « bloqué »', () => {
    const context = collectOrchestrationContext({
      task: 't',
      runs: [{ subject: 'build-lave', status: 'green', blocked: true, decisionAttendue: true }]
    })
    expect(context).toContain('build-lave (green, en attente de la décision de l’utilisateur)')
    expect(context).not.toContain('bloqué)')
  })

  it('garde « bloqué » pour un run qui n’attend aucune décision', () => {
    const context = collectOrchestrationContext({
      task: 't',
      runs: [{ subject: 'build-rouge', status: 'red', blocked: true }]
    })
    expect(context).toContain('build-rouge (red, bloqué)')
  })
})

/**
 * Les 8 places de « Runs en cours/bloqués » prenaient les 8 PREMIERS runs : le 2026-11-05, les huit
 * étaient des essais (`build-nouvelle-falaise-o-1916-deja-<horodatage>`), et l'agent ne
 * voyait plus aucun autre run. Le sujet se lit sans son horodatage
 * en base 36 (`runs/conv-runs.ts`) ; l'entrée qui ferait échouer ce test : 33 essais d'un même sujet
 * devant deux autres runs.
 */
describe('la liste des runs regroupe les essais d’un même sujet', () => {
  const essais = Array.from({ length: 33 }, (_, i) => ({
    subject: `build-nouvelle-falaise-o-1916-deja-${(Date.UTC(2026, 10, 5) + i * 60_000).toString(36)}`,
    status: 'red',
    blocked: true
  }))

  it('compte les essais au lieu de les répéter, et laisse leur place aux autres runs', () => {
    const context = collectOrchestrationContext({
      task: 't',
      runs: [
        ...essais,
        { subject: 'build-split-part-2-mw38cm5s', status: 'open', blocked: false },
        { subject: 'build-traite-ensemble-mw373r3g', status: 'open', blocked: false }
      ]
    })
    const ligne = context.split('\n').find((l) => l.startsWith('Runs en cours/bloqués:')) ?? ''
    expect(ligne).toContain(`${essais[0].subject} (red, bloqué) ×33 essais du même sujet`)
    expect(ligne.match(/build-nouvelle-falaise/g)).toHaveLength(1)
    expect(ligne).toContain('build-split-part-2-mw38cm5s (open)')
    expect(ligne).toContain('build-traite-ensemble-mw373r3g (open)')
  })

  it('dit la répartition des états quand les essais ne finissent pas pareil', () => {
    const context = collectOrchestrationContext({
      task: 't',
      runs: [
        { subject: 'build-falaise-mw34ajhv', status: 'open', blocked: false },
        { subject: 'build-falaise-mw2qz5o0', status: 'red', blocked: true },
        { subject: 'build-falaise-mw2pqaoj', status: 'red', blocked: true }
      ]
    })
    expect(context).toContain(
      'build-falaise-mw34ajhv (open) ×3 essais du même sujet (1 open, 2 red)'
    )
  })

  it('borne la liste à 8 SUJETS', () => {
    const context = collectOrchestrationContext({
      task: 't',
      runs: Array.from({ length: 10 }, (_, i) => ({
        subject: `build-sujet-${i}-mw34ajhv`,
        status: 'open',
        blocked: false
      }))
    })
    expect(context).toContain('build-sujet-7-mw34ajhv')
    expect(context).not.toContain('build-sujet-8-mw34ajhv')
  })
})

// Le bout « données » (fil en vol, rouges anciens) se prouve sur le bus : commands.snapshot-runs-en-cours.test.ts.
describe('un run dont l’agent tourne', () => {
  it('se lit « en cours », pas « bloqué »', () => {
    const context = collectOrchestrationContext({
      task: 't',
      runs: [
        { subject: 'scout-jeu-my2re44u', status: 'open', blocked: false, enCours: true },
        { subject: 'build-fige-mxky932y', status: 'open', blocked: true }
      ]
    })
    expect(context).toContain('scout-jeu-my2re44u (open, en cours)')
    expect(context).toContain('build-fige-mxky932y (open, bloqué)')
  })
})
