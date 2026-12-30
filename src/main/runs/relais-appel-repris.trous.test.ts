import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  LignesDuFluxClaude,
  relayerAppelChatRepris,
  relayerAppelRepris,
  type LigneDAction,
  type StatutRelaye
} from './relais-appel-repris'
import { ligneDEtape } from '../../shared/etapes-du-tour'
import { appendTurnEvent } from './turn-journal'

/** Le CLI n'écrit pas toujours la description ni le résumé d'une tâche de fond. */
describe('LignesDuFluxClaude — tâche de fond sans tous ses champs', () => {
  const lire = (evenement: object): string[] => {
    const lecteur = new LignesDuFluxClaude(
      () => [],
      () => 1_000
    )
    const ligne = JSON.stringify({ type: 'system', task_id: 'b1', ...evenement })
    return lecteur.recevoir(ligne, true).map(({ text }) => text)
  }

  it.each([
    [{ subtype: 'task_started' }, 'tache de fond en cours'],
    [{ subtype: 'task_started', description: 'Capture' }, 'tache de fond en cours - Capture'],
    [{ subtype: 'task_notification', status: 'completed' }, 'tache de fond terminee'],
    [{ subtype: 'task_notification' }, 'tache de fond terminee'],
    [
      { subtype: 'task_notification', status: 'failed', summary: 'Capture' },
      'tache de fond en echec - Capture'
    ]
  ])('%j → « %s »', (evenement, attendu) => {
    expect(lire(evenement)).toEqual([attendu])
  })

  it('un gros chantier ne laisse aucune ligne, ni au départ ni à la fin', () => {
    const lecteur = new LignesDuFluxClaude(
      () => [],
      () => 1_000
    )
    const recevoir = (evenement: object): unknown[] =>
      lecteur.recevoir(JSON.stringify({ type: 'system', task_id: 'c1', ...evenement }), true)
    expect(recevoir({ subtype: 'task_started', task_type: 'local_workflow' })).toEqual([])
    expect(recevoir({ subtype: 'task_notification', status: 'completed' })).toEqual([])
  })
})

const outil = (id: string, name: string, input?: object): string =>
  JSON.stringify({
    type: 'assistant',
    message: { content: [{ type: 'tool_use', id, name, input }] }
  })
const resultat = (id: string, plus: object = {}): string =>
  JSON.stringify({
    type: 'user',
    message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'ok', ...plus }] }
  })
const tourne = (secondes: number, plus: object = {}): string =>
  JSON.stringify({ type: 'tool_progress', elapsed_time_seconds: secondes, ...plus })

describe('LignesDuFluxClaude — actions et battements', () => {
  const lecteur = (): ((ligne: string, enDirect?: boolean) => LigneDAction[]) => {
    let t = 0
    const flux = new LignesDuFluxClaude(
      () => [],
      () => (t += 5_000)
    )
    return (ligne, enDirect = true) => flux.recevoir(ligne, enDirect)
  }

  it('un battement sans durée, ou relu après coup, ne dit rien ; sans commande, il dit l’outil', () => {
    const lire = lecteur()
    expect(lire(tourne(0))).toEqual([])
    expect(lire(tourne(9), false)).toEqual([])
    expect(lire(tourne(9))).toEqual([{ text: 'outil en cours - 9 s' }])
    expect(lire(tourne(9, { tool_name: 'Read', tool_use_id: 'inconnu' }))).toEqual([
      { text: 'Read en cours - 9 s' }
    ])
    lire(outil('b1', 'Bash', { command: 'npm test' }))
    const attendu = [{ text: 'Bash en cours - 9 s - npm test', target: 'npm test' }]
    expect(lire(tourne(9, { tool_name: 'Bash', tool_use_id: 'b1' }))).toEqual(attendu)
    // Le CLI n'écrit pas toujours de quel appel il parle : la commande du même outil sert.
    expect(lire(tourne(9, { tool_name: 'Bash' }))).toEqual(attendu)
  })

  it('une cible de 120 caractères tient entière ; plus longue, elle se rogne et reste à côté', () => {
    const [juste, longue] = ['a'.repeat(120), 'a'.repeat(121)]
    expect(lecteur()(outil('b', 'Read', { file_path: juste }))).toEqual([
      { text: `Read · ${juste}` }
    ])
    expect(lecteur()(outil('b', 'Read', { file_path: longue }))).toEqual([
      { text: `Read · ${juste}`, target: longue }
    ])
  })

  it('un outil sans cible ne montre que son nom ; un arrêt montre la tâche visée', () => {
    expect(lecteur()(outil('b', 'Read'))).toEqual([{ text: 'Read' }])
    expect(lecteur()(outil('b', 'TaskStop'))).toEqual([{ text: 'TaskStop' }])
    expect(lecteur()(outil('b', 'TaskStop', { shell_id: 's1' }))).toEqual([
      { text: 'TaskStop · s1' }
    ])
    expect(lecteur()(outil('b', 'TaskStop', { task_id: 't1', shell_id: 's1' }))).toEqual([
      { text: 'TaskStop · t1' }
    ])
  })

  it('une tâche arrêtée exprès est « terminée » ; si l’arrêt a échoué, elle garde son issue', () => {
    const fin = JSON.stringify({
      type: 'system',
      subtype: 'task_notification',
      task_id: 't1',
      status: 'stopped'
    })
    const lire = lecteur()
    expect(lire(fin)).toEqual([{ text: 'tache de fond stopped' }])
    lire(outil('b', 'TaskStop', { task_id: 't1' }))
    expect(lire(fin)).toEqual([{ text: 'tache de fond terminee' }])
    lire(resultat('b', { is_error: true }))
    expect(lire(fin)).toEqual([{ text: 'tache de fond stopped' }])
  })

  it('la durée d’un outil ne se dit que si son départ a été vu en direct', () => {
    const lire = lecteur()
    lire(outil('b1', 'Bash', { command: 'x' }))
    expect(lire(resultat('b1'))).toEqual([{ text: 'Bash terminé - 5 s' }])
    expect(lire(resultat('b1'))).toEqual([])
    lire(outil('b2', 'Bash', { command: 'x' }), false)
    expect(lire(resultat('b2'))).toEqual([{ text: 'Bash terminé' }])
  })
})

describe('LignesDuFluxClaude — étapes du tour', () => {
  it('au premier appel, les étapes encore ouvertes d’avant se montrent, une seule fois', () => {
    const flux = new LignesDuFluxClaude(
      () => [
        { id: '1', sujet: 'Finie', statut: 'completed' },
        { id: '2', sujet: 'Écrire le test', statut: 'in_progress' }
      ],
      () => 0
    )
    expect(flux.recevoir(outil('e1', 'TaskList'), true)).toEqual([
      { text: ligneDEtape('2', 'in_progress', 'Écrire le test') }
    ])
    expect(flux.recevoir(outil('e2', 'TaskList'), true)).toEqual([])
  })
})

describe('le relais d’un appel repris', () => {
  let dossier = ''
  let journalPath = ''
  beforeEach(() => {
    dossier = mkdtempSync(join(tmpdir(), 'relais-trous-'))
    journalPath = join(dossier, 'appel.jsonl')
  })
  afterEach(() => rmSync(dossier, { recursive: true, force: true }))

  it('un battement déjà écrit avant la reprise, même en dernière ligne, ne se rejoue pas', async () => {
    writeFileSync(
      journalPath,
      `${outil('b1', 'Bash', { command: 'x' })}\n${tourne(9, { tool_use_id: 'b1' })}\n`
    )
    const recues: string[] = []
    const enregistrees: string[][] = []
    await relayerAppelRepris({
      provider: 'claude',
      journalPath,
      dejaAuFil: [],
      lireEtapes: () => [],
      enregistrer: (lignes) => enregistrees.push([...lignes]),
      envoyer: (lignes) => recues.push(...lignes.map((l) => l.text)),
      pollMs: 5
    }).arreter()
    expect(recues).toEqual(['Bash · x'])
    expect(enregistrees).toEqual([['Bash · x']])
  })

  const reprendre = async (enregistrees: string[] | undefined): Promise<string[]> => {
    const recus: StatutRelaye[] = []
    appendTurnEvent(dossier, 'conv-1', 'tour-1', { kind: 'provider-journal', token: 'p1' })
    appendTurnEvent(dossier, 'conv-1', 'tour-1', { kind: 'provider-status', text: 'Read · a' })
    writeFileSync(journalPath, '')
    await relayerAppelChatRepris(
      {
        conversationId: 'conv-1',
        turnId: 'tour-1',
        provider: 'claude',
        token: 'p1',
        journalPath,
        iteration: 2
      },
      {
        racineJournaux: dossier,
        actionsEnregistrees: () => enregistrees,
        enregistrer: () => undefined,
        versLeFil: (e) => recus.push(e)
      }
    ).arreter()
    return recus.map((e) => `${e.iteration} ${e.text}`)
  }
  it('rien d’enregistré pour le tour : ses lignes d’avant repartent à l’écran', async () => {
    expect(await reprendre(undefined)).toEqual(['2 Read · a'])
  })
  it('déjà enregistrées : l’écran les relit, elles ne repartent pas', async () => {
    expect(await reprendre(['Read · a'])).toEqual([])
  })
})
