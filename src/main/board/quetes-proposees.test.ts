/**
 * LES QUÊTES PROPOSÉES. ENTRÉES QUI DOIVENT FAIRE ÉCHOUER CES TESTS : une quête dont la preuve est
 * inventée ou hors du projet, une quête écartée qui revient, une étude payée sans que rien ne la demande,
 * un choix perdu pendant une étude, une étude qui pourrait écrire, une quête lancée avant que celle
 * dont elle a besoin soit finie et contrôlée, des quêtes indépendantes qui s'attendent, un poste surchargé, deux fils pour la même quête, une relance sans fin, un message qui ne met
 * pas le chemin à jour, une quête changée sans que l'utilisateur l'ait dit, un message payé deux fois.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProjetDeLaCarte } from '../../shared/carte-des-besoins'
import { skillInstruction } from '../skills/skill-pipeline'
import {
  creerAppelDeLEtude,
  creerQuetesProposees,
  FICHIER_DES_PROPOSITIONS,
  lireLEtude,
  modeleDeLEtude,
  trierLesQuetes,
  type QuetesProposees
} from './quetes-proposees'
import type { FilDeQuete } from './suite-des-quetes'

const JOUR = 24 * 60 * 60 * 1000
const MAINTENANT = new Date(2027, 0, 12, 10).getTime()

let racine: string
let projet: string
beforeEach(() => {
  racine = mkdtempSync(join(tmpdir(), 'aw-quetes-proposees-'))
  projet = join(racine, 'boucherie')
  mkdirSync(projet)
  writeFileSync(join(projet, 'prix.js'), 'const  prix = 12 // jamais comparé\n')
  writeFileSync(join(racine, 'secret.txt'), 'hors du projet')
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => {
  vi.restoreAllMocks()
  rmSync(racine, { recursive: true, force: true })
})

const brute = (titre: string, surplus: object = {}): object => ({
  titre,
  moment: 'coeur',
  pourquoi: 'Le prix n’est comparé à rien. Le boucher verrait ce qu’il perd.',
  etapes: ['Comparer', 'Montrer'],
  effort: 'court',
  preuve: { fichier: 'prix.js', citation: 'const prix = 12' },
  ...surplus
})
const reponse = (quetes: object[], surplus: object = {}): string =>
  `Voici.\n\`\`\`json\n${JSON.stringify({ ideal: 'Le second du boucher', quetes, ...surplus })}\n\`\`\``
const carteDe = (cle: string, surplus: object = {}): ProjetDeLaCarte =>
  ({
    cle,
    libelle: 'Boucherie',
    nature: 'dossier',
    demandes: [{ titre: 'Imprimer les étiquettes' }],
    derniereActivite: MAINTENANT - 1_000,
    ...surplus
  }) as unknown as ProjetDeLaCarte

describe('le tri de ce que rend l’étude', () => {
  const trier = (brutes: unknown[], dejaVues: string[] = []): ReturnType<typeof trierLesQuetes> =>
    trierLesQuetes({ dossier: projet, brutes, dejaVues })

  it('garde une quête dont la ligne citée existe, espaces mis à part', async () => {
    const { gardees } = await trier([brute('Comparer les prix', { audacieuse: true })])
    expect(gardees).toMatchObject([
      {
        titre: 'Comparer les prix',
        effort: 'court',
        audacieuse: true,
        etapes: ['Comparer', 'Montrer']
      }
    ])
  })

  it.each([
    ['citation inventée', { preuve: { fichier: 'prix.js', citation: 'const prix = 99' } }],
    ['fichier absent', { preuve: { fichier: 'rien.js', citation: 'const prix = 12' } }],
    [
      'fichier hors du projet',
      { preuve: { fichier: '../secret.txt', citation: 'hors du projet' } }
    ],
    ['sans preuve', { preuve: undefined }],
    ['sans étape', { etapes: [] }]
  ])('jette une quête : %s', async (_nom, surplus) => {
    const { gardees, jetees } = await trier([brute('Comparer les prix', surplus)])
    expect(gardees).toEqual([])
    expect(jetees).toHaveLength(1)
  })

  it('ne redit ni une quête déjà vue, ni deux fois la même', async () => {
    const { gardees } = await trier(
      [brute('Déjà vue !'), brute('Neuve'), brute('neuve')],
      ['deja vue']
    )
    expect(gardees.map((q) => q.titre)).toEqual(['Neuve'])
  })

  it('garde le pourquoi et le comment de chaque étape au même rang, et lit encore une étape nue', async () => {
    const { gardees } = await trier([
      brute('Détaillée', {
        etapes: [
          { pourquoi: 'sans quoi' },
          'Comparer',
          { quoi: 'Montrer', pourquoi: 'P', comment: 'C' }
        ]
      })
    ])
    expect(gardees[0].etapes).toEqual(['Comparer', 'Montrer'])
    expect(gardees[0].details).toEqual([
      { pourquoi: '', comment: '' },
      { pourquoi: 'P', comment: 'C' }
    ])
  })

  it('ne coupe jamais une étape en plein mot', async () => {
    const longue = 'vérifier '.repeat(60).trim()
    const { gardees } = await trier([brute('Longue', { etapes: ['x'.repeat(390), longue] })])
    expect(gardees[0].etapes[0]).toBe('x'.repeat(390))
    expect(gardees[0].etapes[1]).toMatch(/ vérifier…$/u)
  })

  it('lit le dernier bloc JSON, et rend null plutôt que de deviner', () => {
    expect(lireLEtude(reponse([brute('A')], { perimees: ['Vieille quête'] }))).toMatchObject({
      ideal: 'Le second du boucher',
      perimees: ['vieille quete']
    })
    expect(lireLEtude('{"quetes": [')).toBeNull()
  })
})

describe('l’appel au modèle', () => {
  it('ne part qu’en lecture seule, dans le dossier du projet, et se compte', async () => {
    const send = vi.fn(async () => ({ provider: 'claude', text: 'ok', usage: { costUsd: 1 } }))
    const add = vi.fn()
    await creerAppelDeLEtude({
      registry: { send } as never,
      cost: { add } as never,
      roles: () => ({ scout: { provider: 'claude', model: 'm' } }) as never
    })(projet, 'consigne')
    expect(send).toHaveBeenCalledWith(
      'claude',
      expect.anything(),
      expect.objectContaining({ toolProfile: 'watchdog-read-only', workspaceCwd: projet })
    )
    expect(add).toHaveBeenCalledWith(
      expect.objectContaining({ appel: 'etudeDeProjet', costUsd: 1 })
    )
  })

  it('passe son tour à un modèle que la lecture seule ne retient pas', () => {
    const grok = { provider: 'grok' } as never
    expect(
      modeleDeLEtude({ scout: grok, orchestrator: { provider: 'agy' } as never })?.provider
    ).toBe('agy')
    expect(modeleDeLEtude({ scout: grok })).toBeUndefined()
  })
})

describe('la vie du chemin', () => {
  let demander: ReturnType<typeof vi.fn<(dossier: string, consigne: string) => Promise<string>>>
  let situer: ReturnType<typeof vi.fn<(fil: string, consigne: string) => Promise<string>>>
  let bouges: string[]
  let place: boolean
  let lancer: ReturnType<
    typeof vi.fn<(fil: string, message: string) => Promise<{ ok: boolean; error?: string }>>
  >
  let heure: number
  let projets: ProjetDeLaCarte[]
  let fils: Record<string, FilDeQuete>
  let demandes: { conversationId: string; titre: string; rang: number; statut: string }[]
  beforeEach(() => {
    heure = MAINTENANT
    demandes = [
      { conversationId: 'conv-0', titre: 'Imprimer les étiquettes', rang: 1, statut: 'prouve' }
    ]
    fils = {}
    projets = [carteDe(projet, { demandes })]
    demander = vi.fn(async () => reponse([brute('Une'), brute('Deux'), brute('Trois')]))
    lancer = vi.fn(async () => ({ ok: true }))
    situer = vi.fn(async () => '{"quetes":[],"neuves":[]}')
    bouges = []
    place = true
  })
  const service = (seule = true): QuetesProposees =>
    creerQuetesProposees({
      racine,
      lireLaCarte: async () => ({ projets }),
      demander,
      situer,
      prendrePlace: () => place,
      fils: {
        prets: Promise.resolve(),
        ouvrir: () => {
          const id = `conv-${Object.keys(fils).length + 1}`
          fils[id] = { occupe: true, question: false }
          return id
        },
        lancer,
        lire: (id) => fils[id],
        messages: () => [],
        dire: () => undefined,
        bouges: () => bouges.splice(0)
      },
      seule,
      maintenant: () => heure,
      procedure: () => 'LA MÉTHODE'
    })
  /** Le tour du fil se termine sur cette réponse. */
  const repondre = (fil: string, content: string, statut?: string, surplus = {}): void => {
    fils[fil] = {
      occupe: false,
      question: false,
      dernier: { role: 'assistant', content, status: 'completed' },
      ...surplus
    }
    if (statut) demandes.push({ conversationId: fil, titre: 'x', rang: demandes.length, statut })
    heure += 60_000
  }
  const FINI = 'Tout est fait.\n\nAUTOWIN_FIN_V1'

  it('ouvrir étudie le projet qui n’a rien, une seule fois, et garde le résultat', async () => {
    const quetes = service()
    await quetes.ouvrir()
    expect((await quetes.ouvrir())[0].etude).toBe('en-cours')
    await quetes.auRepos()
    const [vu] = await service().ouvrir()
    expect(vu).toMatchObject({ etude: 'faite', ideal: 'Le second du boucher', enchaine: false })
    expect(vu.quetes.map((q) => q.titre)).toEqual(['Une', 'Deux', 'Trois'])
    expect(demander).toHaveBeenCalledTimes(1)
    expect(demander.mock.calls[0][1]).toContain('LA MÉTHODE')
    expect(demander.mock.calls[0][1]).toContain('Imprimer les étiquettes')
    expect(lancer).not.toHaveBeenCalled()
  })

  it('range les quêtes dans l’ordre d’un projet, quel que soit celui du modèle', async () => {
    demander.mockResolvedValue(
      reponse([
        brute('Surprendre', { moment: 'depassement' }),
        brute('Peaufiner', { moment: 'finition' }),
        brute('Inconnu', { moment: 'zzz' }),
        brute('Éclaircir', { moment: 'eclaircir' }),
        brute('Construire')
      ])
    )
    const quetes = service(false)
    await quetes.etudier(projet)
    await quetes.auRepos()
    expect((await quetes.ouvrir())[0].quetes.map((q) => q.titre)).toEqual([
      'Éclaircir',
      'Construire',
      'Peaufiner',
      'Surprendre',
      'Inconnu'
    ])
  })

  it('une instance d’essai n’étudie rien sans clic', async () => {
    const quetes = service(false)
    expect((await quetes.ouvrir())[0].etude).toBe('jamais')
    await quetes.auRepos()
    expect(demander).not.toHaveBeenCalled()
  })

  it('une étude sans clic par jour, tous projets réunis', async () => {
    const autre = join(racine, 'autre')
    mkdirSync(autre)
    projets = [carteDe(projet), carteDe(autre)]
    const quetes = service()
    await quetes.ouvrir()
    await quetes.auRepos()
    await quetes.ouvrir()
    await quetes.auRepos()
    expect(demander).toHaveBeenCalledTimes(1)
    heure += JOUR
    await quetes.ouvrir()
    await quetes.auRepos()
    expect(demander.mock.calls.map(([d]) => d)).toEqual([projet, autre])
  })

  it('actualiser retire ce qui est dépassé, ajoute le neuf, et dit au modèle les choix passés', async () => {
    const quetes = service(false)
    await quetes.etudier(projet)
    await quetes.auRepos()
    const [vu] = await quetes.ouvrir()
    const id = (titre: string): string => vu.quetes.find((q) => q.titre === titre)!.id
    await quetes.lancer(projet, id('Une'))
    repondre('conv-1', FINI, 'prouve')
    await quetes.ecarter(projet, id('Deux'))
    demander.mockResolvedValueOnce(
      reponse([brute('Deux'), brute('Quatre')], { perimees: ['Trois'] })
    )
    await quetes.etudier(projet)
    await quetes.auRepos()
    const [apres] = await quetes.ouvrir()
    expect(apres.quetes.map((q) => q.titre)).toEqual(['Quatre'])
    expect(apres.finies).toBe(1)
    const consigne = demander.mock.calls[1][1]
    expect(consigne).toMatch(/PRISES[^\n]*\n- Une\n/u)
    expect(consigne).toMatch(/ÉCARTÉES[^\n]*\n- Deux\n/u)
    expect(consigne).toMatch(/ENCORE PROPOSÉES[^\n]*\n- Trois\n/u)
  })

  it('actualiser donne leur détail aux quêtes d’avant, sans toucher à leurs étapes, et il reste au redémarrage', async () => {
    const quetes = service(false)
    await quetes.etudier(projet)
    await quetes.auRepos()
    const detail = (quoi: string): object => ({ quoi, pourquoi: `P ${quoi}`, comment: `C ${quoi}` })
    demander.mockResolvedValue(
      reponse([], {
        precisees: [
          { titre: 'une', etapes: [detail('Montrer'), detail('comparer.')] },
          { titre: 'Deux', etapes: [detail('Réécrite par le modèle')] },
          { titre: 'Inconnue', etapes: [detail('Comparer')] }
        ]
      })
    )
    await quetes.etudier(projet)
    await quetes.auRepos()
    const [vu] = await service(false).ouvrir()
    expect(vu.quetes.map((q) => [q.titre, q.etapes, q.details])).toEqual([
      [
        'Une',
        ['Comparer', 'Montrer'],
        [
          { pourquoi: 'P comparer.', comment: 'C comparer.' },
          { pourquoi: 'P Montrer', comment: 'C Montrer' }
        ]
      ],
      ['Deux', ['Comparer', 'Montrer'], undefined],
      ['Trois', ['Comparer', 'Montrer'], undefined]
    ])
    expect(demander.mock.calls[1][1]).toMatch(/SANS DÉTAIL[^\n]*\n- Une — Comparer \| Montrer\n/u)
    await quetes.etudier(projet)
    await quetes.auRepos()
    expect(demander.mock.calls[2][1]).not.toContain('- Une — ')
    expect(demander.mock.calls[2][1]).toContain('- Deux — ')
  })

  it('un choix fait pendant l’étude n’est pas perdu', async () => {
    const quetes = service(false)
    await quetes.etudier(projet)
    await quetes.auRepos()
    const [vu] = await quetes.ouvrir()
    let finir: (texte: string) => void = () => undefined
    demander.mockImplementationOnce(() => new Promise((rendre) => (finir = rendre)))
    await quetes.etudier(projet)
    await vi.waitFor(() => expect(demander).toHaveBeenCalledTimes(2))
    await quetes.ecarter(projet, vu.quetes[0].id)
    finir(reponse([brute('Quatre')]))
    await quetes.auRepos()
    expect((await quetes.ouvrir())[0].quetes.map((q) => q.titre)).toEqual([
      'Deux',
      'Trois',
      'Quatre'
    ])
  })

  it('un échec garde les quêtes, se dit, et ne se repaie pas tout de suite', async () => {
    const quetes = service()
    demander.mockRejectedValue(new Error('quota'))
    await quetes.ouvrir()
    await quetes.auRepos()
    expect((await quetes.ouvrir())[0]).toMatchObject({ etude: 'echec', quetes: [] })
    await quetes.auRepos()
    expect(demander).toHaveBeenCalledTimes(1)
  })

  it('n’étudie que les projets vivants du poste', async () => {
    projets = [
      carteDe(projet, { derniereActivite: MAINTENANT - 40 * JOUR }),
      carteDe('Factures', { nature: 'categorie' }),
      carteDe(homedir()),
      carteDe(join(racine, 'disparu'))
    ]
    const quetes = service()
    expect(await quetes.ouvrir()).toEqual([])
    await expect(quetes.etudier(racine)).rejects.toThrow('inconnu')
    await expect(quetes.enchainer(racine, true)).rejects.toThrow('inconnu')
    expect(demander).not.toHaveBeenCalled()
  })

  it('un fichier illisible repart de zéro', async () => {
    writeFileSync(join(racine, FICHIER_DES_PROPOSITIONS), '{"x":')
    const quetes = service()
    await quetes.ouvrir()
    await quetes.auRepos()
    expect(readFileSync(join(racine, FICHIER_DES_PROPOSITIONS), 'utf8')).toContain('Une')
  })

  describe('lancer et enchaîner', () => {
    const etudie = async (...brutes: object[]): Promise<QuetesProposees> => {
      if (brutes.length) demander.mockResolvedValueOnce(reponse(brutes))
      const quetes = service(false)
      await quetes.etudier(projet)
      await quetes.auRepos()
      return quetes
    }
    const premiere = async (quetes: QuetesProposees): Promise<string | undefined> =>
      (await quetes.ouvrir())[0].quetes[0]?.suivi?.etat

    it('un double clic n’ouvre qu’un fil ; sans enchaînement, rien ne suit', async () => {
      const quetes = await etudie()
      const [{ quetes: vues }] = await quetes.ouvrir()
      await Promise.all([quetes.lancer(projet, vues[1].id), quetes.lancer(projet, vues[1].id)])
      await quetes.lancer(projet, vues[1].id)
      expect(lancer).toHaveBeenCalledTimes(1)
      expect(lancer.mock.calls[0][1]).toContain('Deux')
      const [vu] = await quetes.ouvrir()
      expect(vu.quetes[0]).toMatchObject({
        titre: 'Deux',
        suivi: { fil: 'conv-1', etat: 'en-cours' }
      })
      repondre('conv-1', FINI, 'prouve')
      expect((await quetes.ouvrir())[0]).toMatchObject({ finies: 1 })
      expect(lancer).toHaveBeenCalledTimes(1)
    })

    const EN_FILE = [brute('Une'), brute('Deux', { apres: ['Une'] })]
    const lancees = (): string[] => lancer.mock.calls.map(([, message]) => message.split('\n')[0])

    it('les quêtes indépendantes partent ensemble, les autres attendent la leur', async () => {
      const quetes = await etudie(
        brute('Une'),
        brute('Deux', { apres: ['une !', 'Inventée', 'Trois'] }),
        brute('Trois')
      )
      await quetes.enchainer(projet, true)
      expect(lancees()).toEqual(['Une', 'Trois'])
      // Celle qui attend l'utilisateur ne retient que celles qui ont besoin d'elle.
      repondre('conv-2', 'Laquelle ?', 'prouve', { question: true })
      repondre('conv-1', FINI, 'prouve')
      await quetes.avancer()
      expect(lancees()).toEqual(['Une', 'Trois', 'Deux'])
    })

    it('poste plein : une seule avance, et les autres partent dès qu’il y a de la place', async () => {
      const quetes = await etudie()
      place = false
      await quetes.enchainer(projet, true)
      await quetes.avancer()
      expect(lancees()).toEqual(['Une'])
      place = true
      await quetes.avancer()
      expect(lancees()).toEqual(['Une', 'Deux', 'Trois'])
    })

    it('une décision sur le projet retient toute la suite', async () => {
      const quetes = await etudie(brute('Décider', { moment: 'eclaircir' }), brute('Une'))
      await quetes.enchainer(projet, true)
      repondre('conv-1', 'Pour qui ?', undefined, { question: true })
      await quetes.avancer()
      expect(lancees()).toEqual(['Décider'])
      repondre('conv-1', FINI)
      await quetes.avancer()
      expect(lancees()).toEqual(['Décider', 'Une'])
    })

    it('la suivante part quand celle dont elle a besoin est finie ET contrôlée', async () => {
      const quetes = await etudie(...EN_FILE)
      await quetes.enchainer(projet, true)
      expect(lancer).toHaveBeenCalledTimes(1)
      await quetes.avancer()
      expect(lancer).toHaveBeenCalledTimes(1)
      repondre('conv-1', FINI, 'sans-preuve')
      await quetes.avancer()
      // Dite finie sans contrôle : le même fil est relancé pour le prouver.
      expect(lancer).toHaveBeenCalledTimes(2)
      expect(lancer.mock.calls[1][0]).toBe('conv-1')
      expect(lancer.mock.calls[1][1]).toContain('aucun contrôle')
      repondre('conv-1', FINI, 'prouve')
      await quetes.avancer()
      expect(lancer.mock.calls[2][0]).toBe('conv-2')
      expect(lancer.mock.calls[2][1]).toContain('Deux')
    })

    it('une quête inachevée est relancée trois fois, puis attend l’utilisateur', async () => {
      const quetes = await etudie(...EN_FILE)
      await quetes.enchainer(projet, true)
      for (let i = 0; i < 6; i++) {
        repondre('conv-1', 'J’en suis à la moitié.', 'prouve')
        await quetes.avancer()
      }
      expect(lancer).toHaveBeenCalledTimes(4)
      expect(Object.keys(fils)).toEqual(['conv-1'])
      expect(await premiere(quetes)).toBe('bloquee')
      // L'utilisateur tranche : le chemin repart.
      const [vu] = await quetes.ouvrir()
      await quetes.ecarter(projet, vu.quetes[0].id)
      expect(lancer.mock.calls[4][0]).toBe('conv-2')
    })

    it.each([
      ['une question', FINI, { question: true }],
      [
        'un tour arrêté',
        'Je fais',
        { dernier: { role: 'assistant', content: '', status: 'cancelled' } }
      ]
    ])('%s n’est jamais relancée à la place de l’utilisateur', async (_nom, texte, surplus) => {
      const quetes = await etudie(...EN_FILE)
      await quetes.enchainer(projet, true)
      repondre('conv-1', texte, 'prouve', surplus)
      await quetes.avancer()
      expect(lancer).toHaveBeenCalledTimes(1)
      expect(await premiere(quetes)).toBe('a-toi')
    })

    it('un départ refusé se voit et n’ouvre pas fil sur fil', async () => {
      const quetes = await etudie(...EN_FILE)
      lancer.mockResolvedValue({ ok: false, error: 'quota' })
      fils = {}
      await quetes.enchainer(projet, true)
      await quetes.avancer()
      expect(lancer).toHaveBeenCalledTimes(1)
      expect((await quetes.ouvrir())[0].quetes[0].titre).toBe('Une')
    })

    it('un fil supprimé écarte sa quête', async () => {
      const quetes = await etudie()
      const [vu] = await quetes.ouvrir()
      await quetes.lancer(projet, vu.quetes[0].id)
      delete fils['conv-1']
      expect((await quetes.ouvrir())[0].quetes.map((q) => q.titre)).toEqual(['Deux', 'Trois'])
    })

    it('au bout du chemin, il réétudie une fois, puis s’éteint sans lancer les idées en plus', async () => {
      const quetes = await etudie(brute('Une'), brute('Rêver', { moment: 'depassement' }))
      await quetes.enchainer(projet, true)
      repondre('conv-1', FINI, 'prouve')
      await quetes.avancer()
      await quetes.auRepos()
      // L'étude vient d'avoir lieu : elle attend.
      expect(demander).toHaveBeenCalledTimes(1)
      heure += 5 * 60 * 60 * 1000
      demander.mockResolvedValueOnce(reponse([]))
      await quetes.avancer()
      await quetes.auRepos()
      expect(demander).toHaveBeenCalledTimes(2)
      await quetes.avancer()
      const [vu] = await quetes.ouvrir()
      expect(vu).toMatchObject({ abouti: true, enchaine: false })
      expect(vu.quetes.map((q) => q.titre)).toEqual(['Rêver'])
      expect(lancer).toHaveBeenCalledTimes(1)
    })
  })

  describe('le chemin suit les messages ordinaires', () => {
    const dire = (texte: string, ts: number, fil = 'conv-7'): void => {
      fils[fil] = { occupe: true, question: false, demande: { ts, texte } }
      demandes.push({
        conversationId: fil,
        titre: texte,
        rang: demandes.length,
        statut: 'en-cours'
      })
      bouges.push(fil)
    }
    const repondu = (statut: string, content = 'Fait.', fil = 'conv-7'): void => {
      fils[fil] = {
        ...fils[fil],
        occupe: false,
        dernier: { role: 'assistant', content, status: 'completed' }
      }
      demandes.filter((d) => d.conversationId === fil).at(-1)!.statut = statut
      bouges.push(fil)
    }
    const dit = (quetes: object[], neuves: object[] = []): string =>
      JSON.stringify({ quetes, neuves })
    const prepare = async (): Promise<{ quetes: QuetesProposees; id: (t: string) => string }> => {
      const quetes = service(false)
      await quetes.etudier(projet)
      await quetes.auRepos()
      const [vu] = await quetes.ouvrir()
      return { quetes, id: (titre) => vu.quetes.find((q) => q.titre === titre)!.id }
    }
    const vues = async (quetes: QuetesProposees): Promise<[string, string | undefined][]> =>
      (await quetes.ouvrir())[0].quetes.map((q) => [q.titre, q.suivi?.etat])
    const neuve = (titre: string, extrait: string): object => ({
      titre,
      moment: 'coeur',
      pourquoi: 'Il le veut.',
      etapes: ['Faire', 'Contrôler'],
      effort: 'court',
      extrait
    })

    it('un travail demandé dans un fil prend la quête, puis la finit une fois contrôlé', async () => {
      const { quetes, id } = await prepare()
      situer.mockResolvedValueOnce(dit([{ id: id('Deux'), effet: 'commencee' }]))
      dire('Fais donc la deuxième chose', 1)
      await quetes.observer()
      expect((await vues(quetes))[0]).toEqual(['Deux', 'en-cours'])
      expect((await quetes.ouvrir())[0].quetes[0].suivi?.fil).toBe('conv-7')
      // Le même message, encore en cours : rien à repayer.
      bouges.push('conv-7')
      await quetes.observer()
      expect(situer).toHaveBeenCalledTimes(1)
      situer.mockResolvedValueOnce(dit([{ id: id('Deux'), effet: 'finie' }]))
      repondu('prouve')
      await quetes.observer()
      expect((await quetes.ouvrir())[0].finies).toBe(1)
      expect(situer).toHaveBeenCalledTimes(2)
      expect(lancer).not.toHaveBeenCalled()
    })

    it('dite finie sans contrôle, elle attend l’utilisateur, et l’enchaînement ne la relance pas', async () => {
      const { quetes, id } = await prepare()
      situer.mockResolvedValue(dit([{ id: id('Une'), effet: 'finie' }]))
      dire('Fais donc la première chose', 1)
      await quetes.observer()
      expect((await vues(quetes))[0]).toEqual(['Une', 'en-cours'])
      repondu('sans-preuve')
      await quetes.observer()
      expect((await vues(quetes))[0]).toEqual(['Une', 'a-toi'])
      const lancees = (): string[] => lancer.mock.calls.map(([, m]) => m.split('\n')[0])
      await quetes.enchainer(projet, true)
      await quetes.avancer()
      expect(lancees()).toEqual(['Deux', 'Trois'])
      delete fils['conv-7']
      await quetes.avancer()
      // Son fil supprimé, elle redevient à prendre : l'enchaînement la lance dans un fil à elle.
      expect(lancees()).toEqual(['Deux', 'Trois', 'Une'])
    })

    it('un souhait devient une quête, avec ses mots ; une idée du modèle, non', async () => {
      const { quetes } = await prepare()
      dire('Répare le total. Plus tard je voudrais  imprimer les étiquettes des bacs', 1)
      await quetes.observer()
      situer.mockResolvedValueOnce(
        dit(
          [],
          [
            neuve('Imprimer les bacs', 'je voudrais imprimer les étiquettes'),
            neuve('Ajouter un tableau de bord', 'un tableau de bord')
          ]
        )
      )
      repondu('prouve')
      await quetes.observer()
      const [vu] = await quetes.ouvrir()
      expect(vu.quetes.map((q) => q.titre)).toEqual(['Une', 'Deux', 'Trois', 'Imprimer les bacs'])
      expect(vu.quetes[3].demande).toEqual({
        fil: 'conv-7',
        extrait: 'je voudrais imprimer les étiquettes'
      })
    })

    it('retire ou change une quête seulement quand ses mots le disent', async () => {
      const { quetes, id } = await prepare()
      situer.mockResolvedValueOnce(
        dit([
          { id: id('Une'), effet: 'inutile', extrait: 'laisse tomber la première' },
          {
            id: id('Deux'),
            effet: 'changee',
            titre: 'Deux en mieux',
            extrait: 'je préfère en mieux'
          },
          { id: id('Trois'), effet: 'inutile', extrait: 'et la troisième non plus' }
        ])
      )
      dire('Laisse tomber la première, et pour la deuxième je préfère en mieux.', 1)
      await quetes.observer()
      expect((await vues(quetes)).map(([titre]) => titre)).toEqual(['Deux en mieux', 'Trois'])
    })

    it('un projet sans aucune quête en gagne une dès qu’on en parle', async () => {
      const quetes = service(false)
      dire('Je veux un carnet de cave partagé', 1)
      await quetes.observer()
      expect(situer).not.toHaveBeenCalled()
      situer.mockResolvedValueOnce(dit([], [neuve('Éclaircir le carnet', 'un carnet de cave')]))
      repondu('sans-preuve')
      await quetes.observer()
      expect(await vues(quetes)).toEqual([['Éclaircir le carnet', undefined]])
    })

    it.each(['[Reprise automatique] Envoi refusé', 'go'])('« %s » ne coûte rien', async (texte) => {
      const { quetes } = await prepare()
      dire(texte, 1)
      await quetes.observer()
      repondu('prouve')
      await quetes.observer()
      expect(situer).not.toHaveBeenCalled()
    })

    it('une panne ne change rien, ne se repaie pas, et rend la quête à l’utilisateur', async () => {
      const { quetes, id } = await prepare()
      situer.mockResolvedValueOnce(dit([{ id: id('Une'), effet: 'commencee' }]))
      dire('Fais donc la première chose', 1)
      await quetes.observer()
      situer.mockRejectedValueOnce(new Error('quota'))
      repondu('prouve')
      await quetes.observer()
      await quetes.observer()
      expect(situer).toHaveBeenCalledTimes(2)
      expect((await vues(quetes))[0]).toEqual(['Une', 'a-toi'])
    })

    it('attend que la demande soit rangée avant de la juger', async () => {
      const { quetes } = await prepare()
      dire('Fais donc la première chose', 1)
      await quetes.observer()
      repondu('en-cours')
      await quetes.observer()
      expect(situer).toHaveBeenCalledTimes(1)
      demandes.at(-1)!.statut = 'prouve'
      await quetes.observer()
      expect(situer).toHaveBeenCalledTimes(2)
      expect(situer.mock.calls[1][1]).toContain('Un contrôle a réussi')
    })
  })

  it('la méthode vient de la skill du kit', () => {
    expect(skillInstruction('quetes')).toContain('Situe-le sur le chemin')
  })
})
