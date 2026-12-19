import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import {
  construireReponsePermissionAcp,
  creerTraducteurAcp,
  envPourEnfantAgyAcp,
  executerRelaisAcp,
  outilMcpAutoriseAcp,
  resoudreRelaisAgyAcp,
  traduireConfigMcpPourAgyAcp
} from './agy-acp'
import { lireLigneAgy } from './agy'

describe('agy-acp', () => {
  it('résout agy-acp-relais.js dans le dossier courant ou son parent (chunks/)', () => {
    const chemin = resoudreRelaisAgyAcp('C:\\app\\out\\main\\chunks', (p) =>
      p.endsWith('out\\main\\agy-acp-relais.js')
    )
    expect(chemin).toBe('C:\\app\\out\\main\\agy-acp-relais.js')
    expect(resoudreRelaisAgyAcp('C:\\app\\out\\main', () => false)).toBeUndefined()
  })

  it('retire ELECTRON_RUN_AS_NODE et ELECTRON_RENDERER_URL avant de lancer agy', () => {
    const env = envPourEnfantAgyAcp({
      PATH: 'C:\\bin',
      ELECTRON_RUN_AS_NODE: '1',
      ELECTRON_RENDERER_URL: 'http://localhost:5173',
      AUTOWIN_CONVERSATION_ID: 'conv-1'
    })
    expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
    expect(env.ELECTRON_RENDERER_URL).toBeUndefined()
    expect(env.AUTOWIN_CONVERSATION_ID).toBe('conv-1')
  })

  it('traduit agent_thought_chunk, outils, usage_update et réponse en événements lireLigneAgy', () => {
    const tr = creerTraducteurAcp()
    const init = tr.definirSession('sess-1', 'gemini-4-neon-high')
    expect(init).toMatchObject({ event: 'init', conversation_id: 'sess-1' })

    const p1 = tr.traiterMiseAJour({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Première analyse.\n\n' }
    })
    expect(p1).toHaveLength(1)
    expect(lireLigneAgy(JSON.stringify(p1[0]))).toEqual({
      kind: 'raisonnement',
      texte: 'Première analyse.\n\n'
    })

    const tStart = tr.traiterMiseAJour(
      {
        sessionUpdate: 'tool_call',
        toolCallId: 'c1',
        name: 'read_file',
        status: 'in_progress',
        args: { Path: 'src/a.ts' }
      },
      1_000
    )
    expect(lireLigneAgy(JSON.stringify(tStart[0]))).toEqual({
      kind: 'statut',
      status: 'read_file : src/a.ts'
    })

    const tDone = tr.traiterMiseAJour(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c1',
        name: 'read_file',
        status: 'completed',
        rawOutput: { output: 'contenu' }
      },
      3_200
    )
    expect(lireLigneAgy(JSON.stringify(tDone[0]))).toMatchObject({
      kind: 'statut',
      status: 'read_file terminé - 2 s',
      statusDetail: { retour: 'contenu' }
    })

    const p2 = tr.traiterMiseAJour({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'Seconde analyse.' }
    })
    expect(lireLigneAgy(JSON.stringify(p2[0]))).toEqual({
      kind: 'raisonnement',
      texte: 'Seconde analyse.'
    })

    const msg = tr.traiterMiseAJour({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Réponse finale.' }
    })
    expect(lireLigneAgy(JSON.stringify(msg[0]))).toEqual({
      kind: 'texte',
      texte: 'Réponse finale.'
    })

    const occ = tr.traiterMiseAJour({
      sessionUpdate: 'usage_update',
      used: 15_000,
      size: 1_048_576
    })
    expect(lireLigneAgy(JSON.stringify(occ[0]))).toEqual({
      kind: 'etape_usage',
      usage: { input_tokens: 15_000, cache_read_tokens: 0 }
    })

    const fin = tr.construireResultatSucces({
      stopReason: 'end_turn',
      usage: {
        inputTokens: 4_000,
        outputTokens: 300,
        cachedReadTokens: 11_000,
        thoughtTokens: 500
      }
    })
    expect(lireLigneAgy(JSON.stringify(fin))).toEqual({
      kind: 'resultat',
      resultat: {
        conversation_id: 'sess-1',
        status: 'SUCCESS',
        response: 'Réponse finale.',
        usage: {
          input_tokens: 4_000,
          output_tokens: 300,
          thinking_tokens: 500,
          cache_read_tokens: 11_000
        }
      }
    })
  })

  it('refuse proprement une demande de permission ACP (option reject_once ou cancelled)', () => {
    expect(
      construireReponsePermissionAcp({
        options: [
          { optionId: 'allow', kind: 'allow_once' },
          { optionId: 'deny', kind: 'reject_once' }
        ]
      })
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    expect(construireReponsePermissionAcp({ options: [] })).toEqual({
      outcome: { outcome: 'cancelled' }
    })
  })

  it('pilote une session ACP complète et émet les pensées en direct AVANT la réponse', async () => {
    const rpcRecus: Array<Record<string, unknown>> = []
    const enfant = new EventEmitter() as EventEmitter & {
      stdout: PassThrough
      stderr: PassThrough
      stdin: PassThrough
      kill: ReturnType<typeof vi.fn>
    }
    enfant.stdout = new PassThrough()
    enfant.stderr = new PassThrough()
    enfant.stdin = new PassThrough()
    enfant.kill = vi.fn(() => {
      setImmediate(() => enfant.emit('close', 0))
    })

    let tampon = ''
    enfant.stdin.setEncoding('utf8')
    enfant.stdin.on('data', (morceau: string) => {
      tampon += morceau
      const lignes = tampon.split(/\r?\n/)
      tampon = lignes.pop() ?? ''
      for (const l of lignes) {
        if (!l.trim()) continue
        const msg = JSON.parse(l) as Record<string, unknown>
        rpcRecus.push(msg)
        if (msg.method === 'initialize') {
          enfant.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        } else if (msg.method === 'session/new') {
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                sessionId: 'acp-sess-42',
                models: { currentModelId: 'gemini-4-neon-high' }
              }
            }) + '\n'
          )
        } else if (msg.method === 'session/set_model') {
          enfant.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        } else if (msg.method === 'session/prompt') {
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-sess-42',
                update: {
                  sessionUpdate: 'agent_thought_chunk',
                  content: { type: 'text', text: 'Réflexion étape 1.\n\n' }
                }
              }
            }) + '\n'
          )
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-sess-42',
                update: {
                  sessionUpdate: 'agent_thought_chunk',
                  content: { type: 'text', text: 'Réflexion étape 2.\n\n' }
                }
              }
            }) + '\n'
          )
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'perm-1',
              method: 'session/request_permission',
              params: { options: [{ optionId: 'deny', kind: 'reject_once' }] }
            }) + '\n'
          )
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId: 'acp-sess-42',
                update: {
                  sessionUpdate: 'agent_message_chunk',
                  content: { type: 'text', text: 'Fait.' }
                }
              }
            }) + '\n'
          )
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: {
                stopReason: 'end_turn',
                usage: {
                  inputTokens: 100,
                  outputTokens: 20,
                  thoughtTokens: 50,
                  cachedReadTokens: 0
                }
              }
            }) + '\n'
          )
        }
      }
    })

    const sorties: string[] = []
    const spawnFn = vi.fn(() => enfant) as unknown as typeof import('node:child_process').spawn
    const code = await executerRelaisAcp(
      {
        bin: 'agy.exe',
        cwd: 'D:\\AutoWinOS',
        model: 'gemini-4-carbon-high',
        outille: true,
        prompt: 'Dis bonjour'
      },
      {
        spawnFn,
        ecrireLigne: (l) => sorties.push(l)
      }
    )

    expect(code).toBe(0)
    expect(spawnFn).toHaveBeenCalledWith(
      'agy.exe',
      ['acp', '--stdio', '--dangerously-skip-permissions'],
      expect.objectContaining({ cwd: 'D:\\AutoWinOS', windowsHide: true })
    )
    expect(rpcRecus.some((m) => m.method === 'session/set_model')).toBe(true)
    expect(rpcRecus.some((m) => m.id === 'perm-1')).toBe(true)
    const parsees = sorties.map((s) => lireLigneAgy(s))
    expect(parsees.filter((e) => e.kind === 'raisonnement')).toEqual([
      { kind: 'raisonnement', texte: 'Réflexion étape 1.\n\n' },
      { kind: 'raisonnement', texte: 'Réflexion étape 2.\n\n' }
    ])
    const idxPensee = parsees.findIndex((e) => e.kind === 'raisonnement')
    const idxTexte = parsees.findIndex((e) => e.kind === 'texte')
    expect(idxPensee).toBeGreaterThanOrEqual(0)
    expect(idxPensee).toBeLessThan(idxTexte)
    expect(parsees.at(-1)).toMatchObject({
      kind: 'resultat',
      resultat: { status: 'SUCCESS', response: 'Fait.', conversation_id: 'acp-sess-42' }
    })
  })

  it('traduit une config MCP (HTTP + stdio) vers le format ACP et ignore un JSON invalide', () => {
    const config = JSON.stringify({
      mcpServers: {
        autowin: {
          type: 'http',
          url: 'http://127.0.0.1:4321/mcp',
          headers: { 'X-Autowin-Token': 'jeton-secret' }
        },
        blender: {
          type: 'stdio',
          command: 'uvx',
          args: ['blender-mcp'],
          env: { BLENDER_HOST: 'localhost' }
        }
      }
    })
    expect(traduireConfigMcpPourAgyAcp(config)).toEqual([
      {
        type: 'http',
        name: 'autowin',
        url: 'http://127.0.0.1:4321/mcp',
        headers: [{ name: 'X-Autowin-Token', value: 'jeton-secret' }]
      },
      {
        name: 'blender',
        command: 'uvx',
        args: ['blender-mcp'],
        env: [{ name: 'BLENDER_HOST', value: 'localhost' }]
      }
    ])
    expect(traduireConfigMcpPourAgyAcp('pas du json')).toEqual([])
  })

  it('autorise uniquement les outils MCP déclarés et continue de refuser tout autre outil', () => {
    const autorises = ['mcp__autowin__get_state', 'mcp__mon-serveur__*']
    expect(outilMcpAutoriseAcp('mcp_autowin_get_state', autorises)).toBe(true)
    expect(outilMcpAutoriseAcp('mcp_mon_serveur_lister', autorises)).toBe(true)
    expect(outilMcpAutoriseAcp('mcp_autowin_orchestrate', autorises)).toBe(false)
    expect(outilMcpAutoriseAcp('run_command', autorises)).toBe(false)

    const options = [
      { optionId: 'allow', kind: 'allow_once' },
      { optionId: 'deny', kind: 'reject_once' }
    ]
    expect(
      construireReponsePermissionAcp(
        { toolCall: { name: 'mcp_autowin_get_state' }, options },
        autorises
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(
      construireReponsePermissionAcp({ toolCall: { name: 'run_command' }, options }, autorises)
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
  })

  it('transmet mcpServers à session/new et approuve les seuls outils MCP autorisés', async () => {
    const rpcRecus: Array<Record<string, unknown>> = []
    const enfant = new EventEmitter() as EventEmitter & {
      stdout: PassThrough
      stderr: PassThrough
      stdin: PassThrough
      kill: ReturnType<typeof vi.fn>
    }
    enfant.stdout = new PassThrough()
    enfant.stderr = new PassThrough()
    enfant.stdin = new PassThrough()
    enfant.kill = vi.fn(() => {
      setImmediate(() => enfant.emit('close', 0))
    })

    let tampon = ''
    enfant.stdin.setEncoding('utf8')
    enfant.stdin.on('data', (morceau: string) => {
      tampon += morceau
      const lignes = tampon.split(/\r?\n/)
      tampon = lignes.pop() ?? ''
      for (const l of lignes) {
        if (!l.trim()) continue
        const msg = JSON.parse(l) as Record<string, unknown>
        rpcRecus.push(msg)
        if (msg.method === 'initialize') {
          enfant.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
        } else if (msg.method === 'session/new') {
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { sessionId: 'acp-mcp-1' }
            }) + '\n'
          )
        } else if (msg.method === 'session/prompt') {
          const options = [
            { optionId: 'allow', kind: 'allow_once' },
            { optionId: 'deny', kind: 'reject_once' }
          ]
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'perm-mcp',
              method: 'session/request_permission',
              params: { toolCall: { name: 'mcp_autowin_get_state' }, options }
            }) + '\n'
          )
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: 'perm-shell',
              method: 'session/request_permission',
              params: { toolCall: { name: 'run_command' }, options }
            }) + '\n'
          )
          enfant.stdout.write(
            JSON.stringify({
              jsonrpc: '2.0',
              id: msg.id,
              result: { stopReason: 'end_turn' }
            }) + '\n'
          )
        }
      }
    })

    const mcpServers = [
      {
        type: 'http' as const,
        name: 'autowin',
        url: 'http://127.0.0.1:9999/mcp',
        headers: [{ name: 'X-Autowin-Token', value: 'tok-test' }]
      }
    ]
    const code = await executerRelaisAcp(
      {
        bin: 'agy.exe',
        cwd: 'D:\\AutoWinOS',
        outille: false,
        prompt: 'etat',
        mcpServers,
        outilsMcpAutorises: ['mcp__autowin__get_state']
      },
      {
        spawnFn: vi.fn(() => enfant) as unknown as typeof import('node:child_process').spawn,
        ecrireLigne: () => undefined
      }
    )

    expect(code).toBe(0)
    const sessionNew = rpcRecus.find((m) => m.method === 'session/new')
    expect((sessionNew?.params as Record<string, unknown>)?.mcpServers).toEqual(mcpServers)
    expect(rpcRecus.find((m) => m.id === 'perm-mcp')?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'allow' }
    })
    expect(rpcRecus.find((m) => m.id === 'perm-shell')?.result).toEqual({
      outcome: { outcome: 'selected', optionId: 'deny' }
    })
  })

  it('applique les permissions des profils lecture et sans outil', () => {
    const options = [
      { optionId: 'allow', kind: 'allow_once' },
      { optionId: 'deny', kind: 'reject_once' }
    ]
    expect(
      construireReponsePermissionAcp({ toolCall: { name: 'read_file' }, options }, [], {
        outilsLectureSeule: true
      })
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } })
    expect(
      construireReponsePermissionAcp({ toolCall: { name: 'run_command' }, options }, [], {
        outilsLectureSeule: true
      })
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })
    expect(
      construireReponsePermissionAcp(
        { toolCall: { name: 'mcp_autowin_get_state' }, options },
        ['mcp__autowin__get_state'],
        { refuserTout: true }
      )
    ).toEqual({ outcome: { outcome: 'selected', optionId: 'deny' } })

    const tr = creerTraducteurAcp()
    tr.definirSession('s-code')
    const fini = tr.traiterMiseAJour(
      {
        sessionUpdate: 'tool_call_update',
        toolCallId: 'c-cmd',
        name: 'run_command',
        status: 'completed',
        args: { CommandLine: 'npm test' },
        rawOutput: { output: 'FAIL', exit_code: 2 }
      },
      2_000
    )
    expect(fini[0]).toMatchObject({
      event: 'step_update',
      step_update: {
        is_error: true,
        tool_info: { exit_code: 2, output: 'FAIL' }
      }
    })
    expect(
      tr.construireResultatSucces(
        {
          usage: { inputTokens: 100, outputTokens: 10, cachedReadTokens: 50, cachedWriteTokens: 25 }
        },
        2
      )
    ).toMatchObject({
      result: {
        permission_denials: 2,
        usage: { cache_creation_tokens: 25, cache_read_tokens: 50 }
      }
    })
  })

  describe('sélection et ouverture de session', () => {
    const jouerAcp = async (
      entree: Parameters<typeof executerRelaisAcp>[0],
      selection?: { actuel: string; refus?: boolean }
    ) => {
      const rpcRecus: Array<Record<string, unknown>> = []
      const ordre: string[] = []
      let argsSpawn: string[] = []
      const enfant = new EventEmitter() as EventEmitter & {
        stdout: PassThrough
        stderr: PassThrough
        stdin: PassThrough
        kill: ReturnType<typeof vi.fn>
      }
      enfant.stdout = new PassThrough()
      enfant.stderr = new PassThrough()
      enfant.stdin = new PassThrough()
      enfant.kill = vi.fn(() => {
        setImmediate(() => enfant.emit('close', 0))
      })
      let tampon = ''
      enfant.stdin.setEncoding('utf8')
      enfant.stdin.on('data', (morceau: string) => {
        tampon += morceau
        const lignes = tampon.split(/\r?\n/)
        tampon = lignes.pop() ?? ''
        for (const l of lignes) {
          if (!l.trim()) continue
          const msg = JSON.parse(l) as Record<string, unknown>
          rpcRecus.push(msg)
          ordre.push(String(msg.method))
          if (msg.method === 'initialize') {
            enfant.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: {} }) + '\n')
          } else if (
            msg.method === 'session/new' ||
            msg.method === 'session/resume' ||
            msg.method === 'session/fork'
          ) {
            const result =
              msg.method === 'session/resume'
                ? { models: { currentModelId: 'gemini-4-carbon-low' } }
                : {
                    sessionId: msg.method === 'session/fork' ? 'fork-1' : 'new-1',
                    models: { currentModelId: selection?.actuel }
                  }
            enfant.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result }) + '\n')
          } else if (msg.method === 'session/set_model') {
            const retour = selection?.refus
              ? { error: { code: -32602, message: 'Model not found' } }
              : { result: {} }
            ordre.push('réponse au changement')
            enfant.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...retour }) + '\n')
          } else if (msg.method === 'session/prompt') {
            enfant.stdout.write(
              JSON.stringify({
                jsonrpc: '2.0',
                id: msg.id,
                result: { stopReason: 'end_turn' }
              }) + '\n'
            )
          }
        }
      })
      const sorties: string[] = []
      const spawnFn = vi.fn((_b: string, a: string[]) => {
        argsSpawn = a
        return enfant
      }) as unknown as typeof import('node:child_process').spawn
      const code = await executerRelaisAcp(entree, {
        spawnFn,
        ecrireLigne: (l) => {
          ordre.push(JSON.parse(l).event)
          sorties.push(l)
        }
      })
      return { rpcRecus, argsSpawn, sorties, code, ordre }
    }

    const demande = {
      bin: 'agy.exe',
      outille: false,
      prompt: 'Question du conseil',
      model: 'gemini-test-high',
      refuserTousOutils: true,
      exigerModele: true
    }

    it('refuse la variante indisponible avant tout prompt et sans la déclarer active', async () => {
      const r = await jouerAcp(demande, { actuel: 'gemini-test-low', refus: true })
      expect(r.ordre).not.toContain('session/prompt')
      expect(r.code).toBe(1)
      expect(r.ordre).not.toContain('init')
      expect(r.sorties.map((l) => JSON.parse(l))).toEqual([
        expect.objectContaining({
          result: expect.objectContaining({
            status: 'ERROR',
            code: 'modele-refuse',
            error: expect.stringMatching(/modèle.*refus/i)
          })
        })
      ])
    })

    it.each([true, false])(
      'confirme avant le seul prompt, modèle déjà actif = %s',
      async (actif) => {
        const r = await jouerAcp(demande, { actuel: actif ? demande.model : 'gemini-test-low' })
        expect(r.code).toBe(0)
        expect(r.ordre).toEqual([
          'initialize',
          'session/new',
          ...(actif ? [] : ['session/set_model', 'réponse au changement']),
          'init',
          'session/prompt',
          'result'
        ])
        if (!actif)
          expect(r.rpcRecus[2].params).toEqual({ sessionId: 'new-1', modelId: demande.model })
        expect(JSON.parse(r.sorties[0])).toMatchObject({ init: { model: demande.model } })
        expect(JSON.parse(r.sorties[1])).toMatchObject({
          result: { status: 'SUCCESS', modeleConfirme: demande.model }
        })
      }
    )

    it.each([true, false])(
      'hors conseil, tolère toujours un alias refusé, sans outil = %s',
      async (refuserTousOutils) => {
        const r = await jouerAcp(
          { ...demande, exigerModele: false, refuserTousOutils },
          { actuel: 'autre', refus: true }
        )
        expect(r.code).toBe(0)
        expect(r.ordre.filter((m) => m === 'session/prompt')).toHaveLength(1)
      }
    )

    it('transmet la consigne, les images et les identifiants de reprise et de copie', async () => {
      const rNew = await jouerAcp({
        bin: 'agy.exe',
        outille: false,
        prompt: 'regarde',
        system: 'Règle système',
        addDirs: ['C:\\tmp\\pj'],
        images: [{ data: 'AAAA', mimeType: 'image/png' }]
      })
      expect(rNew.argsSpawn).toEqual(['acp', '--stdio', '--add-dir', 'C:\\tmp\\pj'])
      expect(rNew.rpcRecus.find((m) => m.method === 'session/new')?.params).toMatchObject({
        _meta: { antigravity: { systemPrompt: { append: 'Règle système' } } }
      })
      expect(rNew.rpcRecus.find((m) => m.method === 'session/prompt')?.params).toMatchObject({
        prompt: [
          { type: 'text', text: 'regarde' },
          { type: 'image', data: 'AAAA', mimeType: 'image/png' }
        ]
      })

      const rResume = await jouerAcp({
        bin: 'agy.exe',
        outille: true,
        prompt: 'suite',
        resumeSessionId: 'sess-prev'
      })
      expect(rResume.rpcRecus.find((m) => m.method === 'session/resume')?.params).toMatchObject({
        sessionId: 'sess-prev'
      })
      expect(rResume.sorties.map((s) => JSON.parse(s))[0]).toMatchObject({
        event: 'init',
        conversation_id: 'sess-prev'
      })

      const rFork = await jouerAcp({
        bin: 'agy.exe',
        outille: false,
        refuserTousOutils: true,
        prompt: 'question',
        forkSessionId: 'sess-orig'
      })
      expect(rFork.rpcRecus.find((m) => m.method === 'session/fork')?.params).toMatchObject({
        sessionId: 'sess-orig'
      })
      expect(rFork.argsSpawn).not.toContain('--dangerously-skip-permissions')
    })
  })
})
