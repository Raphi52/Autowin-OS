import '../fichiers/disque-en-memoire.test-helpers'
import { mkdtempSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { lireLigneDAttente } from '../../shared/attente-du-tour'
import {
  enregistrerLesAttentes,
  noterObservation,
  oublierLesAttentes,
  relireLesAttentes,
  type Observation
} from './memoire-des-attentes'
import type { couperCommande } from './couper-commande'
import { reglerAgir } from './interrupteur-attentes'
import { suivreLAppelRepris } from './reprise-des-attentes'
import { signesDeLaLigne } from './signes-du-flux'
import type { Sonde } from './sonde-processus'
import { suivreLesAttentes, type OptionsDuSuivi } from './suivi-des-attentes'
import type { MesureReussie } from './verdict-attente'

const T0 = 1_800_000_000_000
const S = 1_000
const MIN = 60 * S

let dossier: string
beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ['Date', 'setInterval', 'clearInterval'] })
  dossier = mkdtempSync(join(tmpdir(), 'attentes-'))
})
afterEach(async () => {
  vi.useRealTimers()
  // Passe derrière les écritures en attente : effacer le dossier avant elles les ferait échouer.
  await oublierLesAttentes(dossier, 'aucune')
  await rm(dossier, { recursive: true, force: true, maxRetries: 5 })
})

/** Un arbre d'un programme, dont le processeur suit `processeur(maintenant)`. */
function fausseSonde(processeur: (a: number) => number, pid: number | null = 42): Sonde {
  return {
    localiser: async () => pid,
    sonderSiMuette: async (_attente, horloge = Date.now): Promise<MesureReussie> => ({
      a: horloge(),
      processus: [
        {
          pid: 42,
          creeA: T0,
          nom: 'node.exe',
          processeurMs: processeur(horloge()),
          octetsLus: 0,
          octetsEcrits: 0
        }
      ],
      connexions: 0,
      reconnue: null
    })
  }
}
const travaille = fausseSonde((a) => a - T0)
const dort = fausseSonde(() => 0)

function suivre(provider: string, sonde: Sonde, suite: Partial<OptionsDuSuivi> = {}) {
  const lignes: string[] = []
  const suivi = suivreLesAttentes({
    provider,
    cle: 'appel-1',
    pidCli: 1,
    emettre: (ligne) => lignes.push(ligne),
    sonde,
    dossier,
    // Chaque dossier neuf est « allumé » : jamais de vrai arrêt depuis ces tests.
    couper: async () => ({ faite: false, refus: 'essai' }),
    ...suite
  })
  return { suivi, lignes, derniere: () => lireLigneDAttente(lignes.at(-1) ?? '') }
}
const attendre = async (ms: number): Promise<void> => {
  for (let ecoule = 0; ecoule < ms; ecoule += 5 * S) await vi.advanceTimersByTimeAsync(5 * S)
}
const journal = async (): Promise<Observation[]> => {
  let brut = ''
  await attendreQue(async () => {
    brut = await readFile(join(dossier, 'observations.jsonl'), 'utf8').catch(() => '')
    return brut
  })
  return brut
    .trim()
    .split('\n')
    .map((ligne) => JSON.parse(ligne) as Observation)
}

const outilClaude = (id: string, name: string, input: object, parent: string | null = null) => ({
  type: 'assistant',
  parent_tool_use_id: parent,
  message: { content: [{ type: 'tool_use', id, name, input }] }
})
const TESTS = 'npx vitest run src/a.test.ts'
/** La même commande, telle que chaque CLI l'annonce puis la rend. */
const FLUX: Record<string, { ouvre: object; ferme: object; muet: string }> = {
  claude: {
    ouvre: outilClaude('t1', 'Bash', { command: TESTS }),
    ferme: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1' }] } },
    muet: 'Claude'
  },
  codex: {
    ouvre: { type: 'item.started', item: { id: 'i1', type: 'command_execution', command: TESTS } },
    ferme: { type: 'item.completed', item: { id: 'i1', type: 'command_execution', exit_code: 0 } },
    muet: 'Codex'
  },
  agy: {
    ouvre: {
      event: 'step_update',
      step_update: {
        step_index: 3,
        state: 'ACTIVE',
        step_type: 'tool',
        tool_name: 'run_command',
        tool_info: { name: 'run_command', parameters: { CommandLine: TESTS } }
      }
    },
    ferme: {
      event: 'step_update',
      step_update: { step_index: 3, state: 'DONE', step_type: 'tool', tool_name: 'run_command' }
    },
    muet: 'Antigravity'
  },
  grok: {
    ouvre: {
      type: 'tool_call',
      toolCallId: 'c1',
      toolName: 'run_terminal_cmd',
      status: 'in_progress',
      rawInput: { command: TESTS }
    },
    ferme: { type: 'tool_call_update', toolCallId: 'c1', status: 'completed' },
    muet: 'Grok'
  }
}

describe.each(Object.entries(FLUX))('%s', (provider, { ouvre, ferme, muet }) => {
  it('dit qui on attend, depuis quand et le dernier signe', async () => {
    const { suivi, lignes, derniere } = suivre(provider, travaille)
    suivi.lire(`${JSON.stringify(ouvre)}\n`)
    await attendre(20 * S)
    expect(lignes).toEqual([])
    await attendre(6 * MIN)
    expect(derniere()).toEqual({
      etat: 'avance',
      phrase: "Attend les tests depuis 6 min, ils travaillent, dernier signe il y a moins d'1 min"
    })
    suivi.lire(`${JSON.stringify(ferme)}\n`)
    await attendre(5 * S)
    expect(derniere()?.etat).toBe('finie')
    suivi.arreter()
  })

  it('note une commande sans activité, une seule fois', async () => {
    const tuer = vi.spyOn(process, 'kill')
    const { suivi, derniere } = suivre(provider, dort)
    suivi.lireLigne(JSON.stringify(ouvre))
    await attendre(4 * MIN)
    expect(derniere()?.etat).toBe('fige')
    expect(derniere()?.phrase).toMatch(
      /^Tests sans aucune activité depuis \d min, attendus depuis/u
    )
    const notes = await journal()
    expect(notes.at(-1)).toMatchObject({
      provider,
      pidCli: 1,
      qui: 'commande',
      nom: TESTS,
      etat: 'fige',
      auraitCoupe: 'la commande et ses programmes',
      signaux: { pid: 42, processus: ['node.exe'], connexions: 0 }
    })
    // Un même silence ne remplit pas le journal, même s'il dure.
    await attendre(5 * MIN)
    expect((await journal()).filter((n) => n.etat === 'fige' && !n.coupure)).toHaveLength(1)
    expect(tuer).not.toHaveBeenCalled()
    suivi.arreter()
    tuer.mockRestore()
  })

  it('dit le modèle muet', async () => {
    const { suivi, derniere } = suivre(provider, travaille)
    await attendre(5 * MIN)
    expect(derniere()).toEqual({
      etat: 'fige',
      phrase: `${muet} ne donne plus signe depuis 5 min`
    })
    expect((await journal()).at(-1)).toMatchObject({ qui: 'modele', etat: 'fige' })
    suivi.arreter()
  })
})

describe('ce qui ne prouve pas un avancement, et ce qui n’est pas un blocage', () => {
  const battement = JSON.stringify({ type: 'tool_progress', tool_name: 'Bash' })

  it('« Bash en cours - N min » ne rajeunit pas l’attente, qui reprend sa place dessus', async () => {
    const { suivi, lignes, derniere } = suivre('claude', dort)
    suivi.lireLigne(JSON.stringify(FLUX.claude!.ouvre))
    for (let i = 0; i < 8; i += 1) {
      await attendre(30 * S)
      const avant = lignes.length
      suivi.lireLigne(battement)
      expect(lignes).toHaveLength(avant + 1)
    }
    expect(derniere()?.etat).toBe('fige')
    suivi.arreter()
  })

  it('un shell introuvable laisse l’état inconnu, et l’app n’aurait rien coupé', async () => {
    const { suivi, derniere } = suivre(
      'claude',
      fausseSonde(() => 0, null)
    )
    suivi.lireLigne(JSON.stringify(FLUX.claude!.ouvre))
    await attendre(5 * MIN)
    expect(derniere()?.phrase).toContain('activité impossible à vérifier')
    expect((await journal()).map((n) => [n.etat, n.auraitCoupe])).toEqual([['inconnu', 'rien']])
    suivi.arreter()
  })

  it.each([
    ['une question', outilClaude('q', 'AskUserQuestion', {}), 'Attend ta réponse depuis 9 min'],
    [
      'un fichier réservé',
      outilClaude('f', 'Bash', {
        command: 'node "D:/x/reservations-fichiers.json.attendre.mjs" conv-1 "a.ts"'
      }),
      'Attend un fichier réservé par un autre fil depuis 9 min'
    ]
  ])('%s peut durer', async (_nom, ligne, phrase) => {
    const { suivi, derniere } = suivre('claude', dort)
    suivi.lireLigne(JSON.stringify(ligne))
    await attendre(9 * MIN)
    expect(derniere()).toEqual({ etat: 'attente-legitime', phrase })
    suivi.arreter()
  })

  it('le tour rendu mais une tâche de fond ouverte : c’est elle qu’on attend', async () => {
    const { suivi, derniere } = suivre('claude', dort)
    suivi.lireLigne(
      JSON.stringify({
        type: 'system',
        subtype: 'task_started',
        task_id: 'b1',
        is_backgrounded: true,
        description: 'serveur de dev'
      })
    )
    suivi.lireLigne(JSON.stringify({ type: 'result' }))
    await attendre(10 * MIN)
    expect(derniere()?.etat).toBe('fond')
    expect(derniere()?.phrase).toContain('une tâche de fond depuis 10 min')
    suivi.arreter()
  })

  it('la réponse écrite sans clôture se voit, et une parole ensuite repart de zéro', async () => {
    const { suivi, derniere } = suivre('claude', dort)
    suivi.lireLigne(JSON.stringify({ type: 'result' }))
    await attendre(2 * MIN)
    expect(derniere()).toEqual({
      etat: 'mort',
      phrase: 'Claude a fini depuis 2 min, la clôture du tour tarde'
    })
    suivi.lireLigne(JSON.stringify({ type: 'system', subtype: 'init' }))
    await attendre(5 * S)
    expect(derniere()?.etat).toBe('finie')
    suivi.arreter()
  })

  it('un sous-agent : on attend sa commande, pas l’appel qui l’a lancé', async () => {
    const { suivi, derniere } = suivre('claude', travaille)
    suivi.lireLigne(JSON.stringify(outilClaude('a', 'Task', {})))
    suivi.lireLigne(JSON.stringify(outilClaude('b', 'Bash', { command: 'npm run build' }, 'a')))
    await attendre(3 * MIN)
    expect(derniere()?.phrase).toMatch(/^Attend une commande depuis 3 min, .*\(npm run build\)$/u)
    suivi.arreter()
  })

  it('une clé tapée dans la commande n’atteint ni le fil ni le disque', async () => {
    const cle = `sk-ant-api03-${'a1B2'.repeat(12)}`
    const { suivi, lignes } = suivre('claude', dort)
    suivi.lireLigne(JSON.stringify(outilClaude('k', 'Bash', { command: `curl -H ${cle} x` })))
    await attendre(4 * MIN)
    expect(JSON.stringify([lignes, await journal()])).not.toContain(cle)
    suivi.arreter()
  })

  it('une ligne illisible ou étrangère ne donne aucun signe', () => {
    for (const ligne of ['', '{"type":', 'bonjour', '[]', '{"type":"inconnu"}'])
      for (const provider of ['claude', 'codex', 'agy', 'grok', 'autre'])
        expect(signesDeLaLigne(provider, ligne)).toEqual([])
  })
})

describe('ce que Claude fait quand rien de visible n’arrive', () => {
  const morceau = (event: object): string =>
    JSON.stringify({ type: 'stream_event', event, session_id: 's', parent_tool_use_id: null })
  const delta = (d: object): string => morceau({ type: 'content_block_delta', index: 2, delta: d })
  const debutDOutil = (name: string): string =>
    morceau({ type: 'content_block_start', index: 2, content_block: { type: 'tool_use', name } })
  const ecrire = (caracteres: number): string =>
    delta({ type: 'input_json_delta', partial_json: 'x'.repeat(caracteres) })

  // conv-529, 28/12/2026 : 64 s de bloc vide pendant l'écriture d'une commande de 16 861 caractères.
  it('dit la commande qu’il écrit, et sa taille qui monte', async () => {
    const { suivi, derniere } = suivre('claude', travaille)
    suivi.lireLigne(delta({ type: 'text_delta', text: 'J’écris 100 idées.' }))
    suivi.lireLigne(debutDOutil('Bash'))
    const lues: Array<string | undefined> = []
    for (let i = 0; i < 12; i += 1) {
      suivi.lireLigne(ecrire(1_400))
      await attendre(5 * S)
      lues.push(derniere()?.phrase)
    }
    expect(lues[1]).toBe('Claude écrit sa prochaine action (Bash), 2 800 caractères')
    expect(lues[11]).toBe('Claude écrit sa prochaine action (Bash), 16 800 caractères')
    expect(derniere()?.etat).toBe('avance')

    suivi.lireLigne(JSON.stringify(outilClaude('t', 'Bash', { command: 'node cent.mjs' })))
    await attendre(5 * S)
    expect(derniere()?.etat).toBe('finie')
    suivi.arreter()
  })

  it('dit qu’il réfléchit quand sa pensée arrive vide', async () => {
    const { suivi, derniere } = suivre('claude', travaille)
    for (let i = 0; i < 3; i += 1) {
      suivi.lireLigne(delta({ type: 'thinking_delta', thinking: '', estimated_tokens: 50 }))
      await attendre(5 * S)
    }
    expect(derniere()).toEqual({ etat: 'avance', phrase: 'Claude réfléchit' })
    suivi.arreter()
  })

  it('dit qu’on attend sa réponse avant le premier signe', async () => {
    const { suivi, derniere } = suivre('claude', travaille)
    await attendre(10 * S)
    expect(derniere()).toEqual({ etat: 'avance', phrase: 'Claude prépare sa réponse' })
    suivi.arreter()
  })

  it('laisse parler la ligne d’une nouvelle tentative annoncée', async () => {
    const { suivi, lignes } = suivre('claude', travaille)
    const reessaie = { type: 'system', subtype: 'api_retry', retry_delay_ms: 20 * S }
    suivi.lireLigne(JSON.stringify(reessaie))
    await attendre(20 * S)
    expect(lignes).toEqual([])
    suivi.arreter()
  })

  it('se tait tant que du texte ou une pensée lisible s’affiche', async () => {
    const { suivi, lignes } = suivre('claude', travaille)
    for (let i = 0; i < 10; i += 1) {
      suivi.lireLigne(
        delta(
          i % 2
            ? { type: 'text_delta', text: 'mot ' }
            : { type: 'thinking_delta', thinking: 'je compare' }
        )
      )
      await attendre(5 * S)
    }
    expect(lignes).toEqual([])
    suivi.arreter()
  })
})

describe('le filet sait si le suivi le couvre', () => {
  const agir = vi.fn()
  const EN_FOND = {
    type: 'system',
    subtype: 'task_started',
    task_id: 'f',
    is_backgrounded: true,
    description: 'npm run dev'
  }

  it('une commande qui calcule sans rien écrire reste couverte une heure', async () => {
    const { suivi } = suivre('codex', travaille, { agir })
    suivi.lireLigne(JSON.stringify(FLUX.codex!.ouvre))
    for (let i = 0; i < 12; i += 1) {
      await attendre(5 * MIN)
      expect(suivi.couvre()).toBe(true)
    }
    suivi.arreter()
    expect(suivi.couvre()).toBe(false)
  })

  it('surveillant en panne : chaque regard échoue, il ne couvre plus', async () => {
    const plainte = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    let enPanne = false
    const { suivi } = suivre('codex', travaille, {
      agir,
      horloge: () => {
        if (enPanne) throw new Error('panne')
        return Date.now()
      }
    })
    suivi.lireLigne(JSON.stringify(FLUX.codex!.ouvre))
    await attendre(5 * MIN)
    expect(suivi.couvre()).toBe(true)
    enPanne = true
    await attendre(5 * MIN)
    expect(suivi.couvre()).toBe(false)
    expect(plainte).toHaveBeenCalled()
    suivi.arreter()
    plainte.mockRestore()
  })

  it('éteint dans les réglages : l’ancien détecteur garde la main', async () => {
    await reglerAgir(false, dossier)
    const { suivi } = suivre('claude', dort, { agir })
    await attendre(5 * MIN)
    expect(suivi.couvre()).toBe(false)
    expect(agir).not.toHaveBeenCalled()
    suivi.arreter()
  })

  it('modèle muet derrière un serveur de fond, ou commande que rien n’arrête : pas couvert', async () => {
    const modele = suivre('claude', dort, { agir })
    modele.suivi.lireLigne(JSON.stringify(EN_FOND))
    await attendre(5 * MIN)
    expect(modele.suivi.couvre()).toBe(false)
    modele.suivi.arreter()
    // `couper` refuse trois fois : la commande reste figée.
    const commande = suivre('codex', dort, { agir })
    commande.suivi.lireLigne(JSON.stringify(FLUX.codex!.ouvre))
    await attendre(5 * MIN)
    expect(commande.suivi.couvre()).toBe(false)
    commande.suivi.arreter()
  })
})

describe('rendre la main à l’agent', () => {
  const coupe = (faite = true) =>
    vi.fn<typeof couperCommande>(async () =>
      faite
        ? { faite: true, raison: 'r', arretes: 2, prevenu: 'sortie' }
        : { faite: false, refus: 'mesure impossible' }
    )
  const lancer = async (
    provider: string,
    couper: typeof couperCommande,
    sonde = dort,
    ouvre: object = FLUX[provider]!.ouvre
  ) => {
    const suite = suivre(provider, sonde, { couper, fil: 'conv-x' })
    suite.suivi.lireLigne(JSON.stringify(ouvre))
    await attendre(150 * S)
    return suite
  }

  it.each(['claude', 'codex'])('%s : coupée une fois en 2 min 30, et dit', async (provider) => {
    const couper = coupe()
    const { suivi, lignes } = await lancer(provider, couper)
    expect(couper).toHaveBeenCalledTimes(1)
    expect(couper.mock.calls[0]![0]).toMatchObject({ pidCli: 1, fil: 'conv-x' })
    expect(lignes.join()).toContain('Commande figée arrêtée')
    await attendreQue(async () =>
      (await journal()).at(-1)?.coupure?.includes('2 processus arrêtés')
    )
    await attendre(5 * MIN)
    expect(couper).toHaveBeenCalledTimes(1)
    suivi.arreter()
  })

  it('de deux commandes ouvertes, le shell occupé est celui de la première', async () => {
    const localiser = vi.fn(async (..._recu: Parameters<Sonde['localiser']>) => null)
    const { suivi } = suivre('claude', { ...dort, localiser })
    suivi.lireLigne(JSON.stringify(outilClaude('a', 'Bash', { command: 'un' })))
    suivi.lireLigne(JSON.stringify(outilClaude('b', 'Bash', { command: 'deux' })))
    await attendre(70 * S)
    const recu = localiser.mock.calls.map(([, { commande, seule }]) => `${commande} ${seule}`)
    expect([...new Set(recu)]).toEqual(['un true', 'deux false'])
    suivi.arreter()
  })

  it('une commande bloquée se repère et se coupe même si une tâche de fond, plus ancienne, tourne', async () => {
    const couper = coupe()
    const localiser = vi.fn(async (...[, { seule }]: Parameters<Sonde['localiser']>) =>
      seule ? 42 : null
    )
    const { suivi } = suivre('claude', { ...dort, localiser }, { couper })
    suivi.lireLigne(
      JSON.stringify({
        type: 'system',
        subtype: 'task_started',
        task_id: 'f',
        is_backgrounded: true,
        description: 'recherche'
      })
    )
    await attendre(10 * S)
    suivi.lireLigne(JSON.stringify(outilClaude('b', 'Bash', { command: 'bloquee' })))
    await attendre(130 * S)
    expect(localiser.mock.calls[0]![1]).toEqual({
      commande: 'bloquee',
      depuis: T0 + 10 * S,
      seule: true,
      fonds: 1
    })
    expect(couper).toHaveBeenCalledTimes(1)
    expect(couper.mock.calls[0]![0].attente.nom).toBe('bloquee')
    suivi.arreter()
  })

  it('une commande en file : le silence part de son vrai départ, pas de la demande', async () => {
    const couper = coupe()
    const vraiDepart = T0 + 130 * S
    const sonde: Sonde = {
      localiser: async (_cli, { commande, seule }) => (commande === 'deux' && seule ? 42 : null),
      sonderSiMuette: async (...recu) => {
        const mesure = (await dort.sonderSiMuette(...recu)) as MesureReussie
        return { ...mesure, processus: [{ ...mesure.processus[0]!, creeA: vraiDepart }] }
      }
    }
    const { suivi, derniere } = suivre('claude', sonde, { couper })
    for (const nom of ['un', 'deux'])
      suivi.lireLigne(JSON.stringify(outilClaude(nom, 'Bash', { command: nom })))
    await attendre(130 * S)
    // C'est la première qu'on attend, pas celle qui fait la queue.
    expect(derniere()?.phrase).toContain('(un)')
    const resultat = { content: [{ type: 'tool_result', tool_use_id: 'un' }] }
    suivi.lireLigne(JSON.stringify({ type: 'user', message: resultat }))
    await attendre(100 * S)
    expect(couper).not.toHaveBeenCalled()
    expect(derniere()?.phrase).toContain('(deux)')
    // Son jumeau : le même silence, passé le délai, est bien rendu à l'agent.
    await attendre(15 * S)
    expect(couper).toHaveBeenCalledTimes(1)
    expect(couper.mock.calls[0]![0].attente.dernierAvancement.a).toBe(vraiDepart)
    suivi.arreter()
  })

  it('un refus se retente, trois fois au plus pour le même silence', async () => {
    const couper = coupe(false)
    const { suivi } = await lancer('claude', couper)
    await attendre(5 * MIN)
    expect(couper).toHaveBeenCalledTimes(3)
    suivi.arreter()
  })

  it('éteint dans les réglages : observe et note, sans rien arrêter', async () => {
    await reglerAgir(false, dossier)
    const couper = coupe()
    const { suivi } = await lancer('claude', couper)
    expect(couper).not.toHaveBeenCalled()
    expect((await journal()).at(-1)).toMatchObject({ etat: 'fige' })
    suivi.arreter()
  })

  it.each(['agy', 'grok'])('%s, jamais essayé en vrai : observé seulement', async (provider) => {
    const couper = coupe()
    const { suivi } = await lancer(provider, couper)
    expect(couper).not.toHaveBeenCalled()
    suivi.arreter()
  })

  it('une commande qui calcule, ou lancée en tâche de fond, va au bout', async () => {
    const couper = coupe()
    const calcul = await lancer('claude', couper, travaille)
    calcul.suivi.arreter()
    const fond = {
      type: 'system',
      subtype: 'task_started',
      task_id: 'f',
      is_backgrounded: true,
      description: 'npm run dev'
    }
    const serveur = await lancer('claude', couper, dort, fond)
    serveur.suivi.arreter()
    expect(couper).not.toHaveBeenCalled()
  })

  it('Codex reparle pendant qu’elle tourne : il ne l’attend plus, elle est laissée', async () => {
    const couper = coupe()
    const { suivi } = suivre('codex', dort, { couper })
    suivi.lireLigne(JSON.stringify(FLUX.codex!.ouvre))
    await attendre(15 * S)
    const parole = { type: 'item.completed', item: { id: 'm', type: 'agent_message', text: 'ok' } }
    suivi.lireLigne(JSON.stringify(parole))
    await attendre(5 * MIN)
    expect(couper).not.toHaveBeenCalled()
    suivi.arreter()
  })

  it('le Stop de l’utilisateur annule une coupure déjà partie', async () => {
    const couper = coupe()
    const { suivi } = await lancer('claude', couper)
    const { annulee } = couper.mock.calls[0]![0]
    expect(annulee()).toBe(false)
    suivi.arreter()
    expect(annulee()).toBe(true)
  })
})

it('Codex annonce sa commande dans un shell : seul ce qu’il a demandé se retrouve', () => {
  const command = '"C:\\\\W\\\\powershell.exe" -Command \'npm run build\''
  const item = { id: 'i', type: 'command_execution', command }
  expect(signesDeLaLigne('codex', JSON.stringify({ type: 'item.started', item }))).toEqual([
    expect.objectContaining({ type: 'ouvre', nom: 'npm run build' })
  ])
})

describe('la mémoire', () => {
  it('garde « depuis quand » après un redémarrage, et ferme ce qui a fini entre-temps', async () => {
    const premier = suivre('claude', travaille)
    premier.suivi.lireLigne(JSON.stringify(outilClaude('vieux', 'Bash', { command: 'long' })))
    premier.suivi.lireLigne(JSON.stringify(FLUX.claude!.ouvre))
    await attendre(5 * MIN)
    let lues: Awaited<ReturnType<typeof relireLesAttentes>>
    await attendreQue(async () => {
      lues = await relireLesAttentes(dossier, 'appel-1')
      return lues?.attentes.length === 2
    })
    // L'app meurt sans clore l'appel : on remet la fiche telle qu'elle était.
    premier.suivi.arreter()
    await enregistrerLesAttentes(dossier, 'appel-1', lues!)

    const journalPath = join(dossier, 'appel-1.stdout.jsonl')
    const fin = {
      type: 'user',
      message: { content: [{ type: 'tool_result', tool_use_id: 'vieux' }] }
    }
    await writeFile(journalPath, `${JSON.stringify(FLUX.claude!.ouvre)}\n${JSON.stringify(fin)}\n`)
    vi.setSystemTime(T0 + 8 * MIN)
    const lignes: string[] = []
    const repris = suivreLAppelRepris({
      provider: 'claude',
      journalPath,
      emettre: (ligne) => lignes.push(ligne),
      sonde: travaille,
      dossier,
      pollMs: 20
    })
    await attendreQue(async () => {
      await vi.advanceTimersByTimeAsync(5 * S)
      return /^Attend les tests depuis \d+ min, suivi repris/u.test(
        lireLigneDAttente(lignes.at(-1) ?? '')?.phrase ?? ''
      )
    })
    const minutes = Number(/depuis (\d+) min/u.exec(lignes.at(-1)!)![1])
    expect(minutes).toBeGreaterThanOrEqual(8)
    repris.arreter()
    await attendreQue(async () => (await relireLesAttentes(dossier, 'appel-1')) === undefined)
  })

  it('borne le journal en gardant le plus récent', async () => {
    const note = (a: number): Observation => ({
      a,
      appel: 'x',
      provider: 'claude',
      qui: 'modele',
      nom: 'Claude',
      depuis: 0,
      dernierAvancement: { a: 0, nature: 'debut' },
      etat: 'fige',
      motif: 'modèle muet',
      auraitCoupe: "l'appel",
      signaux: { silenceMs: 1 }
    })
    for (let i = 0; i < 40; i += 1) await noterObservation(dossier, note(i), 2_000)
    const notes = await journal()
    expect(notes.length).toBeLessThan(12)
    expect(notes.at(-1)?.a).toBe(39)
  })
})
