import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { configureAutowinAppDataBase } from '../app/app-data'
import { outilsDuChat } from '../chat/chat-mcp'
import { AppCommandBus, CATALOG } from './commands'
import { cheminJournalMessagesFils } from '../conversations/messages-entre-fils-app'
import { CoordinateurDesPlans } from '../orchestration/plans-de-lots-app'
import { outilsPublies } from '../skills/skill-node-mcp'
import { lignesDuJournal } from '../../shared/messages-entre-fils'

/*
 * Le vrai bus et le vrai coordinateur gardent le fil de l'appel comme chef. Un simple texte
 * de réussite ne prouve rien, même s'il cite un code de sortie. Il reste à recevoir par le chef.
 */
let base: string
const maintenant = Date.now()

function banc(): {
  bus: AppCommandBus
  coord: CoordinateurDesPlans
  lances: Array<{ fil: string; prompt: string }>
} {
  const depot = process.cwd()
  const fils: Array<{ id: string; projectPath: string; updatedAt: number; messages: [] }> = [
    { id: 'conv-A', projectPath: depot, updatedAt: maintenant, messages: [] }
  ]
  const os = {
    executionWorkspace: depot,
    conversations: { get: (id: string) => fils.find((f) => f.id === id), listResumes: () => fils },
    registry: { ids: () => ['claude'] },
    roles: { all: () => ({}), getBinding: () => ({ provider: 'claude' }) },
    runsWithGate: () => [],
    budget: () => ({ spent: 0 })
  }
  const bus = new AppCommandBus(os as never, () => undefined)
  const lances: Array<{ fil: string; prompt: string }> = []
  let n = 0
  const coord = new CoordinateurDesPlans({
    jugerPlan: async () => ({ ok: true, detail: 'Parcours complet vérifié.' }),
    creerFil: (chef) => {
      const id = `conv-L${++n}`
      fils.push({
        id,
        projectPath: fils.find((f) => f.id === chef)?.projectPath ?? depot,
        updatedAt: Date.now(),
        messages: []
      })
      return id
    },
    lancer: async (fil, prompt) => {
      lances.push({ fil, prompt })
      return { ok: true, turnId: `t-${fil}` }
    },
    tourActif: () => false,
    existe: (fil) => fils.some((f) => f.id === fil),
    ecrire: (de, a, texte) => bus.ecrireDepuisLeFil(de, a, texte),
    stockage: { lire: () => '', ecrire: () => undefined }
  })
  bus.plansDeLots = coord
  return { bus, coord, lances }
}

const plan = {
  titre: 'Démo',
  parallele: 2,
  lots: [
    {
      titre: 'Un',
      demande: '/build lot un',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: ['a.ts']
    },
    {
      titre: 'Deux',
      demande: '/build lot deux',
      critere: 'le résultat se constate et ses tests passent',
      fichiers: ['b.ts']
    }
  ]
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'bus-plan-lots-'))
  configureAutowinAppDataBase(base)
})
afterEach(() => {
  configureAutowinAppDataBase(undefined)
  rmSync(base, { recursive: true, force: true })
})

describe('plan_de_lots par le bus', () => {
  it('est un outil natif du chat', () => {
    expect(CATALOG.some((c) => c.name === 'plan_de_lots')).toBe(true)
    expect(outilsDuChat(CATALOG)).toContain('plan_de_lots')
  })

  // Lot 2 : sans annonce dans la description, l'agent du chef ignore que le champ existe.
  it('la description annonce le champ « apres » (dépendance explicite entre lots)', () => {
    const outil = CATALOG.find((c) => c.name === 'plan_de_lots')
    expect(outil?.description).toMatch(/« apres »/)
    expect(outil?.args?.plan).toMatch(/"apres"/)
  })

  it('annonce au chef les contrôles par lot, les anomalies et le seul juge final', () => {
    const { bus } = banc()
    const [outil] = outilsPublies(
      { exec: bus.exec.bind(bus) as never, catalogue: () => bus.catalog() },
      { outils: ['plan_de_lots'], refus: () => '' }
    )
    const { description, inputSchema } = outil
    const args = inputSchema.properties
    expect(description).toMatch(/contrôles automatiques.*dépendants/i)
    expect(description).toMatch(/chef.*uniquement en cas d.anomalie/i)
    expect(description).toMatch(/un seul juge IA.*fin du plan/i)
    expect(args.plan.description).toMatch(/critere.*juge final/i)
    expect(args.action.description).toMatch(/anomalie/i)
    expect(args.action).toMatchObject({ enum: expect.arrayContaining(['bloquer']) })
    expect(args.motif.description).toContain('1000')
    expect(args.preuve.description).toMatch(/juge final/i)
    const texte = [description, ...Object.values(args).map((a) => a.description)].join(' ')
    expect(texte).not.toMatch(/réveil à chaque|tu recevras le lot|réveille.*à chaque fin/i)
  })

  it('trois refus successifs sur le dernier lot ne lancent pas un quatrième essai', async () => {
    const { bus, coord, lances } = banc()
    const contexte =
      'But : livrer la version locale. ' +
      'Résultats intermédiaires. '.repeat(24) +
      'Fin de nuit visée 07:00 Paris.'
    await bus.exec('plan_de_lots', { plan: { ...plan, contexte } }, 'conv-A')
    await coord.surFinDeTour('conv-L1', { ok: true, orchestrationReussie: true })
    for (const pic of [301, 282, 283]) {
      await coord.surFinDeTour('conv-L2', { ok: true, texte: 'Contrôle du seuil, code 2.' })
      const refus = await bus.exec(
        'plan_de_lots',
        { action: 'refuser', lot: 2, motif: `Pic de ${pic} Mo. Seuil de 150 Mo dépassé.` },
        'conv-A'
      )
      expect(refus.ok).toBe(true)
      await coord.surFinDeTour('conv-A', { ok: true })
    }
    expect(lances.filter((l) => l.fil === 'conv-L2')).toHaveLength(3)
    const reveils = lances.filter((l) => l.fil === 'conv-A')
    expect(reveils).toHaveLength(3)
    expect(reveils[0].prompt).toContain('Fin de nuit visée 07:00 Paris.')
    expect(reveils.at(-1)?.prompt).toContain('Fin de nuit visée 07:00 Paris.')
    expect(reveils.at(-1)?.prompt).toContain('sans relance')
    const p = coord.plans()[0]
    expect(p).toMatchObject({ statut: 'bloque', toursLances: 4 })
    expect(p.lots[1]).toMatchObject({ etat: 'echec', raison: expect.stringContaining('283 Mo') })
    expect(p.jugementFinal).toBeUndefined()
    const doublon = { ...plan.lots[1], titre: 'Encore un essai' }
    const ajout = await bus.exec(
      'plan_de_lots',
      { action: 'ajouter', plan: { lots: [doublon] } },
      'conv-A'
    )
    expect(ajout.ok).toBe(false)
    expect(coord.plans()[0]).toEqual(p)
    expect((await bus.exec('plan_de_lots', { action: 'relancer', lot: 2 }, 'conv-A')).ok).toBe(
      false
    )
    expect((await coord.relancer('conv-A', 2, p.id)).ok).toBe(true)
    expect(coord.plans()[0].lots[1].etat).toBe('en-cours')
  })

  it('le chef peut signaler une impasse dès la première réception sans réveil ni fausse réussite', async () => {
    const { bus, coord, lances } = banc()
    await bus.exec('plan_de_lots', { plan }, 'conv-A')
    await coord.surFinDeTour('conv-L1', { ok: true })
    const motif = 'La fenêtre de travail est terminée, le contrôle échoue encore.'
    const r = await bus.exec('plan_de_lots', { action: 'bloquer', lot: 1, motif }, 'conv-A')
    expect(r.ok).toBe(true)
    await coord.surFinDeTour('conv-A', { ok: true })
    expect(coord.plans()[0].lots.map((l) => l.etat)).toEqual(['echec', 'en-cours'])
    expect(lances.map((l) => l.fil)).toEqual(['conv-L1', 'conv-L2', 'conv-A'])
    expect(r.data).toMatchObject({ detail: expect.stringContaining('sans relance') })
    const distinct = { ...plan.lots[0], demande: 'Vérifier la navigation au clavier.' }
    const ajout = await bus.exec(
      'plan_de_lots',
      { action: 'ajouter', plan: { lots: [distinct] } },
      'conv-A'
    )
    expect(ajout.ok).toBe(true)
    expect(coord.plans()[0].lots[2].etat).toBe('en-cours')
  })

  it('« apres » sans contrôle automatique réussi, le dépendant attend la réception du chef', async () => {
    const { bus, coord, lances } = banc()
    const ordonne = {
      titre: 'Ordre',
      lots: [
        {
          titre: 'Un',
          demande: '/build lot un',
          critere: 'le résultat se constate et ses tests passent',
          fichiers: ['a.ts']
        },
        {
          titre: 'Deux',
          demande: '/build lot deux',
          critere: 'le résultat se constate et ses tests passent',
          fichiers: ['b.ts'],
          apres: [1]
        }
      ]
    }
    const r = await bus.exec('plan_de_lots', { plan: ordonne }, 'conv-A')
    expect(r.ok).toBe(true)
    await coord.accepter('conv-A', (r.data as { plan: { id: string } }).plan.id)
    expect(lances.map((l) => l.fil)).toEqual(['conv-L1'])
    await coord.surFinDeTour('conv-L1', { ok: true, texte: 'Lot un fait, code 0.' })
    expect(lances.map((l) => l.fil)).not.toContain('conv-L2')
    // La réception passe par l'outil du chef, comme son agent l'appelle.
    const recu = await bus.exec(
      'plan_de_lots',
      {
        action: 'valider',
        lot: 1,
        ecart: 'aucun',
        preuve: 'capture lue : le résultat tient son critère'
      },
      'conv-A'
    )
    expect(recu.ok).toBe(true)
    expect(lances.map((l) => l.fil)).toContain('conv-L2')
  })

  it('sans coordinateur câblé : refus lisible', async () => {
    const bus = new AppCommandBus(
      { conversations: { get: () => undefined } } as never,
      () => undefined
    )
    const r = await bus.exec('plan_de_lots', { plan }, 'conv-A')
    expect(r.ok).toBe(false)
    expect(r.error).toMatch(/non câblé/)
  })

  // Depuis le 2026-10-27 (« je ne veux pas avoir à confirmer, je veux que ça se lance tout
  // seul »), le dépôt par l'agent VAUT lancement : plus de clic « Lancer le plan » à attendre.
  it('déposer lance aussitôt, un succès sans preuve automatique remonte au fil de l’appel', async () => {
    const { bus, coord, lances } = banc()
    const r = await bus.exec('plan_de_lots', { plan, chef: 'conv-pirate' }, 'conv-A')
    expect(r.ok).toBe(true)
    expect(coord.plans()[0].chef).toBe('conv-A')
    expect(lances.map((l) => l.fil)).toEqual(['conv-L1', 'conv-L2'])
    await coord.surFinDeTour('conv-L1', { ok: true, texte: 'Lot un fait, code 0.' })
    const messages = lignesDuJournal(readFileSync(cheminJournalMessagesFils(), 'utf8')).filter(
      (l) => l.type === 'message'
    )
    expect(messages).toHaveLength(1)
    expect(messages[0]).toMatchObject({ a: 'conv-A', de: { fil: 'conv-L1' }, nature: 'info' })
    expect(String(messages[0].texte)).toContain('Lot un fait, code 0.')
  })

  // 2026-10-29 : la réponse du chef à un lot bloqué, envoyée en ORDRE, relance le lot
  // par le coordinateur — sans « relancer » à part, et sans second agent dans le fil du lot.
  it('l’ordre du chef au fil d’un lot bloqué le relance ; un ordre d’un autre fil part tel quel', async () => {
    const { bus, coord, lances } = banc()
    await bus.exec('plan_de_lots', { plan }, 'conv-A')
    await coord.surFinDeTour('conv-L1', {
      ok: true,
      texte: '⛔ Bloqué : j’attends la réponse du chef'
    })
    expect(coord.plans()[0].lots[0].etat).toBe('attend-chef')
    const toursAvant = coord.plans()[0].toursLances
    const reveils: Array<{ fil: string; prompt: string }> = []
    bus.tourDeChatActif = () => false
    bus.lancerDansConversation = async (fil, prompt) => {
      reveils.push({ fil, prompt })
      return { ok: true, turnId: `ordre-${reveils.length}` }
    }
    const r = await bus.exec(
      'ecrire_a_un_fil',
      { destinataire: 'conv-L1', texte: 'Le module s’appelle carte.ts.', nature: 'ordre' },
      'conv-A'
    )
    expect(r.ok).toBe(true)
    expect(r.data).toMatchObject({ nature: 'ordre', reveil: 'lance' })
    expect(reveils).toHaveLength(1)
    expect(reveils[0].fil).toBe('conv-L1')
    expect(reveils[0].prompt).toMatch(/^Ordre de conv-A /)
    expect(reveils[0].prompt).toContain('Le module s’appelle carte.ts.')
    expect(reveils[0].prompt).toMatch(/Ce fil fait le lot 1 sur 2 du plan « Démo »/)
    expect(coord.plans()[0].lots[0]).toMatchObject({ etat: 'en-cours', tour: 'ordre-1' })
    expect(coord.plans()[0].toursLances).toBe(toursAvant + 1)
    expect(lances.filter((l) => l.fil === 'conv-L1')).toHaveLength(1)
    // Jumeau : un ordre du lot 2 vers le lot 1 n'est pas une réponse du chef — rien n'est ajouté.
    await coord.surFinDeTour('conv-L1', { ok: true, tour: 'ordre-1', texte: '⛔ Bloqué : encore' })
    await bus.exec(
      'ecrire_a_un_fil',
      { destinataire: 'conv-L1', texte: 'Regarde mon fichier b.ts.', nature: 'ordre' },
      'conv-L2'
    )
    expect(reveils).toHaveLength(2)
    expect(reveils[1].prompt).not.toMatch(/Ce fil fait le lot/)
    expect(coord.plans()[0].lots[0].etat).toBe('echec')
  })

  // plan-9691af36 (2026-12-14) : arrivé au plafond, le lot qui attendait le chef ne pouvait plus
  // repartir ; « rallonger » accordait le tour manquant. Sans plafond (2026-12-19), l'ordre suffit.
  it('au-delà de l’ancien plafond, l’ordre du chef relance le lot en attente ; « rallonger » n’existe plus', async () => {
    const { bus, coord } = banc()
    // Un chef qui a appris l'ancien champ l'envoie encore : le plan part, l'avertissement le dit.
    const depot = await bus.exec('plan_de_lots', { plan: { ...plan, plafondTours: 2 } }, 'conv-A')
    expect(depot.ok).toBe(true)
    expect(JSON.stringify(depot.data)).toContain('« plafondTours » ignoré')
    await coord.surFinDeTour('conv-L1', {
      ok: true,
      texte: '⛔ Bloqué : j’attends la réponse du chef'
    })
    await coord.surFinDeTour('conv-L2', { ok: true, orchestrationReussie: true })
    expect(coord.plans()[0]).toMatchObject({ statut: 'en-cours', toursLances: 2 })
    const reveils: string[] = []
    bus.tourDeChatActif = () => false
    bus.lancerDansConversation = async (fil) => {
      reveils.push(fil)
      return { ok: true, turnId: `ordre-${reveils.length}` }
    }
    const ordre = { destinataire: 'conv-L1', texte: 'Quota libre, reprends.', nature: 'ordre' }
    await bus.exec('ecrire_a_un_fil', ordre, 'conv-A')
    expect(reveils).toEqual(['conv-L1'])
    expect(coord.plans()[0]).toMatchObject({ toursLances: 3, lots: [{ etat: 'en-cours' }, {}] })
    const rallonge = await bus.exec('plan_de_lots', { action: 'rallonger', tours: 1 }, 'conv-A')
    expect(rallonge.ok).toBe(false)
  })
})

/*
 * Un remake en 18 lots découpé par couches (outils, logique, serveur, écrans, note) : rien de
 * jugeable par l'utilisateur avant la moitié du plan, et la comparaison avec l'original au lot 13.
 * Le seul critère de découpe que l'outil donnait au chef était « des fichiers séparés ».
 */
describe('plan_de_lots — découper pour juger tôt', () => {
  it('le schéma du plan demande un résultat jugeable dans le premier tiers des lots', () => {
    const plan = CATALOG.find((c) => c.name === 'plan_de_lots')?.args?.plan ?? ''
    expect(plan).toMatch(/premier tiers des lots/)
    expect(plan).toMatch(/jugeable par l’utilisateur/)
  })

  // Un premier lot « composants + première page » a fait attendre six lots d'écran, qui n'avaient
  // besoin que des composants : la page et ses tests les retenaient pour rien.
  it('le schéma du plan met la base commune seule dans son lot, la première page à part', () => {
    const plan = CATALOG.find((c) => c.name === 'plan_de_lots')?.args?.plan ?? ''
    expect(plan).toMatch(/base que plusieurs lots attendent[^;]*SEULE dans son lot/)
    expect(plan).toMatch(/premier écran qui s’en sert est un lot à part/)
  })

  // Entrée qui doit faire échouer ce test si la correction était fausse : omettre ou fausser l'une
  // des 7 limites dans la description de `plan_de_lots`, ou dépasser 1 000 caractères.
  it('la description annonce toutes les limites exactes et reste sous 1 000 caractères', () => {
    const outil = CATALOG.find((c) => c.name === 'plan_de_lots')
    const desc = outil?.description ?? ''
    expect(desc.length).toBeLessThan(1000)
    expect(desc).toMatch(/titre\s*<=\s*80/)
    expect(desc).toMatch(/contexte\s*80\s*[-–]\s*3\s?000/)
    expect(desc).toMatch(/demande\s*<=\s*4\s?000/)
    expect(desc).toMatch(/critere\s*20\s*[-–]\s*600/)
    expect(desc).toMatch(/decision\s*<=\s*600/)
    expect(desc).toMatch(/30\s+décisions\s+max/)
    expect(desc).toMatch(/40\s+fichiers\s+max/)
    expect(outil?.args?.remplace ?? '').toMatch(/tous les lots nommés ont fini est retirée/)
    expect(desc).toMatch(/« clore »/)
    expect(outil?.argsTypes?.action).toMatchObject({ enum: expect.arrayContaining(['clore']) })
  })

  it('action « clore » au site d’appel : clôt les lots ouverts sans lancer les dépendants', async () => {
    const { bus, coord, lances } = banc()
    const ordonne = {
      titre: 'Ordre',
      lots: [
        {
          titre: 'Un',
          demande: '/build lot un',
          critere: 'le résultat se constate et ses tests passent',
          fichiers: ['a.ts']
        },
        {
          titre: 'Deux',
          demande: '/build lot deux',
          critere: 'le résultat se constate et ses tests passent',
          fichiers: ['b.ts'],
          apres: [1]
        }
      ]
    }
    await bus.exec('plan_de_lots', { plan: ordonne }, 'conv-A')
    await coord.surFinDeTour('conv-L1', { ok: false, erreur: 'panne sous-agent' })
    const clos = await bus.exec(
      'plan_de_lots',
      {
        action: 'clore',
        ecart: 'aucun',
        preuve: 'les deux lots ont été finis directement et vérifiés (code 0).'
      },
      'conv-A'
    )
    expect(clos.ok).toBe(true)
    expect(lances.map((l) => l.fil)).not.toContain('conv-L2')
    expect(coord.plans()[0].lots[1].fil).toBeUndefined()
    expect(coord.plans()[0].jugementFinal?.etat).toBe('accepte')
    expect(coord.plans()[0].statut).toBe('termine')
    expect(coord.plans()[0].lots.every((l) => l.etat === 'fait')).toBe(true)
  })
})
