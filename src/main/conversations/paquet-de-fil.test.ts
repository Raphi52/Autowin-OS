import { describe, expect, it } from 'vitest'
import type { Conversation } from '../store/conversations'
import { coutDuPlan, type LotDuPlan, type PlanDeLots } from '../../shared/plan-de-lots'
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

/*
 * Le paquet d'export d'un fil et de son plan de lots, sans disque ni store : ce que l'import doit
 * changer pour que le fil vive sur un AUTRE poste (ids, dossier, ce qui tournait), et ce qu'il garde.
 */

const lot = (rang: number, etat: LotDuPlan['etat'], fil?: string): LotDuPlan => ({
  rang,
  titre: `Lot ${rang}`,
  demande: `/build lot ${rang}, écris à conv-10 en fin de lot`,
  fichiers: [`src/lot${rang}.ts`],
  critere: 'le test du lot passe',
  apres: [],
  etat,
  ...(fil ? { fil } : {})
})

const plan = (lots: LotDuPlan[], extra: Partial<PlanDeLots> = {}): PlanDeLots => ({
  id: 'plan-abc',
  chef: 'conv-10',
  cle: 'cle',
  titre: 'Refonte',
  parallele: 2,
  plafondTours: 10,
  toursLances: 3,
  statut: 'en-cours',
  avertissements: [],
  creeLe: 1,
  lots,
  decisions: [{ texte: 'le lot 2 (conv-12) garde le socle', de: 'chef', le: 2 }],
  ...extra
})

const fil = (id: string, extra: Partial<Conversation> = {}): Conversation => ({
  schemaVersion: 3,
  id,
  title: `Fil ${id}`,
  provider: 'claude',
  messages: [
    { messageId: `message-${id}-1`, role: 'user', content: `je suis ${id}`, ts: 1 },
    {
      messageId: `message-${id}-2`,
      parentMessageId: `message-${id}-1`,
      role: 'assistant',
      content: `réponse, voir conv-11 et conv-12`,
      ts: 2,
      status: 'completed'
    }
  ],
  projectPath: 'D:\\MonDepot',
  createdAt: 1,
  updatedAt: 2,
  ...extra
})

const paquetDe = (
  p: PlanDeLots,
  fils: Conversation[],
  extra: Partial<PaquetDeFil> = {}
): PaquetDeFil => ({
  ...construirePaquet({
    depart: 'conv-10',
    conversations: fils,
    plan: p,
    dossier: { chemin: 'D:\\MonDepot', commit: 'a'.repeat(40), distants: [] },
    depenses: { 'conv-10': 5, 'conv-11': 20, 'conv-12': 7 },
    poste: 'raphael',
    maintenant: Date.UTC(2026, 11, 4)
  }),
  ...extra
})

describe('membresDuPaquet', () => {
  const p = plan([lot(1, 'fait', 'conv-11'), lot(2, 'en-cours', 'conv-12'), lot(3, 'a-faire')])

  it('emporte le chef et chaque fil de lot ouvert, depuis le chef comme depuis un lot', () => {
    expect(membresDuPaquet('conv-10', [p]).fils).toEqual(['conv-10', 'conv-11', 'conv-12'])
    expect(membresDuPaquet('conv-12', [p]).fils).toEqual(['conv-10', 'conv-11', 'conv-12'])
  })

  it('un fil hors de tout plan part seul ; un plan remplacé ne compte pas', () => {
    expect(membresDuPaquet('conv-99', [p])).toEqual({ fils: ['conv-99'] })
    const remplace = { ...p, id: 'plan-vieux', statut: 'remplace' as const }
    expect(membresDuPaquet('conv-10', [p, remplace]).plan?.id).toBe('plan-abc')
  })

  it('nomme les lots dont le travail reste sur le poste d’export', () => {
    expect(lotsNonPublies(p).map((l) => l.rang)).toEqual([2])
  })
})

describe('remplacerLesIds et rebaser', () => {
  it('réécrit en une seule passe : un id neuf égal à un ancien n’est pas réécrit deux fois', () => {
    const ids = new Map([
      ['conv-10', 'conv-11'],
      ['conv-11', 'conv-12']
    ])
    expect(remplacerLesIds('conv-10 puis conv-11, pas conv-110', ids)).toBe(
      'conv-11 puis conv-12, pas conv-110'
    )
  })

  it('rebase un chemin sous le dossier d’origine, casse ignorée, et laisse les autres', () => {
    expect(rebaser('d:\\mondepot\\src', 'D:\\MonDepot', 'C:\\Arthur\\Depot')).toBe(
      'C:\\Arthur\\Depot\\src'
    )
    expect(rebaser('D:/MonDepot', 'D:\\MonDepot\\', 'C:\\Arthur\\Depot')).toBe('C:\\Arthur\\Depot')
    expect(rebaser('D:\\MonDepotBis', 'D:\\MonDepot', 'C:\\X')).toBeUndefined()
  })
})

describe('lirePaquet', () => {
  const bon = paquetDe(plan([lot(1, 'fait', 'conv-11')]), [fil('conv-10'), fil('conv-11')])

  it('accepte un paquet bien formé', () => {
    expect(lirePaquet(JSON.parse(JSON.stringify(bon))).ok).toBe(true)
  })

  it.each([
    ['un autre fichier JSON', { profiles: [] }, 'pas un fil exporté'],
    ['une autre version', { ...bon, version: 2 }, 'autre version'],
    ['sans fil', { ...bon, conversations: [] }, 'sans fil'],
    ['fil de départ absent', { ...bon, depart: 'conv-404' }, 'départ'],
    ['fil en double', { ...bon, conversations: [fil('conv-10'), fil('conv-10')] }, 'deux fois']
  ])('refuse %s', (_cas, brut, motif) => {
    const r = lirePaquet(brut)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.erreur).toContain(motif)
  })
})

describe('preparerImport', () => {
  const ids = new Map([
    ['conv-10', 'conv-500'],
    ['conv-11', 'conv-501'],
    ['conv-12', 'conv-502']
  ])
  const source = plan([lot(1, 'fait', 'conv-11'), lot(2, 'en-cours', 'conv-12'), lot(3, 'a-faire')])
  const chef = fil('conv-10', {
    claudeAccountId: 'compte-de-raphael',
    runPaths: ['D:\\MonDepot\\RUN.md'],
    copieDuFil: {
      chemin: 'D:\\x\\.autowin-data\\copies\\conv-10',
      depot: 'D:\\MonDepot',
      dossierAvant: 'D:\\MonDepot'
    }
  })
  const enCours = fil('conv-12', {
    projectPath: 'D:\\x\\.autowin-data\\copies\\conv-12',
    copieDuFil: {
      chemin: 'D:\\x\\.autowin-data\\copies\\conv-12',
      depot: 'D:\\MonDepot',
      dossierAvant: 'D:\\MonDepot'
    }
  })
  enCours.messages[1] = { ...enCours.messages[1], status: 'streaming' }
  const paquet = paquetDe(source, [chef, fil('conv-11'), enCours])
  const prepare = preparerImport(paquet, {
    ids,
    dossierLocal: 'C:\\Arthur\\Depot',
    maintenant: 9,
    planIdLibre: (id) => id
  })
  const parId = new Map(prepare.conversations.map((c) => [c.id, c]))

  it('donne à chaque fil son id d’ici, des ids de message neufs, et réécrit les mentions', () => {
    expect([...parId.keys()]).toEqual(['conv-500', 'conv-501', 'conv-502'])
    const c = parId.get('conv-500')!
    expect(c.messages.map((m) => m.messageId)).toEqual(['message-conv-500-1', 'message-conv-500-2'])
    expect(c.messages[1].parentMessageId).toBe('message-conv-500-1')
    expect(c.messages[0].content).toBe('je suis conv-500')
    expect(c.messages[1].content).toBe('réponse, voir conv-501 et conv-502')
  })

  it('laisse ce qui ne vaut que sur le poste d’origine et rebase le dossier', () => {
    const c = parId.get('conv-500')!
    expect(c.claudeAccountId).toBeUndefined()
    expect(c.copieDuFil).toBeUndefined()
    expect(c.runPaths).toBeUndefined()
    expect(c.projectPath).toBe('C:\\Arthur\\Depot')
    // Un lot qui travaillait dans sa copie revient au dossier, rebasé lui aussi.
    expect(parId.get('conv-502')!.projectPath).toBe('C:\\Arthur\\Depot')
  })

  it('un tour qui s’écrivait à l’export arrive interrompu', () => {
    expect(parId.get('conv-502')!.messages[1].status).toBe('interrupted')
  })

  it('pose le plan interrompu, ses fils et ses textes réécrits, le lot en cours à reprendre', () => {
    const [p] = prepare.plans
    expect(p.chef).toBe('conv-500')
    expect(p.statut).toBe('interrompu')
    expect(p.raison).toContain('importé du poste de raphael (export du 2026-12-04)')
    expect(p.lots.map((l) => [l.rang, l.etat, l.fil])).toEqual([
      [1, 'fait', 'conv-501'],
      [2, 'interrompu', 'conv-502'],
      [3, 'a-faire', undefined]
    ])
    expect(p.lots[1].raison).toContain('non publié')
    expect(p.lots[0].demande).toContain('écris à conv-500')
    expect(p.decisions?.[0].texte).toBe('le lot 2 (conv-502) garde le socle')
  })

  it('garde la dépense du poste d’origine dans le coût du plan', () => {
    const [p] = prepare.plans
    expect(p.depenseAvantImport).toEqual({ lotsUsd: 27, chefUsd: 5 })
    // Ici, rien n'est encore dépensé : le chef lit quand même ce que le plan a coûté.
    expect(coutDuPlan(p, () => undefined)).toEqual({ lotsUsd: 27, chefUsd: 5 })
    expect(coutDuPlan(p, (f) => (f === 'conv-500' ? 1 : 2))).toEqual({ lotsUsd: 31, chefUsd: 6 })
  })

  it('un plan déjà importé une fois cumule sa dépense d’avant, et prend un id libre', () => {
    const repasse = paquetDe({ ...source, depenseAvantImport: { lotsUsd: 100, chefUsd: 10 } }, [
      chef,
      fil('conv-11'),
      enCours
    ])
    const [p] = preparerImport(repasse, {
      ids,
      maintenant: 9,
      planIdLibre: () => 'plan-neuf'
    }).plans
    expect(p.id).toBe('plan-neuf')
    expect(p.depenseAvantImport).toEqual({ lotsUsd: 127, chefUsd: 15 })
  })

  it('sans dossier choisi, les chemins restent ceux du paquet', () => {
    const sans = preparerImport(paquet, { ids, maintenant: 9, planIdLibre: (id) => id })
    expect(sans.conversations[0].projectPath).toBe('D:\\MonDepot')
  })

  it('un plan arrêté le reste, mais sa raison dit d’où il vient et quoi faire', () => {
    const arrete = paquetDe(
      plan([lot(1, 'en-cours', 'conv-11')], {
        statut: 'arrete',
        raison: 'arrêté par l’utilisateur : aucun nouveau lot ne part, les lots en cours finissent.'
      }),
      [chef, fil('conv-11')]
    )
    const [p] = preparerImport(arrete, { ids, maintenant: 9, planIdLibre: (id) => id }).plans
    expect(p.statut).toBe('arrete')
    expect(p.raison).toBe(
      'importé du poste de raphael (export du 2026-12-04), où il était arrêté : vérifie que ton dossier a le code du plan, puis reprends-le avec le bouton « Reprendre ».'
    )
    expect(p.lots[0].etat).toBe('interrompu')
  })

  it('un plan fini n’est pas rouvert', () => {
    const fini = paquetDe(plan([lot(1, 'fait', 'conv-11')], { statut: 'termine' }), [
      chef,
      fil('conv-11')
    ])
    const [p] = preparerImport(fini, { ids, maintenant: 9, planIdLibre: (id) => id }).plans
    expect(p.statut).toBe('termine')
  })
})
