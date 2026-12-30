import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { titreDeConversationDemandee } from '../conversations/conversation-demandee'
import {
  menageDesCopiesDeFil,
  PREFIXE_A_SUPPRIMER
} from '../conversations/menage-des-copies-de-fil'
import {
  deposerDonneeDuFil,
  deposerOrientationDuFil,
  solderOrientationsDuFil
} from '../conversations/orientations-en-cours-app'
import { construirePaquet, preparerImport } from '../conversations/paquet-de-fil'
import { lireMesMessages } from '../conversations/messages-entre-fils-app'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import {
  ConversationStore,
  reponseAuDessusDesConsignes,
  type Conversation,
  type Msg
} from './conversations'
import { classer } from './conversations-classement'
import { RechercheConversations } from './conversations-recherche'
import { encoderCheminCli } from './historique-cli-copie'
import { applyTurnEventToMessages, reponseDuTour } from './conversations-persistance'

/**
 * Des défauts introduits exprès dans les conversations gardées sur disque, que les autres tests ne voyaient
 * pas (`scripts/defauts-injectes.mjs`, tirage-3). Chaque cas couvre la fonction entière, pas la seule ligne.
 */

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) supprimerArbre(dossier)
})
const dossierNeuf = (): string => {
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-trous-conversations-'))
  dossiers.push(dossier)
  return dossier
}

const consigne = (coupe?: number): Msg => ({
  role: 'user',
  content: 'précise ceci',
  ts: 2,
  orientation: true,
  ...(coupe === undefined ? {} : { coupeLaReponse: coupe })
})
const reponse = (turnId: string, textes: string[] = []): Msg => ({
  role: 'assistant',
  content: '',
  ts: 1,
  turnId,
  status: 'streaming',
  parts: textes.map((text) => ({ kind: 'text' as const, streamId: 'flux', text }))
})

describe('retrouver la réponse en cours, y compris au premier rang du fil', () => {
  it('saute les consignes et rend la réponse, même si elle ouvre le fil', () => {
    const premiere = reponse('t1')
    expect(reponseAuDessusDesConsignes([premiere, consigne(), consigne()])).toBe(premiere)
    const demande: Msg = { role: 'user', content: 'demande', ts: 0 }
    expect(reponseAuDessusDesConsignes([premiere, demande, consigne()])).toBe(demande)
    expect(reponseAuDessusDesConsignes([consigne()])).toBeUndefined()
    expect(reponseAuDessusDesConsignes([])).toBeUndefined()
  })

  it('vise le dernier assistant du tour, au premier rang aussi, et jamais un autre tour', () => {
    const premiere = reponse('t1')
    const seconde = reponse('t1')
    expect(reponseDuTour([premiere, consigne()], 't1')).toBe(premiere)
    expect(reponseDuTour([premiere, seconde], 't1')).toBe(seconde)
    expect(reponseDuTour([premiere, reponse('t2')], 't1')).toBe(premiere)
    expect(reponseDuTour([premiere], 't2')).toBeUndefined()
    expect(reponseDuTour([{ ...consigne(), turnId: 't1' } as Msg], 't1')).toBeUndefined()
  })
})

describe('un message glissé au-dessus de la réponse du tour', () => {
  /** Un fil dont la réponse est `reponse`, précédée ou non d'un message ; rend ce que l'ajout y laisse. */
  function glisser(
    etat: { avant?: boolean; texte?: string; turnId?: string; status?: Msg['status'] },
    options: { avantLaReponseEnCours?: true; auDessusDeLaReponseDuTour?: true }
  ): { rang: number; parent?: string; coupe?: number } {
    const store = new ConversationStore(() => 1000)
    const ecritures: Array<string | undefined> = []
    store.onChange = (change) => void ecritures.push(change.journal?.op)
    const { id } = store.create({ title: 'essai', provider: 'claude' })
    const messages = store.get(id)!.messages
    if (etat.avant) messages.push({ messageId: 'm-avant', role: 'user', content: 'demande', ts: 0 })
    messages.push({
      ...reponse('t1', etat.texte ? [etat.texte] : []),
      messageId: 'm-reponse',
      turnId: etat.turnId,
      status: etat.status ?? 'streaming'
    })
    expect(store.search('girafe')).toEqual([])
    ecritures.length = 0
    store.append(id, { role: 'user', content: 'girafe', orientation: true, ...options })
    expect(store.search('girafe').map((c) => c.id)).toEqual([id])
    const apres = store.get(id)!.messages
    const rang = apres.findIndex((m) => m.content === 'girafe')
    // Glissé au milieu, le journal reçoit le fil entier : « ajouter en fin » mentirait sur l'ordre.
    expect(ecritures).toEqual([rang === apres.length - 1 ? 'append-messages' : undefined])
    return { rang, parent: apres[rang].parentMessageId, coupe: apres[rang].coupeLaReponse }
  }
  const AVANT = { avantLaReponseEnCours: true } as const
  const AU_DESSUS = { auDessusDeLaReponseDuTour: true } as const

  it('un fil inconnu est refusé', () => {
    const store = new ConversationStore(() => 1000)
    expect(() => store.append('conv-404', { role: 'user', content: 'x' })).toThrow(/conv-404/)
  })

  it('en tête de fil, il n’a pas de message précédent : jamais la réponse qu’il devance', () => {
    expect(glisser({}, AVANT)).toEqual({ rang: 0, parent: undefined, coupe: undefined })
    expect(glisser({ turnId: 't1', texte: 'dit' }, AU_DESSUS)).toEqual({
      rang: 0,
      parent: undefined,
      coupe: undefined
    })
  })

  it('plus loin dans le fil, il suit le message qui précède la réponse', () => {
    const attendu = { rang: 1, parent: 'm-avant', coupe: undefined }
    expect(glisser({ avant: true }, AVANT)).toEqual(attendu)
    expect(
      glisser({ avant: true, turnId: 't1', texte: 'dit', status: 'completed' }, AU_DESSUS)
    ).toEqual(attendu)
  })

  it('sous une réponse déjà écrite, il reste en bas et note où il la coupe', () => {
    const attendu = { rang: 2, parent: 'm-reponse', coupe: 1 }
    expect(glisser({ avant: true, texte: 'dit' }, AVANT)).toEqual(attendu)
    expect(glisser({ avant: true, texte: 'dit' }, AU_DESSUS)).toEqual(attendu)
    expect(glisser({ avant: true, texte: 'dit' }, {})).toEqual(attendu)
  })
})

describe('un évènement de tour écrit sur un message', () => {
  it('sans état noté, la réponse reste « en cours » ; un état noté est gardé', () => {
    const sansEtat = reponse('t1')
    delete sansEtat.status
    delete sansEtat.parts
    applyTurnEventToMessages([sansEtat], 't1', { kind: 'reasoning', text: 'je réfléchis' })
    expect(sansEtat).toMatchObject({ status: 'streaming', parts: [], reasoning: 'je réfléchis' })

    const close: Msg = { ...reponse('t1', ['fini']), status: 'completed' }
    applyTurnEventToMessages([close], 't1', { kind: 'reasoning', text: 'après coup' })
    expect(close).toMatchObject({ status: 'completed', content: 'fini' })
  })

  it('recopie tout ce que le tour rapporte, et n’ajoute aucune clé quand il ne rapporte rien', () => {
    const riche = reponse('t1', ['premier jet'])
    const rapporter = (event: Parameters<typeof applyTurnEventToMessages>[2]): unknown =>
      applyTurnEventToMessages([riche], 't1', event)
    rapporter({ kind: 'reasoning-duration', ms: 0 })
    rapporter({ kind: 'look-decode', text: 'une image' })
    rapporter({ kind: 'fichiers-ecrits', chemins: [] })
    rapporter({
      kind: 'tests-du-terminal',
      tests: [{ commande: 'npx vitest run a', codeDeSortie: 0 }],
      autresPreuves: { sansIssue: [{ commande: 'npm test' }], captures: ['node capture.mjs'] }
    })
    rapporter({ kind: 'stream-reset', streamId: 'flux', remplacee: true })
    // Un second évènement ne perd rien de ce que le premier avait posé.
    rapporter({ kind: 'reasoning', text: 'fin' })
    expect(riche).toMatchObject({
      reasoningMs: 0,
      lookDecode: 'une image',
      fichiersEcrits: [],
      testsDuTerminal: [{ commande: 'npx vitest run a', codeDeSortie: 0 }],
      autresPreuves: { sansIssue: [{ commande: 'npm test' }], captures: ['node capture.mjs'] },
      reponsesRemplacees: [{ rang: 0, parts: [{ kind: 'text', text: 'premier jet' }] }]
    })

    const nue = reponse('t1', ['dit'])
    applyTurnEventToMessages([nue], 't1', { kind: 'reasoning', text: 'fin' })
    const FACULTATIVES = /reasoningMs|lookDecode|tests|fichiers|autres|remplacees/i
    expect(Object.keys(nue).filter((nom) => FACULTATIVES.test(nom))).toEqual([])
  })

  it('un texte effacé recule la coupure des consignes qui suivent, et d’elles seules', () => {
    const suivante = consigne(2)
    const auBord = consigne(1)
    const plusLoin = consigne(2)
    const messages = [
      consigne(2),
      reponse('t1', ['a', 'b', 'c']),
      suivante,
      consigne(),
      auBord,
      { role: 'user', content: 'autre demande', ts: 3 } as Msg,
      plusLoin
    ]
    applyTurnEventToMessages(messages, 't1', { kind: 'stream-reset', streamId: 'flux' })
    expect(messages[1].parts).toEqual([])
    // Une consigne en toute fin de fil se recale aussi, sans dépasser le fil.
    const fin = [reponse('t1', ['a', 'b']), consigne(2)]
    applyTurnEventToMessages(fin, 't1', { kind: 'stream-reset', streamId: 'flux' })
    expect(fin[1].coupeLaReponse).toBe(0)
    expect(messages.map((m) => m.coupeLaReponse)).toEqual([
      2,
      undefined,
      0,
      undefined,
      0,
      undefined,
      2
    ])
  })
})

describe('le ménage des copies de fil dit ce qu’il n’a pas pu retirer', () => {
  it('une suppression ratée va dans les échecs, sans être comptée comme faite ni arrêter la suite', async () => {
    const racine = dossierNeuf()
    const copies = join(racine, 'copies-de-fil')
    const quand = 1_800_000_000_000
    const creer = (nom: string): string => {
      mkdirSync(join(copies, nom), { recursive: true })
      return join(copies, nom)
    }
    const coupee = creer(`${PREFIXE_A_SUPPRIMER}conv-1`)
    for (const id of ['conv-2', 'conv-3']) mkdirSync(join(creer(id), '.git'), { recursive: true })
    const retires: string[] = []
    const bilan = await menageDesCopiesDeFil({
      dossierDesRetours: join(racine, 'absent'),
      dossierDesCopiesDeFil: copies,
      depot: racine,
      lireFils: () =>
        ['conv-2', 'conv-3'].map((id) => ({
          id,
          updatedAt: 0,
          projectPath: join(copies, id),
          copieDuFil: { chemin: join(copies, id) }
        })),
      tourEnCours: () => false,
      decrocher: () => undefined,
      maintenant: () => quand,
      racinesHistoriqueCli: () => [],
      runGit: async (args) => {
        if (args.includes('prune')) throw new Error('dépôt verrouillé')
        return 'a'.repeat(40)
      },
      retirer: async (chemin) => {
        retires.push(chemin)
        if (!chemin.endsWith('conv-3')) throw new Error('fichier tenu')
      }
    })
    const decrochee = (id: string): string => join(copies, `${PREFIXE_A_SUPPRIMER}${id}`)
    expect(retires).toEqual([coupee, decrochee('conv-2'), decrochee('conv-3')])
    expect(bilan.gardees).toEqual([])
    expect(bilan.supprimees).toEqual([join(copies, 'conv-3')])
    expect(bilan.echecs).toEqual([
      { chemin: coupee, raison: 'fichier tenu' },
      { chemin: decrochee('conv-2'), raison: 'fichier tenu' },
      { chemin: racine, raison: 'git worktree prune : dépôt verrouillé' }
    ])
  })
})

describe('le ménage des copies de fil, geste par geste', () => {
  const ARBRE = 'a'.repeat(40)
  type Options = Partial<Parameters<typeof menageDesCopiesDeFil>[0]>
  /** Une copie finie et propre ; `options` change une seule condition à la fois. */
  async function menage(options: (copie: string, racine: string) => Options = () => ({})): Promise<{
    copie: string
    decrochee: string
    racine: string
    decroches: string[]
    retires: string[]
    bilan: Awaited<ReturnType<typeof menageDesCopiesDeFil>>
  }> {
    const racine = dossierNeuf()
    const copies = join(racine, 'copies-de-fil')
    const copie = join(copies, 'conv-9')
    const decrochee = join(copies, `${PREFIXE_A_SUPPRIMER}conv-9`)
    mkdirSync(join(copie, '.git'), { recursive: true })
    const decroches: string[] = []
    const retires: string[] = []
    const bilan = await menageDesCopiesDeFil({
      dossierDesRetours: join(racine, 'absent'),
      dossierDesCopiesDeFil: copies,
      depot: racine,
      lireFils: () => [
        { id: 'conv-9', updatedAt: 0, projectPath: copie, copieDuFil: { chemin: copie } }
      ],
      tourEnCours: () => false,
      decrocher: (id) => void decroches.push(id),
      maintenant: () => 1_800_000_000_000,
      racinesHistoriqueCli: () => [],
      runGit: async () => ARBRE,
      retirer: async (chemin) => {
        retires.push(chemin)
        if (chemin === decrochee) supprimerArbre(chemin)
      },
      ...options(copie, racine)
    })
    return { copie, decrochee, racine, decroches, retires, bilan }
  }

  it('retire la copie : elle quitte son nom avant d’être supprimée, et son fil est décroché', async () => {
    const { copie, decrochee, decroches, retires, bilan } = await menage()
    expect(existsSync(copie)).toBe(false)
    expect(decroches).toEqual(['conv-9'])
    expect(retires).toEqual([decrochee])
    expect(bilan).toEqual({ supprimees: [copie], gardees: [], echecs: [] })
  })

  it.each<[string, RegExp, (copie: string) => Options]>([
    ['un tour tourne', /tour en cours/, () => ({ tourEnCours: () => true })],
    [
      'rien n’est publié',
      /aucune base publiée/,
      () => ({
        runGit: async (args) => {
          if (args.includes('-q')) throw Object.assign(new Error('absente'), { code: 1 })
          return ARBRE
        }
      })
    ],
    [
      'elle porte du travail',
      /travail non publié/,
      () => ({ runGit: async (args) => (args[0] === 'write-tree' ? 'b'.repeat(40) : ARBRE) })
    ],
    [
      'git tombe en panne',
      /écart non mesurable : git en panne/,
      () => ({
        runGit: async (args) => {
          if (args[0] === 'write-tree') throw new Error('git en panne')
          return ARBRE
        }
      })
    ],
    [
      'son fil repart pendant la mesure',
      /n’est pas fini/,
      (copie) => {
        let lectures = 0
        return {
          lireFils: () => [
            {
              id: 'conv-9',
              updatedAt: ++lectures > 1 ? 1_800_000_000_000 : 0,
              projectPath: copie,
              copieDuFil: { chemin: copie }
            }
          ]
        }
      }
    ],
    [
      'Windows refuse de la renommer',
      /encore utilisée/,
      (copie) => ({
        // Un dossier non vide porte déjà le nom de passage : le renommage échoue pour de vrai.
        retirer: async () => undefined,
        tourEnCours: () => {
          const occupe = join(dirname(copie), `${PREFIXE_A_SUPPRIMER}conv-9`)
          mkdirSync(occupe, { recursive: true })
          writeFileSync(join(occupe, 'tenu'), '')
          return false
        }
      })
    ]
  ])('garde la copie et dit pourquoi : %s', async (_cas, raison, options) => {
    const { copie, decroches, bilan } = await menage(options)
    expect(existsSync(copie)).toBe(true)
    expect(decroches).toEqual([])
    expect(bilan).toEqual({
      supprimees: [],
      gardees: [{ chemin: copie, raison: expect.stringMatching(raison) }],
      echecs: []
    })
  })

  it('un dossier illisible est noté, sans empêcher le ménage de l’autre', async () => {
    const { copie, racine, bilan } = await menage((_copie, dossier) => {
      writeFileSync(join(dossier, 'pas-un-dossier'), '')
      return { dossierDesRetours: join(dossier, 'pas-un-dossier') }
    })
    expect(bilan.supprimees).toEqual([copie])
    expect(bilan.echecs).toEqual([
      { chemin: join(racine, 'pas-un-dossier'), raison: expect.stringContaining('ENOTDIR') }
    ])
  })

  it('une session d’historique qui n’a pas pu être posée remonte dans les échecs', async () => {
    const { copie, racine, bilan } = await menage((chemin, dossier) => {
      const histo = join(dossier, 'cli', 'projects', encoderCheminCli(chemin))
      mkdirSync(histo, { recursive: true })
      writeFileSync(join(histo, 'pas un uuid.jsonl'), 'x')
      return { racinesHistoriqueCli: () => [join(dossier, 'cli', 'projects')] }
    })
    const session = join(racine, 'cli', 'projects', encoderCheminCli(copie), 'pas un uuid.jsonl')
    expect(bilan.supprimees).toEqual([copie])
    expect(bilan.echecs.map((echec) => echec.chemin)).toEqual([session])
    expect(existsSync(session)).toBe(true)
  })
})

describe('le titre d’une conversation demandée', () => {
  it('sans titre ni message, le titre par défaut ; sinon les mots de l’utilisateur', () => {
    const parDefaut = titreDeConversationDemandee(undefined, '')
    expect(parDefaut).not.toBe('')
    expect(titreDeConversationDemandee(undefined)).toBe(parDefaut)
    expect(titreDeConversationDemandee('  ', undefined)).toBe(parDefaut)
    expect(titreDeConversationDemandee(12, 'répare le quota')).toBe('répare le quota')
    expect(titreDeConversationDemandee(' Mon titre ', 'autre chose')).toBe('Mon titre')
  })
})

describe('lire_mes_messages sans fil connu', () => {
  it.each(['', '   '])('refuse « %s » sans toucher au journal', (fil) => {
    const acces: string[] = []
    const io = {
      lire: (chemin: string) => {
        acces.push(chemin)
        return ''
      },
      ajouter: (chemin: string) => void acces.push(chemin)
    }
    expect(() => lireMesMessages(fil, { io, journal: 'journal' })).toThrow(/aucun fil connu/)
    expect(acces).toEqual([])
    expect(lireMesMessages('conv-1', { io, journal: 'journal' }).messages).toBe('aucun message')
    expect(acces).not.toEqual([])
  })
})

describe('le mot qui porte la recherche', () => {
  /** Un fil par mot, à égalité partout ailleurs : le premier rendu est celui du mot porteur. */
  const porteur = (mots: string[], raretes: Record<string, number> = {}): string => {
    const fils = mots.map((mot, i) => ({
      id: mot,
      title: mot,
      provider: 'claude',
      updatedAt: i,
      messages: [{ role: 'user', content: `${mot} ${mot} ${mot}`, ts: 0 }]
    })) as unknown as Conversation[]
    const candidats = fils.map(({ id, title, provider, updatedAt }) => ({
      resultat: { id, title, provider, updatedAt, messageCount: 1, extraits: [], score: 1 },
      masques: []
    }))
    const index = { voisins: () => [], rarete: (m: string) => raretes[m] ?? 1, ajouter: () => {} }
    const tri = classer(candidats, mots, [], index, fils, { arret: () => false }, 10)
    let etape = tri.next()
    while (!etape.done) etape = tri.next()
    return etape.value[0].id
  }

  it.each([
    ['seul', ['robot'], {}, 'robot'],
    ['cinq lettres en tête suffisent à en faire le sujet', ['robot', 'vert'], {}, 'robot'],
    ['quatre lettres en tête n’y suffisent pas', ['robo', 'cle'], {}, 'cle'],
    ['à longueur égale, la tête n’est pas le sujet', ['robot', 'ecran'], {}, 'ecran'],
    ['un mot plus rare que la tête l’emporte', ['robot', 'vert'], { vert: 1.5 }, 'vert'],
    [
      'une tête plus rare l’emporte sur un mot long',
      ['robot', 'marteau'],
      { robot: 2, marteau: 1.9 },
      'robot'
    ],
    [
      'la position ne compte plus après le sixième mot',
      ['ab', 'cd', 'ef', 'gh', 'ij', 'lampe', 'vert'],
      { ab: 0.1, cd: 0.1, ef: 0.1, gh: 0.1, ij: 0.1 },
      'lampe'
    ]
  ] as Array<[string, string[], Record<string, number>, string]>)(
    '%s',
    (_cas, mots, raretes, attendu) => {
      expect(porteur(mots, raretes)).toBe(attendu)
    }
  )
})

describe('la construction de l’index de recherche qui échoue', () => {
  it('la vraie cause remonte, et la recherche suivante reconstruit tout depuis zéro', async () => {
    const fils = [
      {
        id: 'conv-1',
        title: 'essai',
        provider: 'claude',
        updatedAt: 1,
        messages: [{ role: 'user', content: 'une girafe', ts: 0 }]
      }
    ] as unknown as Conversation[]
    let enPanne = true
    const recherche = new RechercheConversations({
      filsSansTri: () => {
        if (enPanne) throw new Error('base verrouillée')
        return fils
      },
      listAvecTexte: () => fils,
      compterTranche: () => undefined
    })
    expect(() => recherche.search('girafe')).toThrow('base verrouillée')
    await expect(recherche.searchAsync('girafe')).rejects.toThrow('base verrouillée')
    expect(recherche.indexPret()).toBe(false)

    enPanne = false
    expect(recherche.search('girafe').map((c) => c.id)).toEqual(['conv-1'])
    expect(recherche.indexPret()).toBe(true)
  })
})

describe('importer un plan : la dépense d’avant se cumule sans rien inventer', () => {
  const plan = (depenses: Record<string, number>, avant?: { lotsUsd: number; chefUsd: number }) => {
    const fil = (id: string): Conversation =>
      ({ id, title: id, provider: 'claude', messages: [] }) as unknown as Conversation
    const source = {
      id: 'plan-1',
      chef: 'conv-1',
      statut: 'en-cours',
      lots: [
        { rang: 1, etat: 'fait', fil: 'conv-2' },
        { rang: 2, etat: 'a-faire' }
      ],
      ...(avant ? { depenseAvantImport: avant } : {})
    } as unknown as PlanDeLots
    const paquet = construirePaquet({
      depart: 'conv-1',
      conversations: [fil('conv-1'), fil('conv-2')],
      plan: source,
      dossier: undefined,
      depenses,
      poste: 'ailleurs',
      maintenant: 0
    })
    return preparerImport(paquet, {
      ids: new Map([
        ['conv-1', 'conv-11'],
        ['conv-2', 'conv-12']
      ]),
      maintenant: 1,
      planIdLibre: (id) => id
    }).plans[0].depenseAvantImport
  }

  it.each([
    ['aucune dépense connue : rien d’écrit', {}, undefined, undefined],
    ['le chef seul', { 'conv-1': 5 }, undefined, { lotsUsd: 0, chefUsd: 5 }],
    ['un lot seul', { 'conv-2': 7 }, undefined, { lotsUsd: 7, chefUsd: 0 }],
    [
      'un import d’avant, sans dépense neuve',
      {},
      { lotsUsd: 3, chefUsd: 2 },
      { lotsUsd: 3, chefUsd: 2 }
    ]
  ])('%s', (_cas, depenses, avant, attendu) => {
    expect(plan(depenses, avant)).toEqual(attendu)
  })
})

describe('une consigne envoyée pendant un tour, doublée sur le disque', () => {
  const lignesDe = (texte: string): unknown[] =>
    texte
      .split('\n')
      .filter(Boolean)
      .map((ligne) => JSON.parse(ligne))

  it('chaque dépôt écrit sa ligne, et le solde note sa sortie de la file', () => {
    const journal = join(dossierNeuf(), 'pas-encore-la', 'journal.jsonl')
    // Journal absent : rien n'a été remis, la file est rendue entière.
    expect(solderOrientationsDuFil('conv-1', ['ok'], 'tour', undefined, journal)).toEqual(['ok'])
    expect(existsSync(journal)).toBe(false)

    deposerOrientationDuFil('conv-1', 'plus court', {}, undefined, journal)
    deposerOrientationDuFil('conv-1', 'ultrathink', { coupe: true }, undefined, journal)
    deposerDonneeDuFil('conv-1', 'une note proche', undefined, journal)
    const depots = lignesDe(readFileSync(journal, 'utf8')) as Array<Record<string, unknown>>
    expect(depots).toEqual([
      expect.objectContaining({ type: 'orientation', fil: 'conv-1', texte: 'plus court' }),
      expect.objectContaining({ fil: 'conv-1', texte: 'ultrathink', coupe: true }),
      expect.objectContaining({ type: 'donnee', fil: 'conv-1', texte: 'une note proche' })
    ])
    expect(depots[0]).not.toHaveProperty('coupe')

    expect(solderOrientationsDuFil('conv-1', [], 'tour', undefined, journal)).toEqual([])
    expect(lignesDe(readFileSync(journal, 'utf8'))).toHaveLength(3)
    solderOrientationsDuFil('conv-1', ['plus court'], 'rendue', undefined, journal)
    expect(lignesDe(readFileSync(journal, 'utf8'))[3]).toMatchObject({
      type: 'solde',
      fil: 'conv-1',
      ids: [depots[0].id],
      par: 'rendue'
    })
  })

  it('un journal en panne se dit, sans casser le tour ni perdre la file', () => {
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const panne = new Error('disque plein')
    const io = {
      lire: () => {
        throw panne
      },
      ajouter: () => {
        throw panne
      }
    }
    deposerOrientationDuFil('conv-1', 'ok', {}, io, 'journal')
    deposerDonneeDuFil('conv-1', 'ok', io, 'journal')
    expect(solderOrientationsDuFil('conv-1', ['ok'], 'tour', io, 'journal')).toEqual(['ok'])
    expect(avertir.mock.calls.map((appel) => appel[1])).toEqual([panne, panne, panne])
    avertir.mockRestore()

    // Un journal illisible (ici un dossier) n'est pas un journal vide : la panne se dit aussi.
    const dossier = dossierNeuf()
    const dit = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    expect(solderOrientationsDuFil('conv-1', ['ok'], 'tour', undefined, dossier)).toEqual(['ok'])
    expect(dit).toHaveBeenCalledTimes(1)
    dit.mockRestore()
  })
})
