import '../fichiers/disque-en-memoire.test-helpers'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import type { Conversation } from '../store/conversations'
import {
  besoinDuRun,
  contratDeLaConversation,
  contratDepuisRuns,
  noteContratPourJuge,
  statutDuRun
} from './conversation-task-contract'
import {
  cheminJournalOrientations,
  deposerDonneeDuFil,
  deposerOrientationDuFil,
  solderOrientationsDuFil
} from './orientations-en-cours-app'
import { avecAvisEnTete, avisOrientationsTardives } from './orientations-tardives'
import {
  construirePaquet,
  lirePaquet,
  lotsNonPublies,
  membresDuPaquet,
  preparerImport,
  rebaser,
  remplacerLesIds,
  type PaquetDeFil
} from './paquet-de-fil'

const racines: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const racine of racines.splice(0)) rmSync(racine, { recursive: true, force: true })
})
const dossier = (): string => {
  const racine = mkdtempSync(join(tmpdir(), 'autowin-trous-paquet-'))
  racines.push(racine)
  return racine
}

const fil = (id: string, champs: object = {}): Conversation =>
  ({
    id,
    title: `Suite de ${id}`,
    provider: 'claude',
    messages: [],
    createdAt: 1,
    updatedAt: 2,
    ...champs
  }) as never
const plan = (champs: object = {}): PlanDeLots =>
  ({
    id: 'plan-1',
    titre: 'P',
    chef: 'conv-1',
    statut: 'en-cours',
    lots: [
      { rang: 1, titre: 'A', demande: 'suite de conv-1', etat: 'fait', fil: 'conv-2' },
      {
        rang: 2,
        titre: 'B',
        demande: 'x',
        etat: 'en-cours',
        fil: 'conv-3',
        tour: 't',
        repriseEnFile: true
      },
      { rang: 3, titre: 'C', demande: 'x', etat: 'attend-publication', fil: 'conv-2' },
      { rang: 4, titre: 'D', demande: 'x', etat: 'a-faire' }
    ],
    ...champs
  }) as never

describe('les fils qui partent ensemble', () => {
  it('le plan du chef passe avant celui dont il est un lot, le plus récent d’abord', () => {
    const vieux = plan({ id: 'vieux', lots: [] })
    const lot = plan({ id: 'autre', chef: 'conv-9', lots: [{ fil: 'conv-1' }] })
    expect(membresDuPaquet('conv-1', [vieux, plan(), lot])).toMatchObject({
      plan: { id: 'plan-1' },
      fils: ['conv-1', 'conv-2', 'conv-3']
    })
    expect(membresDuPaquet('conv-3', [plan()]).plan?.id).toBe('plan-1')
    expect(membresDuPaquet('conv-1', [plan({ statut: 'remplace' }), lot]).plan?.id).toBe('autre')
    expect(membresDuPaquet('conv-8', [plan()])).toEqual({ fils: ['conv-8'] })
  })

  it('le travail resté sur le poste se nomme', () => {
    expect(lotsNonPublies(plan()).map((l) => l.rang)).toEqual([2, 3])
    expect(lotsNonPublies(undefined)).toEqual([])
  })
})

const paquet = (champs: Partial<PaquetDeFil> = {}): PaquetDeFil => ({
  ...construirePaquet({
    depart: 'conv-1',
    conversations: [fil('conv-1'), fil('conv-2'), fil('conv-3')],
    plan: plan(),
    dossier: { chemin: 'D:\\Projet', distants: [] },
    poste: 'PC-A',
    maintenant: Date.parse('2026-12-01T10:00:00Z')
  }),
  ...champs
})

describe('un paquet relu', () => {
  it('un paquet construit se relit ; sans dossier ni plan aussi', () => {
    expect(lirePaquet(JSON.parse(JSON.stringify(paquet())))).toMatchObject({ ok: true })
    const nu = construirePaquet({
      depart: 'a',
      conversations: [fil('a')],
      poste: 'P',
      maintenant: 1
    })
    expect(nu.plans).toEqual([])
    expect('dossier' in nu).toBe(false)
    expect(lirePaquet(nu)).toEqual({ ok: true, paquet: nu })
  })

  it.each<[unknown, RegExp]>([
    [null, /pas un fil exporté/],
    [[], /pas un fil exporté/],
    [{ ...paquet(), format: 'autre' }, /pas un fil exporté/],
    [{ ...paquet(), version: 2 }, /format 2, attendu 1/],
    [{ ...paquet(), conversations: 'x' }, /sans fil lisible/],
    [{ ...paquet(), conversations: [] }, /sans fil lisible/],
    [{ ...paquet(), conversations: [null] }, /sans fil lisible/],
    [{ ...paquet(), conversations: [{ id: 3, messages: [] }] }, /abîmé/],
    [{ ...paquet(), conversations: [{ id: 'a' }] }, /abîmé/],
    [{ ...paquet(), plans: {} }, /plans du paquet illisibles/],
    [{ ...paquet(), plans: [3] }, /plans du paquet illisibles/],
    [{ ...paquet(), depart: 3 }, /fil de départ manque/],
    [{ ...paquet(), depart: 'conv-9' }, /fil de départ manque/],
    [{ ...paquet(), conversations: [fil('conv-1'), fil('conv-1')] }, /deux fois le même fil/]
  ])('refusé avec sa raison (%#)', (brut, dit) => {
    const lu = lirePaquet(brut)
    expect(lu.ok).toBe(false)
    expect((lu as { erreur: string }).erreur).toMatch(dit)
  })
})

describe('un paquet importé sur un autre poste', () => {
  const ids = new Map([
    ['conv-1', 'conv-11'],
    ['conv-2', 'conv-12'],
    ['conv-3', 'conv-13']
  ])
  const importer = (p: PaquetDeFil, dossierLocal?: string): ReturnType<typeof preparerImport> =>
    preparerImport(p, { ids, dossierLocal, maintenant: 99, planIdLibre: (id) => `${id}-ici` })
  const seul = (champs: object, dossierLocal?: string): Conversation =>
    importer(paquet({ conversations: [fil('conv-1', champs)], plans: [] }), dossierLocal)
      .conversations[0]

  it('les identifiants suivent partout, sauf ceux qui ne sont pas du paquet', () => {
    expect(remplacerLesIds('conv-1, conv-10 et conv-2', ids)).toBe('conv-11, conv-10 et conv-12')
    const { conversations, plans } = importer(paquet())
    expect(conversations.map((c) => [c.id, c.title, c.updatedAt])).toEqual([
      ['conv-11', 'Suite de conv-11', 99],
      ['conv-12', 'Suite de conv-12', 99],
      ['conv-13', 'Suite de conv-13', 99]
    ])
    expect(plans[0]).toMatchObject({ id: 'plan-1-ici', chef: 'conv-11' })
    expect(plans[0].lots[0].demande).toBe('suite de conv-11')
    expect(() => importer(paquet({ conversations: [fil('conv-7')] }))).toThrow(/aucun id réservé/)
  })

  it('un lot non publié est à reprendre, un lot fini reste fini', () => {
    const [importe] = importer(paquet()).plans
    expect(importe.statut).toBe('interrompu')
    expect(importe.raison).toContain('importé du poste de PC-A (export du 2026-12-01)')
    expect(importe.lots.map((l) => [l.etat, l.fil])).toEqual([
      ['fait', 'conv-12'],
      ['interrompu', 'conv-13'],
      ['interrompu', 'conv-12'],
      ['a-faire', undefined]
    ])
    expect(importe.lots[1].tour).toBeUndefined()
    expect('repriseEnFile' in importe.lots[1]).toBe(false)
    expect(importe.lots[1].raison).toContain('son travail non publié y est resté')
    const orphelin = plan({ lots: [{ rang: 1, etat: 'fait', fil: 'conv-77' }] })
    expect(importer(paquet({ plans: [orphelin] })).plans[0].lots[0].fil).toBeUndefined()
  })

  it('un plan arrêté garde son statut et dit où il en était ; un plan fini ne change pas', () => {
    const statut = (s: string): PlanDeLots =>
      importer(paquet({ plans: [plan({ statut: s, raison: 'avant' })] })).plans[0]
    expect(statut('arrete').statut).toBe('arrete')
    expect(statut('arrete').raison).toMatch(/PC-A .*où il était .* : vérifie/)
    expect(statut('termine')).toMatchObject({ statut: 'termine', raison: 'avant' })
  })

  it('les messages gardent leur ordre et leur lien, un tour coupé est marqué coupé', () => {
    const lu = seul({
      messages: [
        { role: 'user', content: 'vois conv-1', ts: 1, messageId: 'a' },
        {
          role: 'assistant',
          content: '',
          ts: 2,
          messageId: 'b',
          parentMessageId: 'a',
          status: 'streaming',
          turnConversationId: 'conv-1'
        },
        { role: 'user', content: 'x', ts: 3, parentMessageId: 'inconnu' }
      ]
    }).messages
    expect(lu[0]).toMatchObject({ content: 'vois conv-11', messageId: 'message-conv-11-1' })
    expect(lu[1]).toMatchObject({ parentMessageId: 'message-conv-11-1', status: 'interrupted' })
    expect('turnConversationId' in lu[1]).toBe(false)
    expect('parentMessageId' in lu[2]).toBe(false)
    expect('status' in lu[2]).toBe(false)
  })

  it('les réglages du fil suivent, et rien n’est inventé quand ils manquent', () => {
    const reglages = {
      categorie: 'C',
      surlignee: true,
      prive: true,
      modeleChoisi: 'm',
      uiGenerative: true,
      origineTitre: 'auto'
    }
    expect(seul(reglages)).toMatchObject(reglages)
    expect(Object.keys(seul({})).sort()).toEqual(
      ['createdAt', 'id', 'messages', 'provider', 'schemaVersion', 'title', 'updatedAt'].sort()
    )
  })

  it('le dossier du fil se retrouve sous le dossier de ce poste', () => {
    expect(rebaser('D:\\Projet', 'd:/projet/', 'E:\\Ici\\')).toBe('E:\\Ici')
    expect(rebaser('D:/Projet/src', 'D:\\Projet', 'E:\\Ici')).toBe('E:\\Ici\\src')
    expect(rebaser('D:\\Projet2', 'D:\\Projet', 'E:\\Ici')).toBeUndefined()
    expect(seul({ projectPath: 'D:\\Projet\\src' }, 'E:\\Ici').projectPath).toBe('E:\\Ici\\src')
    expect(seul({ projectPath: 'D:\\Projet\\src' }).projectPath).toBe('D:\\Projet\\src')
    expect(seul({ projectPath: 'C:\\Ailleurs' }, 'E:\\Ici').projectPath).toBe('C:\\Ailleurs')
    expect(seul({}, 'E:\\Ici').projectPath).toBeUndefined()
    const copie = { chemin: 'X:\\copie', dossierAvant: 'D:\\Projet', depot: 'D:\\Projet' }
    expect(seul({ projectPath: 'X:\\copie', copieDuFil: copie }, 'E:\\Ici').projectPath).toBe(
      'E:\\Ici'
    )
    const interne = 'D:\\Projet\\.autowin-data\\copies\\a'
    expect(seul({ projectPath: interne }, 'E:\\Ici').projectPath).toBe('E:\\Ici')
  })
})

describe('les consignes écrites pendant un tour', () => {
  it('chaque dépôt crée son fichier au besoin, et le solde ne rend que ce qui n’a pas été lu', () => {
    const journal = cheminJournalOrientations(join(dossier(), 'neuf'))
    expect(solderOrientationsDuFil('conv-1', ['a'], 'tour', undefined, journal)).toEqual(['a'])
    deposerOrientationDuFil('conv-1', 'a', { coupe: true }, undefined, journal)
    deposerOrientationDuFil('conv-1', 'b', undefined, undefined, journal)
    deposerDonneeDuFil('conv-1', 'c', undefined, journal)
    const lignes = readFileSync(journal, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lignes.slice(-3).map((l) => [l.fil, l.texte, l.coupe])).toEqual([
      ['conv-1', 'a', true],
      ['conv-1', 'b', undefined],
      ['conv-1', 'c', undefined]
    ])
    expect(solderOrientationsDuFil('conv-1', ['a', 'b'], 'tour', undefined, journal)).toEqual([
      'a',
      'b'
    ])
    expect(readFileSync(journal, 'utf8').trim().split('\n').length).toBeGreaterThan(lignes.length)
    expect(solderOrientationsDuFil('conv-1', [], 'tour', undefined, journal)).toEqual([])
  })

  it('un journal illisible se dit, sans perdre la file', () => {
    const dit = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const journal = join(dossier(), 'journal')
    mkdirSync(journal)
    deposerOrientationDuFil('conv-1', 'a', undefined, undefined, journal)
    deposerDonneeDuFil('conv-1', 'a', undefined, journal)
    expect(solderOrientationsDuFil('conv-1', ['a'], 'rendue', undefined, journal)).toEqual(['a'])
    expect(dit).toHaveBeenCalledTimes(3)
  })

  it('l’avis cite chaque consigne non traitée, et se tait sinon', () => {
    expect(avisOrientationsTardives([' ', ''])).toBeUndefined()
    const avis = avisOrientationsTardives([' un\ndeux ', '', 'trois'])
    expect(avis).toContain('> un\n> deux\n> trois\n')
    expect(avecAvisEnTete('compte', avis)).toBe(`${avis}\n\ncompte`)
    expect(avecAvisEnTete('compte', undefined)).toBe('compte')
  })
})

describe('la demande encore ouverte d’une conversation', () => {
  const run = (statut: string, besoin: string, suite = ''): string =>
    `status: ${statut}\n\n## Besoin\n${besoin}\n\n## Suite\n${suite}`
  const lu = (path: string, content: string): { path: string; content: string } => ({
    path,
    content
  })
  const A = 'corrige src/absent/a.ts:1'

  it('le besoin et le statut se lisent dans le compte rendu, et nulle part ailleurs', () => {
    expect(besoinDuRun(run('red', 'fais ça', 'autre'))).toBe('fais ça')
    expect(besoinDuRun('## Besoin\nseul')).toBe('seul')
    expect(besoinDuRun('rien')).toBe('')
    expect(statutDuRun('a\n Status : RED\n')).toBe('red')
    expect(statutDuRun(`${'\n'.repeat(13)}status: red`)).toBe('red')
    expect(statutDuRun(`${'\n'.repeat(14)}status: red`)).toBe('')
  })

  it('le dernier compte rendu qui nomme une cible compte ; une demande tenue ferme tout', () => {
    expect(
      contratDepuisRuns([
        lu('r/un/RUN.md', run('red', A)),
        lu('r/deux/RUN.md', run('red', 'continue'))
      ])
    ).toEqual({
      cibles: ['src/absent/a.ts'],
      source: 'r/un/RUN.md',
      statut: 'red',
      rang: 2,
      omises: 0
    })
    for (const statut of ['green', 'degraded-closed'])
      expect(contratDepuisRuns([lu('a', run('red', A)), lu('b', run(statut, 'x'))])).toBeUndefined()
    const abandon = lu('b', `${run('green', 'x')}\nabandonné : l’app s’est arrêtée`)
    expect(contratDepuisRuns([lu('a', run('red', A)), abandon])?.rang).toBe(2)
    expect(contratDepuisRuns([lu('a', run('red', 'corrige dist/x/a.ts:1'))])).toBeUndefined()
    expect(contratDepuisRuns([])).toBeUndefined()
  })

  it('cinq cibles au plus sont citées, les autres sont comptées', () => {
    const cibles = (n: number): string =>
      Array.from({ length: n }, (_, i) => `corrige src/absent/f${i}.ts:1`).join('\n')
    const cinq = contratDepuisRuns([lu('r/un/RUN.md', run('red', cibles(5)))])
    const six = contratDepuisRuns([lu('r/un/RUN.md', run('', cibles(6)))])
    expect([cinq?.cibles.length, cinq?.omises]).toEqual([5, 0])
    expect([six?.cibles.length, six?.omises]).toEqual([5, 1])
    expect(noteContratPourJuge('continue', cinq)).not.toContain('autres cibles')
    expect(noteContratPourJuge('continue', cinq)).toContain(
      'un, clôture « red », 1 run(s) en arrière'
    )
    expect(noteContratPourJuge('continue', six)).toContain('(et 1 autres cibles')
    expect(noteContratPourJuge('continue', six)).toContain('« inconnue »')
    expect(noteContratPourJuge(A, six)).toBeUndefined()
    expect(noteContratPourJuge('continue', undefined)).toBeUndefined()
    expect(noteContratPourJuge('continue', { ...six!, cibles: [] })).toBeUndefined()
  })

  it('se relit sur le disque ; un nom qui sort du dossier ou un dossier absent ne rend rien', () => {
    const racine = dossier()
    const deposer = (nom: string, contenu: string): void => {
      mkdirSync(join(racine, 'conv-1', nom), { recursive: true })
      writeFileSync(join(racine, 'conv-1', nom, 'RUN.md'), contenu)
    }
    deposer('un', run('red', A))
    mkdirSync(join(racine, 'conv-1', 'vide'))
    writeFileSync(join(racine, 'conv-1', 'note.txt'), 'x')
    expect(contratDeLaConversation('conv-1', racine)?.cibles).toEqual(['src/absent/a.ts'])
    expect(contratDeLaConversation('../conv-1', racine)).toBeUndefined()
    expect(contratDeLaConversation('conv-2', racine)).toBeUndefined()
    writeFileSync(join(racine, 'conv-3'), 'pas un dossier')
    expect(contratDeLaConversation('conv-3', racine)).toBeUndefined()
  })
})
