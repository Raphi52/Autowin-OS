import {
  appendFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import {
  comptesVides,
  type DemandeDeLaCarte,
  type StatutDemande
} from '../../shared/carte-des-besoins'
import { creerLeTourDuChat } from '../ipc/chat-tour'
import {
  DETAIL_MAX,
  FICHIER_DES_ECARTS,
  creerMesureDesEcarts,
  mesurerLesEcarts
} from './ecarts-des-fiches'
import {
  DOSSIER_DES_FICHES,
  INDEX_DES_FICHES,
  creerFichesDeDemande,
  ficheNeuve,
  type LigneDeFiche
} from './fiches-de-demande'

const dossiers: string[] = []
afterEach(() => {
  for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
})

function demande(
  messageId: string | undefined,
  statut: StatutDemande,
  debut: number | null = 100,
  extra: Partial<DemandeDeLaCarte> = {}
): DemandeDeLaCarte {
  return {
    conversationId: 'conv-1',
    conversationTitre: 'fil',
    rang: 0,
    titre: `Demande ${messageId ?? '?'}`,
    statut,
    constat: `constat ${statut}`,
    ...(messageId ? { messageId } : {}),
    ...(debut === null ? {} : { debut }),
    ...extra
  }
}

function ligne(messageId: string, etat: StatutDemande, extra: Partial<LigneDeFiche> = {}) {
  return {
    v: 1,
    ts: 200,
    fiche: 'conv-1/a/RUN.md',
    conversationId: 'conv-1',
    messageId,
    demandeLe: 100,
    role: 'besoin',
    classement: 'declare',
    etat,
    constat: `constat ${etat}`,
    ...extra
  } satisfies LigneDeFiche
}

const mesurer = (demandes: DemandeDeLaCarte[], lignes: LigneDeFiche[]) =>
  mesurerLesEcarts({ demandes, lignes, calculeA: 999 })

describe('mesurerLesEcarts', () => {
  it('compte l’accord quand fiche et Board disent la même chose', () => {
    expect(mesurer([demande('m1', 'prouve')], [ligne('m1', 'prouve')])).toMatchObject({
      depuis: 100,
      calculeA: 999,
      demandesComparees: 1,
      enAccord: 1,
      ecartsDEtat: { total: 0, detail: [] },
      sansFiche: { total: 0, detail: [] },
      lignesSansDemande: 0
    })
  })

  it('nomme un écart d’état, avec les deux versions', () => {
    const bilan = mesurer([demande('m1', 'refuse')], [ligne('m1', 'prouve')])

    expect(bilan.enAccord).toBe(0)
    expect(bilan.ecartsDEtat).toEqual({
      total: 1,
      detail: [
        {
          conversationId: 'conv-1',
          messageId: 'm1',
          titre: 'Demande m1',
          fiche: 'conv-1/a/RUN.md',
          etatDeLaFiche: 'prouve',
          constatDeLaFiche: 'constat prouve',
          etatDuBoard: 'refuse',
          constatDuBoard: 'constat refuse'
        }
      ]
    })
  })

  it('nomme une demande sans fiche, avec ce que l’agent en avait dit', () => {
    const bilan = mesurer(
      [
        demande('m1', 'prouve'),
        demande('m2', 'sans-preuve', 150),
        demande('m3', 'refuse', 150, { besoin: { nature: 'nouveau' } })
      ],
      [ligne('m1', 'prouve')]
    )

    expect(bilan.sansFiche.total).toBe(2)
    expect(bilan.sansFiche.detail.map((d) => [d.messageId, d.nature])).toEqual([
      ['m2', 'sans-ligne'],
      ['m3', 'nouveau']
    ])
  })

  it('une question déclarée n’est pas un écart', () => {
    const bilan = mesurer(
      [demande('m1', 'prouve'), demande('m2', 'sans-preuve', 150, { besoin: { nature: 'aucun' } })],
      [ligne('m1', 'prouve')]
    )

    expect(bilan.questions).toBe(1)
    expect(bilan.sansFiche.total).toBe(0)
  })

  it('un tour en cours n’est ni un accord ni un écart, avec ou sans fiche', () => {
    const bilan = mesurer(
      [demande('m1', 'en-cours'), demande('m2', 'en-cours', 150)],
      [ligne('m1', 'prouve')]
    )

    expect(bilan).toMatchObject({
      demandesComparees: 2,
      enCours: 2,
      enAccord: 0,
      ecartsDEtat: { total: 0 },
      sansFiche: { total: 0 }
    })
  })

  it('ignore ce qui précède la première fiche : ces demandes n’ont jamais pu en avoir', () => {
    const bilan = mesurer(
      [demande('vieille', 'sans-preuve', 50), demande(undefined, 'sans-preuve', null)],
      [ligne('m1', 'prouve')]
    )

    expect(bilan.demandesComparees).toBe(0)
    expect(bilan.sansFiche.total).toBe(0)
  })

  it('une fiche dont la demande a une date inconnue reste comparée', () => {
    expect(mesurer([demande('m1', 'prouve', null)], [ligne('m1', 'prouve')]).enAccord).toBe(1)
  })

  it('compte une fiche dont le message a quitté le Board', () => {
    expect(mesurer([], [ligne('m1', 'prouve')]).lignesSansDemande).toBe(1)
  })

  it('compte ce qui sépare le rangement par fil du rangement par tâche', () => {
    const bilan = mesurer(
      [],
      [
        ligne('m1', 'prouve'),
        ligne('m2', 'prouve', { fiche: 'conv-1/b/RUN.md' }),
        ligne('m3', 'prouve', { conversationId: 'conv-2', role: 'suite', classement: 'deduit' })
      ]
    )

    expect(bilan).toMatchObject({
      fiches: 2,
      suites: 1,
      classementsDeduits: 1,
      filsAPlusieursFiches: 1,
      fichesAPlusieursFils: 1
    })
  })

  it('une demande recopiée dans une branche est en accord, sans compter comme suite ni déduite', () => {
    const bilan = mesurer(
      [demande('c1', 'prouve', 100, { conversationId: 'conv-2' })],
      [
        ligne('m1', 'prouve', { classement: 'deduit' }),
        ligne('c1', 'prouve', { conversationId: 'conv-2', role: 'copie', classement: 'deduit' })
      ]
    )

    expect(bilan).toMatchObject({ enAccord: 1, sansFiche: { total: 0 } })
    expect(bilan).toMatchObject({ fiches: 1, suites: 0, classementsDeduits: 1 })
  })

  it('coupe le détail, jamais les totaux', () => {
    const nombre = DETAIL_MAX + 7
    const bilan = mesurer(
      Array.from({ length: nombre }, (_, i) => demande(`m${i}`, 'refuse')),
      Array.from({ length: nombre }, (_, i) => ligne(`m${i}`, 'prouve'))
    )

    expect(bilan.ecartsDEtat.total).toBe(nombre)
    expect(bilan.ecartsDEtat.detail).toHaveLength(DETAIL_MAX)
  })

  it('sans aucune fiche, rien n’est comparé', () => {
    expect(mesurer([demande('m1', 'prouve')], [])).toMatchObject({
      depuis: null,
      demandesComparees: 0
    })
  })
})

describe('creerMesureDesEcarts', () => {
  function avecFiches(demandes: DemandeDeLaCarte[], initiales: LigneDeFiche[]) {
    const racine = mkdtempSync(join(tmpdir(), 'aos-rattrapage-'))
    dossiers.push(racine)
    const dossier = join(racine, DOSSIER_DES_FICHES)
    const index = join(dossier, INDEX_DES_FICHES)
    mkdirSync(dossier)
    function ecrireFiche(l: LigneDeFiche) {
      const chemin = join(dossier, l.fiche)
      mkdirSync(dirname(chemin), { recursive: true })
      const contenu = ficheNeuve({
        ...l,
        texte: `Besoin initial ${l.messageId}`,
        quand: l.ts
      })
      writeFileSync(chemin, contenu)
      return contenu
    }
    for (const l of initiales) ecrireFiche(l)
    writeFileSync(index, initiales.map((l) => JSON.stringify(l) + '\n').join(''))
    const fiches = creerFichesDeDemande({ racine, maintenant: () => 900 })
    const mesure = creerMesureDesEcarts({
      racine,
      lireLaCarte: async () => ({
        projets: [
          {
            cle: 'test',
            libelle: 'Test',
            nature: 'divers',
            conversations: 1,
            demandes,
            comptes: comptesVides(),
            runsBloques: [],
            derniereActivite: 900
          }
        ]
      }),
      lireLignes: fiches.lignes,
      resynchroniser: fiches.resynchroniser
    })
    return { racine, dossier, index, mesure, ecrireFiche }
  }

  // fix-ok: la mesure s'arrêtait sans écart d'état, même avec plus d'absences que de places dans le détail.
  it('rattrape les suites prouvées au-delà du détail et les lots sans ligne, une seule fois', async () => {
    const parent = ligne('parent', 'prouve')
    const suites = Array.from({ length: DETAIL_MAX + 1 }, (_, i) =>
      demande(`suite-${i}`, 'prouve', 110 + i, { besoin: { nature: 'suite' } })
    )
    const { racine, dossier, index, mesure } = avecFiches(
      [
        ...suites,
        demande('externe', 'prouve', 105, {
          conversationId: 'conv-3',
          besoin: { nature: 'suite', de: 'conv-1' }
        }),
        demande('lot', 'refuse', 100, { conversationId: 'conv-2', texte: 'Lot complet\nDétail' }),
        demande('parent', 'prouve'),
        demande('trop-tot', 'prouve', 99),
        demande('sans-date', 'prouve', null),
        demande('question', 'prouve', 100, { besoin: { nature: 'aucun' } }),
        demande('attendre', 'en-cours', 101)
      ],
      [parent]
    )
    const origine = join(dossier, parent.fiche)
    const avant = readFileSync(origine, 'utf8')
    const bilan = await mesure.mesurer()
    expect(bilan).toMatchObject({
      depuis: 100,
      sansFiche: { total: 0 },
      enAccord: suites.length + 3,
      enCours: 1,
      questions: 1,
      suites: suites.length + 1,
      fiches: 2
    })
    expect(JSON.parse(readFileSync(join(dossier, FICHIER_DES_ECARTS), 'utf8'))).toEqual(bilan)
    const relues = await creerFichesDeDemande({ racine }).lignes()
    expect(relues).toHaveLength(suites.length + 3)
    const lot = relues.find((l) => l.messageId === 'lot')
    expect(lot).toMatchObject({
      role: 'besoin',
      classement: 'deduit',
      etat: 'refuse',
      demandeLe: 100
    })
    expect(readFileSync(join(dossier, lot!.fiche), 'utf8')).toContain('Lot complet\nDétail')
    expect(relues.filter((l) => l.role === 'suite').every((l) => l.fiche === parent.fiche)).toBe(
      true
    )
    const uneFois = readFileSync(index, 'utf8')
    expect(uneFois.trim().split('\n')).toHaveLength(relues.length)
    await mesure.mesurer()
    expect(readFileSync(index, 'utf8')).toBe(uneFois)
    expect(readFileSync(origine, 'utf8')).toBe(avant)
  })

  it('retrouve la bonne fiche à la date de la suite, sans détourner les suites suivantes', async () => {
    const ancienne = ligne('avant', 'prouve')
    const recente = ligne('apres', 'prouve', { demandeLe: 300, fiche: 'conv-1/b/RUN.md' })
    const { racine, mesure } = avecFiches(
      [
        demande('suite', 'prouve', 200, { besoin: { nature: 'suite' } }),
        demande('avant', 'prouve'),
        demande('apres', 'prouve', 300)
      ],
      [ancienne, recente]
    )
    await mesure.mesurer()
    const fiches = creerFichesDeDemande({ racine })
    expect((await fiches.lignes()).find((l) => l.messageId === 'suite')?.fiche).toBe(ancienne.fiche)
    const suivante = await fiches.noterTour({
      evenement: {
        conversationId: 'conv-1',
        messageId: 'suite2',
        demandeur: null,
        besoin: { nature: 'suite' }
      },
      conversation: {
        id: 'conv-1',
        title: 'Fil',
        messages: [{ role: 'user', messageId: 'suite2', ts: 400, content: 'Encore une suite' }]
      }
    })
    expect(suivante?.fiche).toBe(recente.fiche)
  })

  it('rattache une fiche écrite avant une coupure de l’index, puis sa suite, sans réécriture', async () => {
    const { racine, dossier, index, mesure, ecrireFiche } = avecFiches(
      [
        demande('suite', 'prouve', 210, { besoin: { nature: 'suite' } }),
        demande('perdue', 'prouve', 200, { besoin: { nature: 'nouveau' } })
      ],
      [ligne('origine', 'prouve')]
    )
    const perdue = ligne('perdue', 'prouve', { fiche: 'conv-1/perdue/RUN.md' })
    const texte = ecrireFiche(perdue)
    appendFileSync(index, '{"v":1,"messageId":"per')
    await mesure.mesurer()
    expect((await creerFichesDeDemande({ racine }).lignes()).slice(1)).toMatchObject([
      { messageId: 'perdue', fiche: perdue.fiche, role: 'besoin' },
      { messageId: 'suite', fiche: perdue.fiche, role: 'suite' }
    ])
    expect(readdirSync(join(dossier, 'conv-1'))).toHaveLength(2)
    expect(readFileSync(join(dossier, perdue.fiche), 'utf8')).toBe(texte)
  })

  it('ne modifie pas une fiche existante pour une réponse reclassée comme question', async () => {
    const parent = ligne('parent', 'prouve')
    const { dossier, index, mesure } = avecFiches(
      [demande('parent', 'sans-preuve', 100, { besoin: { nature: 'aucun' } })],
      [parent]
    )
    const avant = readFileSync(join(dossier, parent.fiche), 'utf8')
    const bilan = await mesure.mesurer()
    expect(bilan.questions).toBe(1)
    expect(readFileSync(join(dossier, parent.fiche), 'utf8')).toBe(avant)
    expect(readFileSync(index, 'utf8').trim()).toBe(JSON.stringify(parent))
  })

  it('sans date de départ, ne remonte pas dans l’historique ; sans identifiant, garde l’écart visible', async () => {
    const vide = avecFiches([demande('ancienne', 'prouve')], [])
    expect((await vide.mesure.mesurer()).depuis).toBeNull()
    expect(readFileSync(vide.index, 'utf8')).toBe('')
    const incomplet = avecFiches([demande(undefined, 'prouve')], [ligne('m1', 'prouve')])
    expect((await incomplet.mesure.mesurer()).sansFiche.total).toBe(1)
  })

  it('une clôture de lot sans passage par le journal déclenche la mesure', async () => {
    const planifier = vi.fn()
    const { observateurDesPlans } = creerLeTourDuChat(
      { os: {} } as never,
      {
        suiviDesPlans: {},
        mesureDesEcarts: { planifier },
        boardDuPoste: { recopierLeBoard: vi.fn() }
      } as never
    )
    await observateurDesPlans('conv-1', { ok: false, repris: true })
    expect(planifier).toHaveBeenCalledOnce()
  })

  function banc(lireLaCarte?: () => Promise<{ projets: never[] }>) {
    const racine = mkdtempSync(join(tmpdir(), 'aos-ecarts-'))
    dossiers.push(racine)
    const attentes: (() => void)[] = []
    const lire = vi.fn(lireLaCarte ?? (async () => ({ projets: [] })))
    const mesure = creerMesureDesEcarts({
      racine,
      lireLaCarte: lire,
      lireLignes: async () => [ligne('m1', 'prouve')],
      maintenant: () => 7,
      attendre: (fn) => attentes.push(fn)
    })
    return { racine, attentes, lire, mesure }
  }

  it('écrit le bilan complet dans demandes/ecarts.json', async () => {
    const { racine, mesure } = banc()

    await mesure.mesurer()

    const bilan = JSON.parse(
      readFileSync(join(racine, DOSSIER_DES_FICHES, FICHIER_DES_ECARTS), 'utf8')
    ) as { calculeA: number; lignesSansDemande: number }
    expect(bilan).toMatchObject({ calculeA: 7, lignesSansDemande: 1 })
  })

  it('un écart d’état que la fiche suit après coup : la mesure suivante n’en compte plus', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'aos-ecarts-'))
    dossiers.push(racine)
    // Le cas relevé le 08/11 : la fiche dit « refusé », le Board « prouvé », pour la même demande.
    let lignes = [ligne('message-conv-1705-6', 'refuse', { conversationId: 'conv-1705' })]
    const resynchronises: number[] = []
    const mesure = creerMesureDesEcarts({
      racine,
      lireLaCarte: async () => ({
        projets: [
          {
            demandes: [
              demande('message-conv-1705-6', 'prouve', 100, { conversationId: 'conv-1705' })
            ]
          }
        ] as never
      }),
      lireLignes: async () => lignes,
      maintenant: () => 7,
      resynchroniser: async (ecarts) => {
        resynchronises.push(ecarts.length)
        lignes = lignes.map((l) => ({ ...l, etat: 'prouve' as const }))
        return ecarts.length
      }
    })

    await mesure.mesurer()

    expect(resynchronises).toEqual([1])
    const bilan = JSON.parse(
      readFileSync(join(racine, DOSSIER_DES_FICHES, FICHIER_DES_ECARTS), 'utf8')
    ) as { ecartsDEtat: { total: number }; enAccord: number }
    expect(bilan).toMatchObject({ ecartsDEtat: { total: 0 }, enAccord: 1 })
  })

  it('une rafale de fins de tour ne coûte qu’une mesure, et la suivante repart', async () => {
    const { attentes, lire, mesure } = banc()

    mesure.planifier()
    mesure.planifier()
    mesure.planifier()
    expect(attentes).toHaveLength(1)
    expect(lire).not.toHaveBeenCalled()

    attentes[0]()
    await attendreQue(() => lire.mock.calls.length === 1)
    mesure.planifier()
    expect(attentes).toHaveLength(2)
  })

  it('une mesure en échec ne remonte jamais vers le tour', async () => {
    const avertir = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const { attentes, mesure } = banc(async () => {
      throw new Error('carte illisible')
    })

    mesure.planifier()
    attentes[0]()

    await attendreQue(() => avertir.mock.calls.some(([dit]) => String(dit).startsWith('[fiches]')))
    expect(avertir).toHaveBeenCalledWith(
      '[fiches] mesure des écarts impossible :',
      'carte illisible'
    )
    avertir.mockRestore()
  })
})
