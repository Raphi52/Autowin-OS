import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import {
  FORMAT_DES_FILS,
  MESSAGES_PAR_FIL_MAX,
  TAILLE_MAX_D_UN_FIL,
  filLisible,
  indexLisible,
  type LotDuFilPartage,
  type ModeleDuFilPartage,
  type ProjetDuFilPartage,
  type QuotaDuPoste,
  type ReglagesDuPoste
} from '../../shared/fils-partages'
import type { ModelQuotaSnapshot } from '../../shared/model-quotas'
import { creerDossierDuBoard, FICHIER_DU_REGLAGE } from './board-dossier'
import {
  copierUnFilDeCollegue,
  creerLecteurDesFilsCollegues,
  creerPartageDesFils,
  type CopieDUnFilDeCollegue,
  filAPartager,
  messagesPartages,
  quotaDuReleve,
  reglagesDuPostePartages,
  type MessageDuMagasin,
  type ReglageDesFils,
  type ResumeDUnFilAPartager
} from './fils-partages'

const temporaires: string[] = []
afterEach(() => {
  for (const d of temporaires.splice(0)) rmSync(d, { recursive: true, force: true })
})
const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'fils-partages-'))
  temporaires.push(d)
  return d
}

/** Tous les fichiers sous `racine`, en chemins relatifs séparés par `/`. */
function fichiers(racine: string): string[] {
  const sortie: string[] = []
  const parcourir = (d: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const chemin = join(d, e.name)
      if (e.isDirectory()) parcourir(chemin)
      else sortie.push(relative(racine, chemin).replace(/\\/g, '/'))
    }
  }
  parcourir(racine)
  return sortie.sort()
}

const JOUR = 86_400_000
const MAINTENANT = Date.parse('2026-12-10T12:00:00.000Z')

interface FauxFil extends ResumeDUnFilAPartager {
  projet: string
  messages: MessageDuMagasin[]
}

function fauxFil(id: string, projet: string, extra: Partial<FauxFil> = {}): FauxFil {
  return {
    id,
    title: `Fil ${id}`,
    updatedAt: MAINTENANT - 3_600_000,
    projet,
    messages: [
      {
        messageId: `${id}-u1`,
        role: 'user',
        content: 'Corrige le bouton',
        ts: MAINTENANT - 7_200_000
      },
      {
        messageId: `${id}-a1`,
        role: 'assistant',
        content: '[a exécuté Bash]',
        ts: MAINTENANT - 7_100_000,
        parts: [
          { kind: 'text', text: 'Je regarde le bouton.' },
          {
            kind: 'action',
            name: 'Bash',
            args: { command: 'cat secret' },
            ok: true,
            data: 'SORTIE-D-OUTIL'
          },
          { kind: 'text', text: 'C’est corrigé.' }
        ]
      }
    ],
    ...extra
  }
}

/** Un faux magasin des conversations : la liste sans messages, un fil entier à la demande. */
function magasin(fils: FauxFil[]): {
  source: { listResumes: () => FauxFil[]; get: (id: string) => FauxFil | undefined }
  lus: string[]
} {
  const lus: string[] = []
  return {
    lus,
    source: {
      listResumes: () => fils,
      get: (id) => {
        lus.push(id)
        return fils.find((f) => f.id === id)
      }
    }
  }
}

const projetDuFil = (f: FauxFil): ProjetDuFilPartage => ({ cle: f.projet, libelle: f.projet })

/** Deux faux postes : `moi` (qui écrit) et `bob` (un collègue qui a déjà écrit ses fichiers). */
function deuxPostes(): { partage: string; bob: string } {
  const partage = temp()
  const bob = join(partage, 'bob')
  mkdirSync(join(bob, 'fils'), { recursive: true })
  writeFileSync(join(bob, 'board.json'), '{"format":"autowin-board/1"}')
  writeFileSync(
    join(bob, 'fils', 'index.json'),
    JSON.stringify({
      format: FORMAT_DES_FILS,
      poste: { compte: 'bob', nom: 'Bob' },
      enregistreA: '2026-12-10T08:00:00.000Z',
      fils: [
        {
          conversationId: 'conv-b1',
          titre: 'Le fil de Bob',
          projet: { cle: 'P1', libelle: 'P1' },
          derniereActivite: '2026-12-10T08:00:00.000Z',
          nbMessages: 1
        },
        // Piégé : un id qui sortirait du dossier, écarté à la relecture.
        {
          conversationId: '..\\moi\\fils\\conv-1',
          titre: 'piège',
          projet: { cle: 'P1', libelle: 'P1' },
          derniereActivite: '2026-12-10T08:00:00.000Z',
          nbMessages: 1
        }
      ]
    })
  )
  writeFileSync(
    join(bob, 'fils', 'conv-b1.json'),
    JSON.stringify({
      format: FORMAT_DES_FILS,
      conversationId: 'conv-b1',
      titre: 'Le fil de Bob',
      projet: { cle: 'P1', libelle: 'P1' },
      // Le compte écrit dans le fichier ne prouve rien : le dossier dit d'où il vient.
      poste: { compte: 'moi', nom: 'Bob' },
      enregistreA: '2026-12-10T08:00:00.000Z',
      messages: [
        { id: 'b1', role: 'user', texte: 'Bonjour', date: '2026-12-10T08:00:00.000Z' },
        { id: '../x', role: 'user', texte: 'piège', date: '2026-12-10T08:00:00.000Z' }
      ]
    })
  )
  return { partage, bob }
}

function partageDe(
  fils: FauxFil[],
  reglage: Partial<ReglageDesFils> & { dossier: string | null },
  options: {
    maintenant?: () => number
    ecrits?: string[]
    ecrire?: (f: string, c: string) => Promise<void>
    quota?: () => QuotaDuPoste | undefined
    lotDuFil?: (id: string) => LotDuFilPartage | undefined
    reglageDuFil?: (fil: FauxFil) => { modele?: ModeleDuFilPartage; compte?: string } | undefined
    reglagesDuPoste?: () => ReglagesDuPoste
  } = {}
): { partage: ReturnType<typeof creerPartageDesFils<FauxFil>>; lus: string[]; r: ReglageDesFils } {
  const { source, lus } = magasin(fils)
  const r: ReglageDesFils = {
    projets: null,
    partager: true,
    poste: { compte: 'moi', nom: 'Moi' },
    ...reglage
  }
  const partage = creerPartageDesFils<FauxFil>({
    reglage: () => r,
    sousDossier: 'moi',
    source,
    projetDuFil,
    maintenant: options.maintenant ?? (() => MAINTENANT),
    delaiMs: 0,
    planifier: () => ({ annuler: () => undefined }),
    ...(options.quota ? { quota: options.quota } : {}),
    ...(options.lotDuFil ? { lotDuFil: options.lotDuFil } : {}),
    ...(options.reglageDuFil ? { reglageDuFil: options.reglageDuFil } : {}),
    ...(options.reglagesDuPoste ? { reglagesDuPoste: options.reglagesDuPoste } : {}),
    ...(options.ecrire || options.ecrits
      ? {
          ecrire: async (fichier: string, contenu: string) => {
            options.ecrits?.push(relative(reglage.dossier ?? '', fichier).replace(/\\/g, '/'))
            if (options.ecrire) await options.ecrire(fichier, contenu)
            else writeFileSync(fichier, contenu)
          }
        }
      : {})
  })
  return { partage, lus, r }
}

describe('messagesPartages — le texte seul', () => {
  it('ne garde que le texte : ni sortie d’outil, ni arguments, ni pièce jointe', () => {
    const m = messagesPartages('conv-1', fauxFil('conv-1', 'P1').messages)
    expect(m).toEqual([
      {
        id: 'conv-1-u1',
        role: 'user',
        texte: 'Corrige le bouton',
        date: new Date(MAINTENANT - 7_200_000).toISOString()
      },
      {
        id: 'conv-1-a1',
        role: 'assistant',
        texte: 'Je regarde le bouton.\nC’est corrigé.',
        date: new Date(MAINTENANT - 7_100_000).toISOString()
      }
    ])
    expect(JSON.stringify(m)).not.toMatch(/SORTIE-D-OUTIL|cat secret/)
  })

  it('garde les 200 derniers, saute les vides, nomme par son rang un id illisible', () => {
    const beaucoup: MessageDuMagasin[] = Array.from(
      { length: MESSAGES_PAR_FIL_MAX + 3 },
      (_, i) => ({
        messageId: i === MESSAGES_PAR_FIL_MAX + 2 ? '../piege' : `m${i}`,
        role: 'user',
        content: i === 5 ? '   ' : `message ${i}`,
        ts: MAINTENANT
      })
    )
    const m = messagesPartages('conv-1', beaucoup)
    expect(m).toHaveLength(MESSAGES_PAR_FIL_MAX)
    // 203 messages, dont un vide : les 200 derniers commencent au troisième.
    expect(m[0].id).toBe('m2')
    expect(m.some((x) => x.id === 'm5')).toBe(false)
    expect(m.at(-1)?.id).toBe(`conv-1-${MESSAGES_PAR_FIL_MAX + 3}`)
  })

  it('un fil trop gros perd ses messages les plus anciens, jamais les récents', () => {
    const gros = Array.from({ length: 150 }, (_, i) => ({
      id: `m${i}`,
      role: 'assistant' as const,
      texte: 'x'.repeat(19_000),
      date: new Date(MAINTENANT).toISOString()
    }))
    const fil = filAPartager(fauxFil('conv-1', 'P1'), { cle: 'P1', libelle: 'P1' }, gros, {
      compte: 'moi',
      nom: 'Moi'
    })
    expect(fil.messages.length).toBeLessThan(150)
    expect(fil.messages.at(-1)?.id).toBe('m149')
    expect(
      Buffer.byteLength(JSON.stringify({ ...fil, enregistreA: fil.messages[0].date }, null, 2))
    ).toBeLessThanOrEqual(TAILLE_MAX_D_UN_FIL + 150 * 20)
  })
})

describe('creerPartageDesFils — mes fils sur le partage', () => {
  it('écrit l’index et les fils dans le SEUL sous-dossier du poste, hors projets non partagés', async () => {
    const { partage, bob } = deuxPostes()
    const avantBob = fichiers(bob).map((f) => [f, statSync(join(bob, f)).mtimeMs])
    const fils = [
      fauxFil('conv-1', 'P1'),
      fauxFil('conv-2', 'P2'),
      fauxFil('conv-3', 'P1', { updatedAt: MAINTENANT - 20 * JOUR }),
      fauxFil('conv-4', 'P1', { prive: true })
    ]
    const { partage: p } = partageDe(fils, { dossier: partage, projets: ['P1'] })
    p.demarrer()
    await p.attendre()

    expect(p.etat()).toMatchObject({ actif: true, dernier: { fils: 1 } })
    expect(p.etat().erreur).toBeUndefined()
    // Rien hors de `moi\fils\`, et le dossier de Bob n'a pas bougé.
    expect(fichiers(partage)).toEqual([
      'bob/board.json',
      'bob/fils/conv-b1.json',
      'bob/fils/index.json',
      'moi/fils/conv-1.json',
      'moi/fils/index.json'
    ])
    expect(fichiers(bob).map((f) => [f, statSync(join(bob, f)).mtimeMs])).toEqual(avantBob)

    const index = indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))
    expect(index?.poste).toEqual({ compte: 'moi', nom: 'Moi' })
    expect(index?.fils).toEqual([
      {
        conversationId: 'conv-1',
        titre: 'Fil conv-1',
        projet: { cle: 'P1', libelle: 'P1' },
        derniereActivite: new Date(MAINTENANT - 3_600_000).toISOString(),
        nbMessages: 2
      }
    ])
    const brut = readFileSync(join(partage, 'moi', 'fils', 'conv-1.json'), 'utf8')
    expect(brut).not.toMatch(/SORTIE-D-OUTIL|cat secret/)
    expect(filLisible(brut)?.messages.map((m) => m.texte)).toEqual([
      'Corrige le bouton',
      'Je regarde le bouton.\nC’est corrigé.'
    ])
  })

  it('un fil inchangé n’est ni relu ni réécrit ; un fil modifié l’est, seul', async () => {
    const { partage } = deuxPostes()
    const fils = [fauxFil('conv-1', 'P1'), fauxFil('conv-5', 'P1')]
    const ecrits: string[] = []
    const { partage: p, lus } = partageDe(fils, { dossier: partage }, { ecrits })
    p.demarrer()
    await p.attendre()
    expect(ecrits.sort()).toEqual([
      'moi/fils/conv-1.json',
      'moi/fils/conv-5.json',
      'moi/fils/index.json'
    ])

    ecrits.length = 0
    lus.length = 0
    p.reglageChange()
    await p.attendre()
    expect(lus).toEqual([])
    expect(ecrits).toEqual([])

    // Touché sans changement de texte (un delta de streaming) : relu, pas réécrit ; l'index suit la date.
    fils[0].updatedAt += 1_000
    p.reglageChange()
    await p.attendre()
    expect(lus).toEqual(['conv-1'])
    expect(ecrits).toEqual(['moi/fils/index.json'])

    ecrits.length = 0
    fils[1].messages.push({
      role: 'user',
      content: 'Et maintenant ?',
      ts: MAINTENANT,
      messageId: 'conv-5-u2'
    })
    fils[1].updatedAt += 2_000
    p.reglageChange()
    await p.attendre()
    expect(ecrits).toEqual(['moi/fils/conv-5.json', 'moi/fils/index.json'])
  })

  it('après un redémarrage, l’index déjà écrit évite de tout réécrire', async () => {
    const { partage } = deuxPostes()
    const fils = [fauxFil('conv-1', 'P1')]
    const premier = partageDe(fils, { dossier: partage })
    premier.partage.demarrer()
    await premier.partage.attendre()

    const ecrits: string[] = []
    const second = partageDe(fils, { dossier: partage }, { ecrits })
    second.partage.demarrer()
    await second.partage.attendre()
    expect(second.lus).toEqual([])
    expect(ecrits).not.toContain('moi/fils/conv-1.json')

    // Le fichier effacé à la main : réécrit au passage suivant.
    rmSync(join(partage, 'moi', 'fils', 'conv-1.json'))
    second.partage.reglageChange()
    await second.partage.attendre()
    expect(existsSync(join(partage, 'moi', 'fils', 'conv-1.json'))).toBe(true)
  })

  it('un fil sorti de la sélection est retiré ; coupé, l’index est vide et marqué', async () => {
    const { partage } = deuxPostes()
    const fils = [fauxFil('conv-1', 'P1'), fauxFil('conv-2', 'P2')]
    const { partage: p, r } = partageDe(fils, { dossier: partage })
    p.demarrer()
    await p.attendre()
    expect(fichiers(join(partage, 'moi'))).toEqual([
      'fils/conv-1.json',
      'fils/conv-2.json',
      'fils/index.json'
    ])

    r.projets = ['P1']
    p.reglageChange()
    await p.attendre()
    expect(fichiers(join(partage, 'moi'))).toEqual(['fils/conv-1.json', 'fils/index.json'])
    expect(
      indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))?.fils
    ).toHaveLength(1)

    r.partager = false
    p.reglageChange()
    await p.attendre()
    expect(fichiers(join(partage, 'moi'))).toEqual(['fils/index.json'])
    expect(
      indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))
    ).toMatchObject({
      coupe: true,
      fils: []
    })
    expect(p.etat().actif).toBe(false)
    // Les fichiers de Bob, eux, sont toujours là.
    expect(existsSync(join(partage, 'bob', 'fils', 'conv-b1.json'))).toBe(true)
  })

  it('deux passages sont espacés d’au moins le délai', async () => {
    const { partage } = deuxPostes()
    let instant = MAINTENANT
    const planifies: { fn: () => void; ms: number }[] = []
    const { source } = magasin([fauxFil('conv-1', 'P1')])
    const p = creerPartageDesFils<FauxFil>({
      reglage: () => ({
        dossier: partage,
        projets: null,
        partager: true,
        poste: { compte: 'moi', nom: 'Moi' }
      }),
      sousDossier: 'moi',
      source,
      projetDuFil,
      maintenant: () => instant,
      delaiMs: 30_000,
      planifier: (fn, ms) => {
        planifies.push({ fn, ms })
        return { annuler: () => undefined }
      }
    })
    p.demarrer()
    await p.attendre()
    expect(p.etat().dernier?.a).toBe(MAINTENANT)
    // Le battement (30 s) est planifié ; une demande 10 s après attend les 20 s qui restent.
    instant += 10_000
    p.reglageChange()
    await p.attendre()
    expect(p.etat().dernier?.a).toBe(MAINTENANT)
    expect(planifies.map((x) => x.ms)).toEqual([30_000, 20_000])
    instant += 20_000
    planifies[1].fn()
    await p.attendre()
    expect(p.etat().dernier?.a).toBe(MAINTENANT + 30_000)
  })

  it('un partage injoignable garde l’erreur, sans lever ni bloquer', async () => {
    const absent = join(temp(), 'absent')
    const { partage: p } = partageDe([fauxFil('conv-1', 'P1')], { dossier: absent })
    p.demarrer()
    await p.attendre()
    expect(p.etat().erreur).toMatch(/introuvable ou injoignable/)
    expect(existsSync(absent)).toBe(false)

    const { partage } = deuxPostes()
    const enPanne = partageDe(
      [fauxFil('conv-1', 'P1')],
      { dossier: partage },
      {
        ecrire: () => Promise.reject(new Error('EACCES: accès refusé'))
      }
    )
    enPanne.partage.demarrer()
    await enPanne.partage.attendre()
    expect(enPanne.partage.etat().erreur).toMatch(/accès refusé/)
  })

  it('chaque lot dit son chef dans l’index, relu à chaque passage, même pour une ligne gardée', async () => {
    const { partage } = deuxPostes()
    let plan: Record<string, { chef: string; rang: number; total: number }> = {
      'conv-2': { chef: 'conv-1', rang: 1, total: 2 }
    }
    const { partage: p } = partageDe(
      [fauxFil('conv-1', 'P1'), fauxFil('conv-2', 'P1'), fauxFil('conv-3', 'P1')],
      { dossier: partage },
      { lotDuFil: (id) => plan[id] }
    )
    p.demarrer()
    await p.attendre()
    const lots = (): Record<string, unknown> =>
      Object.fromEntries(
        (
          indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))?.fils ?? []
        ).map((f) => [f.conversationId, f.lot])
      )
    expect(lots()).toEqual({
      'conv-1': undefined,
      'conv-2': { chef: 'conv-1', rang: 1, total: 2 },
      'conv-3': undefined
    })
    // Le plan grandit sans qu'aucun fil change : les lignes gardées prennent quand même leur lot.
    plan = { ...plan, 'conv-3': { chef: 'conv-1', rang: 2, total: 2 } }
    p.reglageChange()
    await p.attendre()
    expect(lots()['conv-3']).toEqual({ chef: 'conv-1', rang: 2, total: 2 })
  })

  it('l’état de chaque lot part avec son rang, et repart dès que le plan le change', async () => {
    const { partage } = deuxPostes()
    let plan: Record<string, LotDuFilPartage> = {
      'conv-2': { chef: 'conv-1', rang: 1, total: 2, etat: 'cours' },
      'conv-3': { chef: 'conv-1', rang: 2, total: 2, etat: 'afaire' }
    }
    const { partage: p } = partageDe(
      [fauxFil('conv-1', 'P1'), fauxFil('conv-2', 'P1'), fauxFil('conv-3', 'P1')],
      { dossier: partage },
      { lotDuFil: (id) => plan[id] }
    )
    p.demarrer()
    await p.attendre()
    const etats = (): Record<string, unknown> =>
      Object.fromEntries(
        (
          indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))?.fils ?? []
        ).map((f) => [f.conversationId, f.lot?.etat])
      )
    expect(etats()).toEqual({ 'conv-1': undefined, 'conv-2': 'cours', 'conv-3': 'afaire' })
    // Le chef reçoit le lot 1 : aucun fil ne change, l'index repart quand même.
    plan = { ...plan, 'conv-2': { chef: 'conv-1', rang: 1, total: 2, etat: 'fini' } }
    p.reglageChange()
    await p.attendre()
    expect(etats()['conv-2']).toBe('fini')
  })

  it('mon quota de 5 h part dans l’index ; coupé, il ne part pas', async () => {
    const { partage } = deuxPostes()
    const quota: QuotaDuPoste = {
      restant: 37,
      fenetre: '5 h',
      recharge: '2026-12-10T15:40:00.000Z',
      mesureA: new Date(MAINTENANT - 60_000).toISOString()
    }
    const { partage: p, r } = partageDe(
      [fauxFil('conv-1', 'P1')],
      { dossier: partage },
      { quota: () => quota }
    )
    p.demarrer()
    await p.attendre()
    const index = (): ReturnType<typeof indexLisible> =>
      indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))
    expect(index()?.quota).toEqual(quota)

    r.partager = false
    p.reglageChange()
    await p.attendre()
    expect(index()?.quota).toBeUndefined()
  })

  it('une nouvelle mesure du même quota ne réécrit l’index qu’à l’heure suivante', async () => {
    const { partage } = deuxPostes()
    let quota: QuotaDuPoste = {
      restant: 37,
      fenetre: '5 h',
      mesureA: '2026-12-10T11:10:00.000Z'
    }
    const ecrits: string[] = []
    const { partage: p } = partageDe(
      [fauxFil('conv-1', 'P1')],
      { dossier: partage },
      { quota: () => quota, ecrits }
    )
    const passer = async (): Promise<void> => {
      p.reglageChange()
      await p.attendre()
    }
    p.demarrer()
    await p.attendre()
    const index = (): number => ecrits.filter((f) => f === 'moi/fils/index.json').length
    expect(index()).toBe(1)
    // Même chiffre, mesuré 40 min plus tard dans la même heure : rien ne part.
    quota = { ...quota, mesureA: '2026-12-10T11:50:00.000Z' }
    await passer()
    expect(index()).toBe(1)
    // L'heure change : la mesure est rafraîchie, pour rester valable chez les collègues.
    quota = { ...quota, mesureA: '2026-12-10T12:05:00.000Z' }
    await passer()
    expect(index()).toBe(2)
    // Le chiffre change : il part aussitôt.
    quota = { ...quota, restant: 30, mesureA: '2026-12-10T12:06:00.000Z' }
    await passer()
    expect(index()).toBe(3)
  })

  it('le modèle et le compte de chaque fil, mes comptes et mon modèle par défaut partent ; coupé, rien', async () => {
    const { partage } = deuxPostes()
    const OPUS = { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' }
    let reglages: Record<string, { modele?: typeof OPUS; compte?: string }> = {
      'conv-2': { modele: OPUS, compte: 'compte-2' }
    }
    const { partage: p, r } = partageDe(
      [fauxFil('conv-1', 'P1'), fauxFil('conv-2', 'P1')],
      { dossier: partage },
      {
        reglageDuFil: (fil) => reglages[fil.id],
        reglagesDuPoste: () => ({
          modeleParDefaut: { provider: 'claude', model: 'claude-sonnet-5' },
          comptes: { comptes: [{ id: 'compte-2', nom: 'Compte 2', offre: 'max' }] },
          fournisseurs: ['claude', 'codex']
        })
      }
    )
    p.demarrer()
    await p.attendre()
    const index = (): ReturnType<typeof indexLisible> =>
      indexLisible(readFileSync(join(partage, 'moi', 'fils', 'index.json'), 'utf8'))
    expect(index()?.fils.map((f) => [f.conversationId, f.modele, f.compte])).toEqual([
      ['conv-1', undefined, undefined],
      ['conv-2', OPUS, 'compte-2']
    ])
    expect(index()).toMatchObject({
      modeleParDefaut: { provider: 'claude', model: 'claude-sonnet-5' },
      comptes: { comptes: [{ id: 'compte-2', nom: 'Compte 2', offre: 'max' }] },
      fournisseurs: ['claude', 'codex']
    })
    expect(p.partageLeFil('conv-2')).toBe(true)
    expect(p.partageLeFil('conv-9')).toBe(false)

    // Un modèle changé sans qu'aucun message bouge : la ligne gardée prend quand même le nouveau.
    reglages = { 'conv-1': { compte: 'compte-2' } }
    p.reglageChange()
    await p.attendre()
    expect(index()?.fils.map((f) => [f.conversationId, f.modele, f.compte])).toEqual([
      ['conv-1', undefined, 'compte-2'],
      ['conv-2', undefined, undefined]
    ])

    r.partager = false
    p.reglageChange()
    await p.attendre()
    expect(index()).toMatchObject({ coupe: true, fils: [] })
    expect(index()?.comptes).toBeUndefined()
    expect(p.partageLeFil('conv-1')).toBe(false)
  })

  it('sans dossier du Board, rien n’est écrit et aucune erreur', async () => {
    const { partage: p } = partageDe([fauxFil('conv-1', 'P1')], { dossier: null })
    p.demarrer()
    await p.attendre()
    expect(p.etat()).toEqual({ actif: true, dossier: null })
  })
})

describe('creerLecteurDesFilsCollegues — les fils des AUTRES postes', () => {
  it('relit l’index des collègues, écarte les lignes piégées, jamais le sien', async () => {
    const { partage } = deuxPostes()
    // Mon propre index : jamais relu comme celui d'un collègue.
    const { partage: p } = partageDe([fauxFil('conv-1', 'P1')], { dossier: partage })
    p.demarrer()
    await p.attendre()
    // Eve : un index cassé. Zoe : aucun fil partagé (pas d'index), ce n'est pas une erreur.
    mkdirSync(join(partage, 'eve', 'fils'), { recursive: true })
    writeFileSync(join(partage, 'eve', 'fils', 'index.json'), '{"format":"autowin-fils/1",')
    mkdirSync(join(partage, 'zoe'), { recursive: true })

    const lecteur = creerLecteurDesFilsCollegues({ ou: () => ({ dossier: partage, poste: 'MOI' }) })
    const lu = await lecteur.lireIndex()
    expect(lu.erreur).toBeUndefined()
    expect(lu.collegues).toEqual([
      {
        compte: 'bob',
        nom: 'Bob',
        enregistreA: '2026-12-10T08:00:00.000Z',
        fils: [
          {
            conversationId: 'conv-b1',
            titre: 'Le fil de Bob',
            projet: { cle: 'P1', libelle: 'P1' },
            derniereActivite: '2026-12-10T08:00:00.000Z',
            nbMessages: 1
          }
        ]
      },
      { compte: 'eve', nom: 'eve', fils: [], erreur: 'index illisible' }
    ])
  })

  it('un fil entier à la demande ; compte ou id piégés, fil qui se dit un autre, le mien : refusés', async () => {
    const { partage, bob } = deuxPostes()
    writeFileSync(
      join(bob, 'fils', 'conv-b2.json'),
      readFileSync(join(bob, 'fils', 'conv-b1.json'), 'utf8') // se dit conv-b1
    )
    writeFileSync(join(bob, 'fils', 'conv-b3.json'), 'x'.repeat(TAILLE_MAX_D_UN_FIL + 1))
    mkdirSync(join(partage, 'moi', 'fils'), { recursive: true })
    writeFileSync(
      join(partage, 'moi', 'fils', 'conv-1.json'),
      readFileSync(join(bob, 'fils', 'conv-b1.json'))
    )
    const lecteur = creerLecteurDesFilsCollegues({ ou: () => ({ dossier: partage, poste: 'moi' }) })

    const fil = await lecteur.lireFil('bob', 'conv-b1')
    expect(fil?.poste).toEqual({ compte: 'bob', nom: 'Bob' })
    expect(fil?.messages.map((m) => m.id)).toEqual(['b1'])

    expect(await lecteur.lireFil('bob', 'conv-b2')).toBeNull()
    expect(await lecteur.lireFil('bob', 'conv-b3')).toBeNull()
    expect(await lecteur.lireFil('bob', '..\\..\\moi\\fils\\conv-1')).toBeNull()
    expect(await lecteur.lireFil('..', 'conv-b1')).toBeNull()
    expect(await lecteur.lireFil('bob\\..\\moi', 'conv-1')).toBeNull()
    expect(await lecteur.lireFil('moi', 'conv-1')).toBeNull()
    expect(await lecteur.lireFil('bob', 'absent')).toBeNull()
    expect(await lecteur.lireFil(42, {})).toBeNull()
  })

  it('rend le quota d’un collègue, jamais celui d’un index coupé', async () => {
    const { partage, bob } = deuxPostes()
    const index = JSON.parse(readFileSync(join(bob, 'fils', 'index.json'), 'utf8'))
    const quota = { restant: 62, fenetre: '5 h', mesureA: '2026-12-10T11:00:00.000Z' }
    writeFileSync(join(bob, 'fils', 'index.json'), JSON.stringify({ ...index, quota }))
    const lecteur = creerLecteurDesFilsCollegues({
      ou: () => ({ dossier: partage, poste: 'moi' }),
      delaiMs: 0
    })
    expect((await lecteur.lireIndex()).collegues[0]?.quota).toEqual(quota)

    writeFileSync(
      join(bob, 'fils', 'index.json'),
      JSON.stringify({ ...index, quota, coupe: true, enregistreA: '2026-12-10T11:30:00.000Z' })
    )
    expect((await lecteur.lireIndex()).collegues[0]?.quota).toBeUndefined()
  })

  it('rend le modèle par défaut, les comptes et les fournisseurs d’un collègue', async () => {
    const { partage, bob } = deuxPostes()
    const index = JSON.parse(readFileSync(join(bob, 'fils', 'index.json'), 'utf8'))
    const reglages = {
      modeleParDefaut: { provider: 'claude', model: 'claude-opus-5-5' },
      comptes: { comptes: [{ id: 'default', nom: 'Compte 1' }], actif: 'default' },
      fournisseurs: ['claude']
    }
    writeFileSync(join(bob, 'fils', 'index.json'), JSON.stringify({ ...index, ...reglages }))
    const lecteur = creerLecteurDesFilsCollegues({
      ou: () => ({ dossier: partage, poste: 'moi' }),
      delaiMs: 0
    })
    expect((await lecteur.lireIndex()).collegues[0]).toMatchObject(reglages)
  })

  it('un index sans rangement des lots : chef, rang et total relus une fois dans la demande de chaque lot', async () => {
    const { partage, bob } = deuxPostes()
    const index = JSON.parse(readFileSync(join(bob, 'fils', 'index.json'), 'utf8'))
    const ligne = (conversationId: string, titre: string): Record<string, unknown> => ({
      conversationId,
      titre,
      projet: { cle: 'P1', libelle: 'P1' },
      derniereActivite: '2026-12-10T08:00:00.000Z',
      nbMessages: 2
    })
    const fichierDuFil = (conversationId: string, ...textes: string[]): void =>
      writeFileSync(
        join(bob, 'fils', `${conversationId}.json`),
        JSON.stringify({
          format: FORMAT_DES_FILS,
          conversationId,
          titre: conversationId,
          projet: { cle: 'P1', libelle: 'P1' },
          poste: { compte: 'bob', nom: 'Bob' },
          enregistreA: '2026-12-10T08:00:00.000Z',
          messages: textes.map((texte, i) => ({
            id: `m${i}`,
            role: i % 2 ? 'assistant' : 'user',
            texte,
            date: '2026-12-10T08:00:00.000Z'
          }))
        })
      )
    const demande = (rang: number, chef: string): string =>
      `/build l’écran ${rang}\n\n---\nLot ${rang} sur 2 du plan « Refonte », confié par le fil chef ${chef} (plan-0b5d53ce).\nFichiers prévus pour ce lot : a.ts.`
    // L'Autowin de Bob n'écrit pas encore `lot` : les titres et les demandes disent le plan.
    writeFileSync(
      join(bob, 'fils', 'index.json'),
      JSON.stringify({
        ...index,
        fils: [
          index.fils[0],
          ligne('conv-b5', 'Lot 1/2 — Écran A'),
          ligne('conv-b6', 'Lot 2/2 — Écran B'),
          // Un titre de lot sans la phrase du plan, ou un lot qui se dirait son propre chef : à plat.
          ligne('conv-b7', 'Lot 1/3 — tapé à la main'),
          ligne('conv-b8', 'Lot 1/2 — piégé')
        ]
      })
    )
    fichierDuFil('conv-b5', demande(1, 'conv-b1'), 'Fait.')
    fichierDuFil('conv-b6', demande(2, 'conv-b1'))
    fichierDuFil('conv-b7', 'Lot 1 sur 3, fais ça')
    fichierDuFil('conv-b8', demande(1, 'conv-b8'))
    const lecteur = creerLecteurDesFilsCollegues({
      ou: () => ({ dossier: partage, poste: 'moi' }),
      maintenant: () => Date.parse('2026-12-10T12:00:00.000Z'),
      delaiMs: 0
    })

    const lots = async (): Promise<Record<string, unknown>> =>
      Object.fromEntries(
        ((await lecteur.lireIndex()).collegues[0]?.fils ?? []).map((f) => [
          f.conversationId,
          f.lot ?? null
        ])
      )
    // L'état vient de la dernière réponse ; conv-b6 n'en a aucune depuis 4 h : à l'arrêt.
    expect(await lots()).toEqual({
      'conv-b1': null,
      'conv-b5': { chef: 'conv-b1', rang: 1, total: 2, etat: 'fini' },
      'conv-b6': { chef: 'conv-b1', rang: 2, total: 2, etat: 'arret' },
      'conv-b7': null,
      'conv-b8': null
    })
    // Sa ligne n'a pas changé : le fichier n'est pas rouvert.
    rmSync(join(bob, 'fils', 'conv-b5.json'))
    writeFileSync(
      join(bob, 'fils', 'index.json'),
      readFileSync(join(bob, 'fils', 'index.json'), 'utf8').replace(
        '08:00:00.000Z',
        '09:00:00.000Z'
      )
    )
    expect((await lots())['conv-b5']).toEqual({ chef: 'conv-b1', rang: 1, total: 2, etat: 'fini' })
  })

  it('l’état d’un lot sans état dans l’index : relu dans sa dernière réponse, rouvert quand sa ligne change', async () => {
    const { partage, bob } = deuxPostes()
    const index = JSON.parse(readFileSync(join(bob, 'fils', 'index.json'), 'utf8'))
    const T0 = Date.parse('2026-12-10T12:00:00.000Z')
    let instant = T0
    const ligne = (
      conversationId: string,
      titre: string,
      autre: Record<string, unknown> = {}
    ): Record<string, unknown> => ({
      conversationId,
      titre,
      projet: { cle: 'P1', libelle: 'P1' },
      derniereActivite: '2026-12-10T08:00:00.000Z',
      nbMessages: 2,
      ...autre
    })
    const ecrireIndex = (fils: Record<string, unknown>[]): void =>
      writeFileSync(
        join(bob, 'fils', 'index.json'),
        JSON.stringify({ ...index, fils: [index.fils[0], ...fils] })
      )
    const fichierDuFil = (conversationId: string, ...messages: Array<[string, string]>): void =>
      writeFileSync(
        join(bob, 'fils', `${conversationId}.json`),
        JSON.stringify({
          format: FORMAT_DES_FILS,
          conversationId,
          titre: conversationId,
          projet: { cle: 'P1', libelle: 'P1' },
          poste: { compte: 'bob', nom: 'Bob' },
          enregistreA: '2026-12-10T08:00:00.000Z',
          messages: messages.map(([role, texte], i) => ({
            id: `m${i}`,
            role,
            texte,
            date: '2026-12-10T08:00:00.000Z'
          }))
        })
      )
    const demande = (rang: number): [string, string] => [
      'user',
      `/build l’écran ${rang}\n\n---\nLot ${rang} sur 4 du plan « Refonte », confié par le fil chef conv-b1 (plan-0b5d53ce).\nFichiers prévus pour ce lot : a.ts.`
    ]
    const lotDeBob = (rang: number, etat?: string): Record<string, unknown> => ({
      lot: { chef: 'conv-b1', rang, total: 4, ...(etat ? { etat } : {}) }
    })
    const lignes = [
      ligne('conv-b5', 'Lot 1/4 — Écran A'),
      // L'état déposé par son Autowin fait foi : son fichier n'est pas lu.
      ligne('conv-b6', 'Lot 2/4 — Écran B', lotDeBob(2, 'fini')),
      ligne('conv-b7', 'Lot 3/4 — Écran C'),
      // Rangé par un Autowin qui ne dépose pas encore l'état ; sans réponse depuis 10 min.
      ligne('conv-b8', 'Lot 4/4 — Écran D', {
        ...lotDeBob(4),
        derniereActivite: new Date(T0 - 600_000).toISOString(),
        nbMessages: 1
      })
    ]
    ecrireIndex(lignes)
    fichierDuFil('conv-b5', demande(1), ['assistant', '✅ Workflow terminé · statut succeeded'])
    fichierDuFil('conv-b6', demande(2), ['assistant', 'Échec du workflow : Phase build'])
    fichierDuFil('conv-b7', demande(3), [
      'assistant',
      'Garder l’ancien écran ?\n\n⛔ Bloqué : j’attends la réponse du chef'
    ])
    fichierDuFil('conv-b8', demande(4))
    const lecteur = creerLecteurDesFilsCollegues({
      ou: () => ({ dossier: partage, poste: 'moi' }),
      maintenant: () => instant,
      delaiMs: 0
    })
    const etats = async (): Promise<Record<string, unknown>> =>
      Object.fromEntries(
        ((await lecteur.lireIndex()).collegues[0]?.fils ?? []).map((f) => [
          f.conversationId,
          f.lot?.etat ?? null
        ])
      )

    expect(await etats()).toEqual({
      'conv-b1': null,
      'conv-b5': 'fini',
      'conv-b6': 'fini',
      'conv-b7': 'question',
      'conv-b8': 'cours'
    })
    // Deux heures sans réponse : à l'arrêt, sans rouvrir son fichier.
    rmSync(join(bob, 'fils', 'conv-b8.json'))
    instant = T0 + 2 * 3_600_000
    expect((await etats())['conv-b8']).toBe('arret')
    // Le lot 1 est relancé et échoue : sa ligne change, son fichier est rouvert.
    fichierDuFil(
      'conv-b5',
      demande(1),
      ['assistant', '✅ Workflow terminé · statut succeeded'],
      ['user', 'Relance-le.'],
      ['assistant', 'Échec du workflow : la copie de travail a expiré']
    )
    ecrireIndex([
      ligne('conv-b5', 'Lot 1/4 — Écran A (relancé)', {
        derniereActivite: '2026-12-10T13:00:00.000Z',
        nbMessages: 4
      }),
      ...lignes.slice(1)
    ])
    expect((await etats())['conv-b5']).toBe('echec')
  })

  /** Un dossier du Board où Bob a un fil de lot sans état : seule la dernière réponse du fil le dit. */
  const dossierAvecUnLot = (reponse: string): string => {
    const { partage, bob } = deuxPostes()
    const reecrire = (nom: string, champs: (lu: Record<string, unknown[]>) => object): void => {
      const fichier = join(bob, 'fils', nom)
      const lu = JSON.parse(readFileSync(fichier, 'utf8'))
      writeFileSync(fichier, JSON.stringify({ ...lu, ...champs(lu) }))
    }
    const lot = { chef: 'conv-chef', rang: 1, total: 2 }
    reecrire('index.json', ({ fils }) => ({ fils: [{ ...(fils[0] as object), lot }] }))
    reecrire('conv-b1.json', ({ messages }) => ({
      messages: [{ ...(messages[0] as object), role: 'assistant', texte: reponse }]
    }))
    return partage
  }
  const REUSSI = '✅ Workflow terminé · statut succeeded'
  const ECHOUE = 'Échec du workflow : la copie de travail a expiré'
  /** L'état du lot de Bob, relu au même instant dans le dossier que `ou` désigne à l'appel. */
  const etatDuLot = (ou: () => string): (() => Promise<unknown>) => {
    const lecteur = creerLecteurDesFilsCollegues({
      ou: () => ({ dossier: ou(), poste: 'moi' }),
      maintenant: () => 0
    })
    return async () => (await lecteur.lireIndex()).collegues[0]?.fils[0]?.lot?.etat
  }

  it('le dossier du Board change pendant une lecture : chacun reçoit l’index du sien', async () => {
    const [ancien, nouveau] = [dossierAvecUnLot(REUSSI), dossierAvecUnLot(ECHOUE)]
    let dossier = ancien
    const etat = etatDuLot(() => dossier)
    const avant = etat()
    dossier = nouveau
    const apres = etat()
    expect(await avant).toBe('fini')
    expect(await apres).toBe('echec')
    expect(await etat()).toBe('echec')
  })

  it('le même fil de lot relu dans l’ancien dossier est rouvert dans le nouveau', async () => {
    let dossier = dossierAvecUnLot(REUSSI)
    const etat = etatDuLot(() => dossier)
    expect(await etat()).toBe('fini')
    dossier = dossierAvecUnLot(ECHOUE)
    expect(await etat()).toBe('echec')
  })

  it('un dossier du Board injoignable rend l’erreur, aucun collègue', async () => {
    const lecteur = creerLecteurDesFilsCollegues({
      ou: () => ({ dossier: join(temp(), 'absent'), poste: 'moi' })
    })
    const lu = await lecteur.lireIndex()
    expect(lu.collegues).toEqual([])
    expect(lu.erreur).toMatch(/injoignable/)
  })
})

describe('copierUnFilDeCollegue — « Importer chez moi » : son fil dans MA liste', () => {
  /** Le fil `conv-b9` de Bob, rangé sous `projet`, avec ses messages partagés. */
  function filDeBob(projet: string, messages: unknown[]): string {
    const { partage, bob } = deuxPostes()
    writeFileSync(
      join(bob, 'fils', 'conv-b9.json'),
      JSON.stringify({
        format: FORMAT_DES_FILS,
        conversationId: 'conv-b9',
        titre: 'Refonte des factures',
        projet: { cle: projet, libelle: 'Factures' },
        poste: { compte: 'bob', nom: 'Bob' },
        enregistreA: '2026-12-10T08:00:00.000Z',
        messages
      })
    )
    return partage
  }
  const DEUX_MESSAGES = [
    { id: 'u1', role: 'user', texte: 'Refais la facture', date: '2026-12-10T07:00:00.000Z' },
    { id: 'a1', role: 'assistant', texte: 'C’est refait.', date: '2026-12-10T07:05:00.000Z' }
  ]
  function copieur(partage: string, ici: Record<string, string> = {}) {
    const importes: CopieDUnFilDeCollegue[] = []
    const demandes: string[] = []
    return {
      importes,
      demandes,
      deps: {
        lecteur: creerLecteurDesFilsCollegues({ ou: () => ({ dossier: partage, poste: 'moi' }) }),
        dossierIci: (chemin: string) => {
          demandes.push(chemin)
          return ici[chemin]
        },
        importer: (copie: CopieDUnFilDeCollegue) => {
          importes.push(copie)
          return { id: 'conv-900', title: copie.title }
        }
      }
    }
  }

  it('crée un fil chez moi avec son titre, ses messages et mon modèle IA, rangé dans MON dossier du projet', async () => {
    const partage = filDeBob('D:\\Projets\\Factures', DEUX_MESSAGES)
    const { deps, importes } = copieur(partage, { 'D:\\Projets\\Factures': 'E:\\Code\\Factures' })

    const r = await copierUnFilDeCollegue(deps, 'bob', 'conv-b9', 'codex')

    expect(r).toEqual({ ok: true, id: 'conv-900', titre: 'Refonte des factures', messages: 2 })
    expect(importes).toEqual([
      {
        title: 'Refonte des factures',
        provider: 'codex',
        projectPath: 'E:\\Code\\Factures',
        messages: [
          {
            role: 'user',
            content: 'Refais la facture',
            ts: Date.parse('2026-12-10T07:00:00.000Z')
          },
          {
            role: 'assistant',
            content: 'C’est refait.',
            ts: Date.parse('2026-12-10T07:05:00.000Z')
          }
        ]
      }
    ])
  })

  it('dossier absent ici : il garde le sien ; une catégorie reste une catégorie', async () => {
    const absent = copieur(filDeBob('D:\\Projets\\Factures', DEUX_MESSAGES))
    await copierUnFilDeCollegue(absent.deps, 'bob', 'conv-b9', 'claude')
    expect(absent.importes[0]?.projectPath).toBe('D:\\Projets\\Factures')

    const categorie = copieur(filDeBob('Clients', DEUX_MESSAGES))
    await copierUnFilDeCollegue(categorie.deps, 'bob', 'conv-b9', 'claude')
    expect(categorie.importes[0]?.projectPath).toBe('Clients')
    expect(categorie.demandes).toEqual([])
  })

  it('fil introuvable, le mien ou sans message : rien n’est créé, la raison est dite', async () => {
    const partage = filDeBob('D:\\Projets\\Factures', [])
    const { deps, importes } = copieur(partage)

    expect(await copierUnFilDeCollegue(deps, 'bob', 'conv-b9', 'claude')).toEqual({
      ok: false,
      raison: 'son fil n’a aucun message partagé.'
    })
    for (const [compte, id] of [
      ['bob', 'absent'],
      ['moi', 'conv-b9'],
      ['..', 'conv-b9']
    ])
      expect(await copierUnFilDeCollegue(deps, compte, id, 'claude')).toEqual({
        ok: false,
        raison: 'son fil est introuvable sur le partage.'
      })
    expect(importes).toEqual([])
  })
})

describe('« Partager mes fils » dans le réglage du Board', () => {
  it('actif par défaut ; coupé sans effacer les autres champs, et relu au redémarrage', async () => {
    const racine = temp()
    const partage = temp()
    const board = creerDossierDuBoard({ racine, utilisateur: 'moi', delaiMs: 0 })
    expect(board.etat().partagerFils).toBeUndefined()
    await board.choisir(partage)
    await board.choisirNom('Moi')
    await board.choisirProjets(['P1'])
    await board.choisirPartagePresence(false)

    const coupe = await board.choisirPartageFils(false)
    expect(coupe).toMatchObject({
      dossier: partage,
      nomChoisi: 'Moi',
      projets: ['P1'],
      partagerPresence: false,
      partagerFils: false
    })
    expect(JSON.parse(readFileSync(join(racine, FICHIER_DU_REGLAGE), 'utf8'))).toMatchObject({
      dossier: partage,
      nom: 'Moi',
      projets: ['P1'],
      partagerPresence: false,
      partagerFils: false
    })
    // Un autre réglage changé ensuite ne rallume pas le partage des fils.
    await board.choisirPartagePresence(true)
    const relu = creerDossierDuBoard({ racine, utilisateur: 'moi', delaiMs: 0 })
    expect(relu.etat().partagerFils).toBe(false)
    // Oublier le dossier garde le partage coupé.
    await relu.effacer()
    expect(creerDossierDuBoard({ racine, utilisateur: 'moi' }).etat().partagerFils).toBe(false)

    const remis = await relu.choisirPartageFils(true)
    expect(remis.partagerFils).toBeUndefined()
    expect(
      JSON.parse(readFileSync(join(racine, FICHIER_DU_REGLAGE), 'utf8')).partagerFils
    ).toBeUndefined()
  })
})

describe('reglagesDuPostePartages — mon modèle par défaut, mes comptes et mes fournisseurs', () => {
  it('chaque compte sous son étiquette, sinon « Compte N », avec son offre, jamais son adresse', () => {
    const r = reglagesDuPostePartages({
      orchestrateur: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' },
      comptes: [
        { id: 'default', email: 'quelqu.un@exemple.fr', subscriptionType: 'max' },
        { id: 'compte-2', label: 'Équipe', email: 'autre@exemple.fr', subscriptionType: 'team' },
        { id: 'compte-3' }
      ],
      compteActif: 'compte-2',
      fournisseurs: ['claude', 'codex', 'claude']
    })
    expect(r).toEqual({
      modeleParDefaut: { provider: 'claude', model: 'claude-opus-5-5', reasoningEffort: 'xhigh' },
      comptes: {
        comptes: [
          { id: 'default', nom: 'Compte 1', offre: 'max' },
          { id: 'compte-2', nom: 'Équipe', offre: 'team' },
          { id: 'compte-3', nom: 'Compte 3' }
        ],
        actif: 'compte-2'
      },
      fournisseurs: ['claude', 'codex']
    })
    expect(JSON.stringify(r)).not.toContain('@')
  })

  it('sans compte ni fournisseur, rien ne part pour eux', () => {
    expect(
      reglagesDuPostePartages({
        orchestrateur: { provider: 'codex' },
        comptes: [],
        compteActif: 'default',
        fournisseurs: []
      })
    ).toEqual({ modeleParDefaut: { provider: 'codex' } })
  })
})

describe('quotaDuReleve — le quota que la barre montre, tel qu’il part', () => {
  const releve = (models: ModelQuotaSnapshot['models']): ModelQuotaSnapshot => ({
    observedAt: '2026-12-10T11:59:00.000Z',
    summary: { status: 'healthy' },
    models
  })
  const claude = (
    extra: Partial<ModelQuotaSnapshot['models'][number]> = {}
  ): ModelQuotaSnapshot['models'][number] => ({
    modelId: 'claude-opus',
    model: 'claude-opus',
    label: 'Claude Opus',
    provider: 'claude',
    shared: true,
    status: 'available',
    source: 'API',
    observedAt: '2026-12-10T11:58:00.000Z',
    windows: [
      {
        id: 'five-hour',
        label: '5 h',
        usedPercent: 63.4,
        remainingPercent: 36.6,
        resetsAt: '2026-12-10T15:40:00.000Z'
      },
      { id: 'seven-day', label: '7 j', usedPercent: 90, remainingPercent: 10 }
    ],
    ...extra
  })

  it('la fenêtre de 5 h de Claude, arrondie, avec sa recharge et l’heure de sa mesure', () => {
    const codex = { ...claude(), provider: 'codex', modelId: 'gpt' }
    expect(quotaDuReleve(releve([codex, claude()]))).toEqual({
      restant: 37,
      fenetre: '5 h',
      recharge: '2026-12-10T15:40:00.000Z',
      mesureA: '2026-12-10T11:58:00.000Z'
    })
  })

  it('sans fenêtre de 5 h publiée, celle que la barre retient : la plus basse, sous son vrai nom', () => {
    // Relevé constaté le 10/12 : Claude ne publiait que deux fenêtres de 7 jours, et la barre
    // montrait la plus basse (78 %, « 7 j ») ; le partage, lui, ne déposait rien.
    const sansCinqHeures = claude({
      windows: [
        {
          id: 'seven-day-fable',
          label: 'Fable · 7 j',
          usedPercent: 9,
          remainingPercent: 91,
          modelFamily: 'fable'
        },
        {
          id: 'seven-day',
          label: '7 j',
          usedPercent: 22.2,
          remainingPercent: 77.8,
          resetsAt: '2026-12-14T08:00:00.000Z'
        }
      ]
    })
    expect(quotaDuReleve(releve([sansCinqHeures]))).toEqual({
      restant: 78,
      fenetre: '7 j',
      recharge: '2026-12-14T08:00:00.000Z',
      mesureA: '2026-12-10T11:58:00.000Z'
    })
  })

  it('une fenêtre de 5 h sans plafond connu ne compte pas : la barre passe à la 7 j', () => {
    expect(
      quotaDuReleve(
        releve([
          claude({
            windows: [
              {
                id: 'five-hour',
                label: '5 h',
                usedPercent: 0,
                remainingPercent: 0,
                limitKnown: false
              },
              { id: 'seven-day', label: '7 j', usedPercent: 90, remainingPercent: 10 }
            ]
          })
        ])
      )
    ).toEqual({ restant: 10, fenetre: '7 j', mesureA: '2026-12-10T11:58:00.000Z' })
  })

  it('rien sans relevé, sans Claude mesuré, ou sans aucune fenêtre au plafond connu', () => {
    expect(quotaDuReleve(undefined)).toBeUndefined()
    expect(quotaDuReleve(releve([claude({ status: 'unavailable' })]))).toBeUndefined()
    expect(
      quotaDuReleve(
        releve([
          claude({
            windows: [
              {
                id: 'local-5h',
                label: '5 h · tokens neufs',
                usedPercent: 0,
                remainingPercent: 0,
                usedTokens: 1200,
                limitKnown: false
              }
            ]
          })
        ])
      )
    ).toBeUndefined()
  })
})
