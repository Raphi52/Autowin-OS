import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { AgentPilot, type PilotEvent } from './agent-pilot'
import { configureAutowinAppDataBase } from '../app/app-data'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { CATALOG } from '../commands/catalogue'
import type { CommandResult, PromptSnapshot } from '../commands/commands'
import type { ExecutionEvidence } from '../providers/types'
import { createChatTurn, reduceChatTurn, type ChatTurnEvent } from '../../shared/chat-turn'

/**
 * UN TOUR N'EST REJOUÉ QUE POUR CE QUI LE DEMANDE VRAIMENT.
 *
 * Constat reproduit : après `brain_read` puis `skill_charger`, deux lectures, le tour était relancé
 * pour « conclure » — un second appel de 58,6 s. Les deux chemins marquaient tout appel d'outil comme
 * une action. Ici le VRAI pilote et le VRAI catalogue, par les deux voies : l'outil direct du modèle
 * (le serveur d'outils est remplacé par un faux, qui rend la main à l'exécuteur du tour) et le texte
 * `<cmd>`. L'oracle est le nombre d'appels au modèle et ce que le fil affiche.
 */
let racine = ''
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'une-seule-relance-'))
  configureAutowinAppDataBase(racine)
})
afterEach(async () => {
  // Les dépôts du tour partent en arrière-plan : le dossier se retire une fois qu’ils sont posés.
  await attendreFichier()
  configureAutowinAppDataBase(undefined)
  rmSync(racine, { recursive: true, force: true, maxRetries: 5 })
})

const snapshotForPrompt = async (): Promise<PromptSnapshot> => ({
  tab: 'chat',
  providers: [],
  runsBlocked: [],
  conversationsCount: 0
})

/** Ce que l'utilisateur lit : les événements du pilote passés dans le réducteur du fil. */
function texteDuFil(events: PilotEvent[]): string {
  let etat = createChatTurn('tour-test')
  for (const e of events) {
    const ev = e as unknown as ChatTurnEvent & { text?: string; iteration?: number }
    if (ev.kind === 'delta' || ev.kind === 'stream-reset' || ev.kind === 'command')
      etat = reduceChatTurn(etat, ev)
    else if ((e.kind as string) === 'think' && ev.text)
      etat = reduceChatTurn(etat, {
        kind: 'delta',
        streamId: `fallback:${ev.iteration ?? 0}`,
        text: ev.text
      })
  }
  return etat.parts.flatMap((p) => (p.kind === 'text' ? [p.text] : [])).join('\n')
}

type Geste = { outil: string; args?: Record<string, unknown> } | { statut: string } | string
interface Appel {
  gestes: Geste[]
  /** Codex diffuse tous ses messages mais ne rend que le dernier ; par défaut, tout le texte. */
  texteFinal?: string
  executionEvidence?: ExecutionEvidence[]
}

const OK: CommandResult = { ok: true, data: { contenu: 'lu' } }

async function jouer(
  voie: 'native' | 'commande',
  appels: Appel[],
  options: {
    demande?: string
    exec?: (nom: string) => CommandResult
    soigne?: boolean
    dossier?: string
  } = {}
): Promise<{ appels: number; consignes: string[]; fil: string; fin: string; executees: string[] }> {
  const consignes: string[] = []
  const executees: string[] = []
  let executerOutil: ((nom: string, args: Record<string, unknown>) => Promise<unknown>) | undefined
  const send = vi.fn(
    async (
      _provider: string,
      messages: { content: string }[],
      _options: unknown,
      onChunk?: (chunk: { delta: string; status?: string }) => void
    ) => {
      consignes.push(messages.map((m) => m.content).join('\n'))
      const appel = appels.shift() ?? { gestes: [''] }
      let text = ''
      for (const geste of appel.gestes) {
        if (typeof geste === 'string') {
          text += geste
          onChunk?.({ delta: geste })
        } else if ('statut' in geste) onChunk?.({ delta: '', status: geste.statut })
        else if (voie === 'native') await executerOutil?.(geste.outil, geste.args ?? {})
        else {
          const commande = `<cmd>${JSON.stringify({ name: geste.outil, args: geste.args ?? {} })}</cmd>`
          text += commande
          onChunk?.({ delta: commande })
        }
      }
      return {
        text: appel.texteFinal ?? text,
        provider: 'claude',
        ...(appel.executionEvidence ? { executionEvidence: appel.executionEvidence } : {})
      }
    }
  )
  const bus = {
    catalog: () => CATALOG,
    snapshotForPrompt,
    exec: vi.fn(async (nom: string) => {
      executees.push(nom)
      return options.exec?.(nom) ?? OK
    })
  }
  const pilote = new AgentPilot(
    {
      send,
      describePrompt: () => ({
        provider: 'claude',
        transport: 'fixture',
        messages: [],
        options: {},
        limitation: 'test'
      })
    } as never,
    {
      getBinding: () => ({ provider: 'claude', model: 'claude-test', reasoningEffort: 'low' })
    } as never,
    bus as never,
    undefined,
    undefined,
    () => options.dossier ?? '',
    voie === 'native' && {
      demarrer: (async (lanceur: { exec: typeof executerOutil }) => {
        executerOutil = lanceur.exec
        return {
          configMcp: () => '{}',
          nomsExposes: () => [],
          arreter: async () => undefined
        }
      }) as never
    }
  )
  const events: PilotEvent[] = []
  await pilote.chat(
    [{ role: 'user', content: options.demande ?? 'que dit la note ?' }],
    (event) => events.push(event),
    undefined,
    12,
    'conv-une-seule-relance',
    undefined, // signal
    undefined, // drainDirectives
    undefined, // bindingOverride
    undefined, // turnId
    undefined, // runtimeBinding
    undefined, // recoveredProviderCall
    undefined, // onProviderJournal
    undefined, // sendLimits
    undefined, // routingUserMessageOverride
    undefined, // tourCoupePourCeMessage
    options.soigne ?? true
  )
  const fin = events.filter((e) => e.kind === 'done').at(-1) as { text?: string } | undefined
  return {
    appels: send.mock.calls.length,
    consignes,
    fil: texteDuFil(events),
    fin: fin?.text ?? '',
    executees
  }
}

/** Le découpage des appels n'est pas le même : un outil direct rend la main dans l'appel. */
const puisRepondre = (
  voie: 'native' | 'commande',
  outils: { outil: string; args?: Record<string, unknown> }[],
  reponse: string
): Appel[] =>
  voie === 'native'
    ? [{ gestes: [...outils, reponse] }]
    : [{ gestes: outils }, { gestes: [reponse] }]
const appelsSansRelance = (voie: 'native' | 'commande'): number => (voie === 'native' ? 1 : 2)

const REPONSE = 'La note dit de publier à la fin du tour.'
const CLOTURE =
  '\n\n✅ Fait\n1. Tâche créée.\n\n📍 Maintenant : elle est active.\n⏳ Reste à faire : rien.\n👉 Recommandé : aucune suite.'
const LECTURES = [
  { outil: 'brain_read', args: { path: 'knowledge/x.md' } },
  { outil: 'skill_charger', args: { nom: 'look' } }
]

describe.each(['native', 'commande'] as const)('voie %s', (voie) => {
  const preuve =
    'Fiche [3174](https://exemple.test/3174) liée à la demande 2225, relecteur confirmé.'
  const bilan = CLOTURE.replace('Tâche créée.', preuve)
  const refus = { ok: false, error: 'paramètre manquant' } as const

  it('deux échecs réparés conservent les preuves dans le fil et dans la réponse finale', async () => {
    const gestes = ['sql_query', 'sql_query', 'grow_bilan', 'grow_bilan', 'get_state']
    const issues: CommandResult[] = [refus, OK, refus, OK, { ok: true, data: { contenu: preuve } }]
    const { appels, fil, fin, executees } = await jouer(
      voie,
      [
        ...puisRepondre(
          voie,
          gestes.map((outil) => ({ outil })),
          bilan
        ),
        { gestes: ['Les trois actions restent à confirmer.'] }
      ],
      { demande: 'Vérifie la fiche et le relecteur.', exec: () => issues.shift() ?? OK }
    )
    expect(executees).toEqual(gestes)
    // L'app ferme « Fait » par sa ligne Rendement ; le reste doit être rendu mot pour mot.
    const ligneDeLApp = /^\d+\. Rendement — .*\n/mu
    expect(fil).toMatch(ligneDeLApp)
    expect(fil.replace(ligneDeLApp, '').trim()).toBe(bilan.trim())
    expect(fin.replace(ligneDeLApp, '')).toBe(bilan.trim())
    expect(appels).toBe(appelsSansRelance(voie))
  })

  it('reprend la seule cible en échec avec les résultats déjà obtenus, puis s’arrête', async () => {
    const a = { outil: 'brain_read', args: { path: 'a.md' } }
    const b = { outil: 'brain_read', args: { path: 'b.md' } }
    const issues: CommandResult[] = [refus, { ok: true, data: { contenu: preuve } }, OK]
    const { appels, consignes, executees, fil, fin } = await jouer(
      voie,
      [
        ...puisRepondre(voie, [a, b], bilan),
        ...puisRepondre(voie, [a], `Les deux notes sont lues.\n${bilan}`),
        { gestes: ['Les trois actions restent à confirmer.'] }
      ],
      { demande: 'Vérifie les deux notes.', exec: () => issues.shift() ?? OK }
    )
    const reprise = consignes[appelsSansRelance(voie)]
    expect(reprise).toContain('brain_read (a.md) : paramètre manquant')
    expect(reprise).not.toContain('brain_read (b.md)')
    expect(reprise).toContain('ÉMETTRE DES COMMANDES')
    expect(reprise).toContain(bilan.trim())
    expect(executees).toEqual(['brain_read', 'brain_read', 'brain_read'])
    expect(appels).toBe(2 * appelsSansRelance(voie))
    expect(fil).toContain('Les deux notes sont lues.')
    expect(fil.match(/✅ Fait/g)).toHaveLength(1)
    expect(fin).toContain(preuve)
  })

  it('deux lectures puis la réponse : aucun appel de plus', async () => {
    const { appels, fil, executees } = await jouer(voie, puisRepondre(voie, LECTURES, REPONSE))
    expect(executees).toEqual(['brain_read', 'skill_charger'])
    expect(appels).toBe(appelsSansRelance(voie))
    expect(fil).toContain(REPONSE)
  })

  it('si la première reprise ignore le travail restant, la seconde permet encore d’agir', async () => {
    const lecture = { outil: 'brain_read', args: { path: 'a.md' } }
    const issues: CommandResult[] = [refus, OK]
    const { appels, consignes, executees, fin } = await jouer(
      voie,
      [
        ...puisRepondre(voie, [lecture], 'La note reste à confirmer.'),
        { gestes: ['La note reste à confirmer.'] },
        ...puisRepondre(voie, [lecture], 'La note est lue.')
      ],
      { exec: () => issues.shift() ?? OK }
    )
    const seconde = consignes[appelsSansRelance(voie) + 1]
    expect(seconde).not.toContain('SANS aucune commande')
    expect(seconde.match(/ÉMETTRE DES COMMANDES/g)).toHaveLength(2)
    expect(executees).toEqual(['brain_read', 'brain_read'])
    expect(appels).toBe(2 * appelsSansRelance(voie) + 1)
    expect(fin).toBe('La note est lue.')
  })

  it('lecture et écriture mêlées : le bloc de fin est demandé', async () => {
    const { appels, consignes } = await jouer(voie, [
      ...puisRepondre(voie, [...LECTURES, { outil: 'task_create', args: {} }], 'Tâche créée.'),
      { gestes: [`Tâche créée.${CLOTURE}`] }
    ])
    expect(appels).toBe(appelsSansRelance(voie) + 1)
    expect(consignes.at(-1)).toContain('ta réponse ne CONCLUT pas')
  })

  it('une écriture qui ÉCHOUE reste une tentative d’écriture, et son échec doit être dit', async () => {
    const reponse = `La tâche est prête.${CLOTURE}`
    const { consignes } = await jouer(
      voie,
      [...puisRepondre(voie, [{ outil: 'task_create' }], reponse), { gestes: [reponse] }],
      { exec: () => ({ ok: false, error: 'disque plein' }) }
    )
    expect(consignes[appelsSansRelance(voie)]).toContain(
      'une action de ce tour a ÉCHOUÉ et n’a pas été reprise.\n- task_create : disque plein'
    )
  })

  it('une lecture qui ÉCHOUE est signalée, sans réclamer de bloc de fin', async () => {
    const { consignes } = await jouer(
      voie,
      [
        ...puisRepondre(voie, [{ outil: 'brain_read' }], REPONSE),
        { gestes: ['La lecture de la note a échoué : je ne peux pas la résumer.'] }
      ],
      { exec: () => ({ ok: false, error: 'note introuvable' }) }
    )
    expect(consignes[appelsSansRelance(voie)]).toContain(
      'une action de ce tour a ÉCHOUÉ et n’a pas été reprise.\n- brain_read : note introuvable'
    )
    expect(consignes.join('\n')).not.toContain('✅ Fait')
  })

  it('un tour qui lit et ne dit RIEN est toujours relancé', async () => {
    const { consignes, fil } = await jouer(voie, [
      ...puisRepondre(voie, LECTURES, ''),
      { gestes: [REPONSE] }
    ])
    expect(consignes.at(-1)).toContain('tu as agi mais tu n’as rien dit')
    expect(consignes.at(-1)).not.toContain('✅ Fait')
    expect(fil).toContain(REPONSE)
  })

  it('un tour qui écrit et ne dit RIEN reçoit les deux demandes en une fois', async () => {
    const { appels, consignes } = await jouer(voie, [
      ...puisRepondre(voie, [{ outil: 'task_create' }], ''),
      { gestes: ['Tâche créée.'] }
    ])
    expect(consignes.at(-1)).toContain('tu as agi mais tu n’as rien dit')
    expect(consignes.at(-1)).toContain('✅ Fait')
    expect(appels).toBe(appelsSansRelance(voie) + 1)
  })

  it('format strict demandé : aucune cérémonie ajoutée, même après une écriture', async () => {
    const { appels, fil } = await jouer(
      voie,
      puisRepondre(voie, [{ outil: 'task_create' }], '{"ok":true,"fichier":"src/a.ts"}'),
      { demande: 'Crée la tâche et réponds uniquement en JSON.' }
    )
    expect(appels).toBe(appelsSansRelance(voie))
    expect(fil).toContain('{"ok":true,"fichier":"src/a.ts"}')
  })
})

describe('écritures des outils propres au modèle', () => {
  it('un fichier modifié par Edit demande toujours le bloc de fin', async () => {
    const { appels, consignes } = await jouer('native', [
      { gestes: [...LECTURES, { statut: 'Edit · src/a.md' }, 'Le fichier est corrigé.'] },
      { gestes: [`Le fichier est corrigé.${CLOTURE}`] }
    ])
    expect(appels).toBe(2)
    expect(consignes[1]).toContain('ta réponse ne CONCLUT pas')
  })

  it('une page posée par composer_reponse qui porte la clôture vaut clôture', async () => {
    const { appels } = await jouer(
      'native',
      [{ gestes: [{ outil: 'task_create' }, { outil: 'composer_reponse' }, 'Voilà.'] }],
      {
        exec: (nom) =>
          nom === 'composer_reponse'
            ? {
                ok: true,
                data: {},
                blocs: [
                  '```page-react\nfunction Section1() {\n  return <autowin.Modele bloc={{"modele":"cloture","fait":["Tâche créée"],"maintenant":"Active","reste":"Rien","recommande":"Aucune suite"}} />\n}\n```'
                ]
              }
            : OK
      }
    )
    expect(appels).toBe(1)
  })
})

describe('défauts de forme corrigés sur place, sans rappeler le modèle', () => {
  const dansLeDossier = (): string => {
    const dossier = join(racine, 'projet')
    mkdirSync(join(dossier, 'src', 'main'), { recursive: true })
    writeFileSync(join(dossier, 'src', 'main', 'a.ts'), 'x')
    return dossier
  }
  it('un chemin relatif qui existe devient complet ; le récit d’avant le geste ne bouge pas', async () => {
    const dossier = dansLeDossier()
    const { appels, fil, fin } = await jouer(
      'native',
      [{ gestes: ['Je lis la note.\n\n', LECTURES[0], 'Tout est dans `src/main/a.ts:3`.'] }],
      { dossier }
    )
    expect(appels).toBe(1)
    const complet = `\`${join(dossier, 'src', 'main', 'a.ts')}:3\``
    expect(fil).toContain(complet)
    expect(fil).not.toContain('`src/main/a.ts')
    expect(fil.split('Je lis la note.')).toHaveLength(2)
    expect(fin).toContain(complet)
  })

  it('plusieurs messages diffusés, seul le dernier rendu (Codex) : rien n’est perdu ni doublé', async () => {
    const dossier = dansLeDossier()
    const { appels, fil } = await jouer(
      'native',
      [
        {
          gestes: ['Je cherche la cause.\n\n', 'Elle est dans `src/main/a.ts`.'],
          texteFinal: 'Elle est dans `src/main/a.ts`.'
        }
      ],
      { dossier }
    )
    expect(appels).toBe(1)
    // Les sauts de ligne posés devant un nouveau flux ne se voient pas à l'écran.
    expect(fil.trim()).toBe(
      `Je cherche la cause.\n\nElle est dans \`${join(dossier, 'src', 'main', 'a.ts')}\`.`
    )
  })

  it('un chemin introuvable n’est pas inventé : le modèle est interrogé, sur celui-là seul', async () => {
    const { appels, consignes } = await jouer(
      'native',
      [
        { gestes: ['Voir `src/main/a.ts` et `film/sortie/demo.mp4`.'] },
        { gestes: ['Voir `D:\\film\\sortie\\demo.mp4`.'] }
      ],
      { dossier: dansLeDossier() }
    )
    expect(appels).toBe(2)
    expect(consignes[1]).toContain('chemins incomplets : `film/sortie/demo.mp4`.')
  })

  it('une page html-render laissée ouverte est refermée', async () => {
    const { appels, fil } = await jouer('native', [
      { gestes: ['Le bilan :\n\n```html-render\n<p>Résumé</p>\n</html-render>\n\nFin.'] }
    ])
    expect(appels).toBe(1)
    expect(fil).toContain('```html-render\n<p>Résumé</p>\n```\n\nFin.')
  })
})

describe('une seule passe pour la forme', () => {
  it('bloc de fin absent ET chemin introuvable : les deux demandés ensemble', async () => {
    const { appels, consignes } = await jouer('native', [
      { gestes: [{ outil: 'task_create' }, 'Tâche créée, voir `film/demo.mp4`.'] },
      { gestes: ['Tâche créée, voir `film/demo.mp4`.'] }
    ])
    expect(appels).toBe(2)
    expect(consignes[1]).toContain('ta réponse ne CONCLUT pas')
    expect(consignes[1]).toContain('`film/demo.mp4`')
  })

  it('un chiffre non vérifié passe avant la forme, qui voyage avec lui', async () => {
    const { appels, consignes } = await jouer(
      'native',
      [
        { gestes: [{ outil: 'task_create' }, 'Tâche créée pour les 12 fichiers.'] },
        { gestes: [{ statut: 'Glob · src/**' }, 'Tâche créée pour les 14 fichiers.'] }
      ],
      { demande: 'combien de fichiers dans src ? crée la tâche' }
    )
    expect(appels).toBe(2)
    expect(consignes[1]).toContain('réclame un compte')
    expect(consignes[1]).toContain('✅ Fait')
  })
})
