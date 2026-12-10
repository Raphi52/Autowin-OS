import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: { getPath: () => 'C:\\inexistant', isPackaged: false },
  ipcMain: { handle: () => undefined }
}))
vi.mock('./ipc-senders', () => ({ assertTrustedRendererSender: () => undefined }))

import { ConversationStore } from '../store/conversations'
import { CoordinateurDesPlans } from '../orchestration/plans-de-lots-app'
import type { LotDuPlan, PlanDeLots } from '../../shared/plan-de-lots'
import { lirePaquet } from '../conversations/paquet-de-fil'
import {
  decoderPaquet,
  dossierLocalSansDemander,
  encoderPaquet,
  etatDuCode,
  importerPaquet,
  nomDuFichier,
  preparerExport,
  texteDuFilRecu,
  type GitDuPoste
} from './export-de-fil'

/*
 * ALLER-RETOUR ENTRE DEUX POSTES : un plan de lots exporté chez Raphaël, importé chez un collègue
 * dont le store a DÉJÀ des fils aux mêmes numéros. Vrais stores, vrai coordinateur des plans,
 * fichier réellement encodé puis relu ; seul git est simulé.
 */

const SHA = 'c0ffee'.padEnd(40, '0')

/** Un git simulé : `reponses` dit, pour chaque commande, ce qu'elle rend (`null` : code non nul). */
function gitSimule(reponses: (args: readonly string[], appels: string[]) => string | null): {
  git: GitDuPoste
  appels: string[]
} {
  const appels: string[] = []
  return {
    appels,
    git: async (_dossier, args) => {
      appels.push(args.join(' '))
      const r = reponses(args, appels)
      if (r === null) throw new Error(`git ${args.join(' ')} : code 1`)
      return r
    }
  }
}

const gitDeRaphael = gitSimule((args) => {
  const cmd = args.join(' ')
  if (cmd === 'rev-parse HEAD') return `${SHA}\n`
  if (cmd === 'rev-parse --abbrev-ref HEAD') return 'main\n'
  if (cmd === 'remote -v')
    return 'partage\t//serveur/depots/Depot.git (fetch)\npartage\t//serveur/depots/Depot.git (push)\n'
  if (cmd.startsWith('branch -r --contains')) return '  partage/main\n'
  return null
}).git

const lot = (rang: number, etat: LotDuPlan['etat'], fil?: string): LotDuPlan => ({
  rang,
  titre: `Lot ${rang}`,
  demande: `/build lot ${rang}`,
  fichiers: [`src/lot${rang}.ts`],
  critere: 'le test du lot passe',
  apres: [],
  etat,
  ...(fil ? { fil } : {})
})

/** Le poste de Raphaël : un chef, deux lots ouverts (un fait, un en cours), un lot à faire. */
function posteDeRaphael(): { store: ConversationStore; plan: PlanDeLots; chef: string } {
  const store = new ConversationStore(() => 1_000)
  const chef = store.create({
    title: 'Refonte complète',
    provider: 'claude',
    projectPath: 'D:\\MonDepot'
  })
  const lot1 = store.create({
    title: 'Lot 1/3 — Socle',
    provider: 'claude',
    projectPath: 'D:\\MonDepot'
  })
  const lot2 = store.create({
    title: 'Lot 2/3 — Écrans',
    provider: 'claude',
    projectPath: 'D:\\MonDepot'
  })
  store.append(chef.id, { role: 'user', content: 'Découpe la refonte en lots.' })
  store.append(chef.id, {
    role: 'assistant',
    content: `Lot 1 reçu (${lot1.id}) ; ${lot2.id} tourne encore.`
  })
  store.append(lot1.id, { role: 'user', content: 'Fais le socle.' })
  store.append(lot2.id, { role: 'user', content: 'Fais les écrans.' })
  const plan: PlanDeLots = {
    id: 'plan-abc',
    chef: chef.id,
    cle: 'cle',
    titre: 'Refonte complète',
    parallele: 2,
    plafondTours: 6,
    toursLances: 2,
    statut: 'en-cours',
    avertissements: [],
    creeLe: 1,
    lots: [lot(1, 'fait', lot1.id), lot(2, 'en-cours', lot2.id), lot(3, 'a-faire')]
  }
  return { store, plan, chef: chef.id }
}

/** Le poste du collègue : ses propres fils (mêmes numéros), et un plan qui porte déjà `plan-abc`. */
function posteDuCollegue(): {
  store: ConversationStore
  coord: CoordinateurDesPlans
  lancements: string[]
  siens: string[]
} {
  const store = new ConversationStore(() => 2_000)
  const siens = [1, 2, 3].map((n) => store.create({ title: `À lui ${n}`, provider: 'claude' }).id)
  const lancements: string[] = []
  let contenu = JSON.stringify({
    version: 1,
    plans: [
      {
        id: 'plan-abc',
        chef: siens[0],
        cle: 'autre',
        titre: 'Son plan à lui',
        parallele: 1,
        plafondTours: 2,
        toursLances: 0,
        statut: 'termine',
        avertissements: [],
        creeLe: 1,
        lots: [lot(1, 'fait', siens[1])]
      }
    ]
  })
  const coord = new CoordinateurDesPlans({
    creerFil: (_chef, titre) => store.create({ title: titre, provider: 'claude' }).id,
    lancer: async (fil) => {
      lancements.push(fil)
      return { ok: true, turnId: `tour-${fil}` }
    },
    tourActif: () => false,
    existe: (f) => Boolean(store.get(f)),
    ecrire: () => undefined,
    stockage: { lire: () => contenu, ecrire: (c) => (contenu = c) },
    nouvelId: () => 'neuf0001',
    journaliser: () => undefined
  })
  return { store, coord, lancements, siens }
}

async function exporter(): Promise<{ octets: Buffer; chef: string; store: ConversationStore }> {
  const { store, plan, chef } = posteDeRaphael()
  const pret = await preparerExport(
    {
      fil: (f) => store.get(f),
      plans: () => [plan],
      depenseDuFil: (f) => (f === chef ? 4 : 30),
      dossierDuFil: (c) => c.projectPath,
      git: gitDeRaphael,
      poste: 'raphael',
      maintenant: () => Date.UTC(2026, 11, 4)
    },
    // Depuis un LOT : l'export emporte quand même le plan entier.
    plan.lots[1].fil!
  )
  if (!pret.ok) throw new Error(pret.raison)
  expect(pret.pousse).toBe(true)
  return { octets: await encoderPaquet(pret.paquet), chef, store }
}

describe('export puis import d’un fil et de son plan de lots', () => {
  it('le collègue retrouve le fil chef, ses lots et l’avancement, sous des ids à lui', async () => {
    const { octets } = await exporter()
    const lecture = lirePaquet(await decoderPaquet(octets))
    expect(lecture.ok).toBe(true)
    if (!lecture.ok) return
    expect(lecture.paquet.conversations).toHaveLength(3)
    expect(lecture.paquet.dossier).toMatchObject({ commit: SHA, branche: 'main' })

    const collegue = posteDuCollegue()
    const { git } = gitSimule((args) => (args.join(' ').startsWith('merge-base') ? '' : ''))
    const r = await importerPaquet(
      { store: collegue.store, coordinateur: collegue.coord, git, maintenant: () => 3_000 },
      lecture.paquet,
      'C:\\Arthur\\Depot'
    )
    expect(r).toMatchObject({ ok: true, fils: 3, poste: 'raphael', code: 'a-jour' })
    if (!r.ok) return
    // Le fil de départ est le lot exporté, sous un id neuf ; aucun fil du collègue n'est touché.
    expect(collegue.siens).not.toContain(r.depart)
    expect(collegue.siens.map((id) => collegue.store.get(id)?.title)).toEqual([
      'À lui 1',
      'À lui 2',
      'À lui 3'
    ])
    const vue = collegue.coord.planDuFil(r.depart)
    expect(vue?.role).toBe('enfant')
    const plan = vue!.plan
    expect(plan.id).toBe('plan-neuf0001')
    expect(plan.statut).toBe('interrompu')
    expect(plan.depenseAvantImport).toEqual({ lotsUsd: 60, chefUsd: 4 })
    const chef = collegue.store.get(plan.chef)!
    expect(chef.projectPath).toBe('C:\\Arthur\\Depot')
    // Le chef cite ses lots par leurs ids D'ICI.
    const [, lot2] = plan.lots.map((l) => l.fil)
    expect(chef.messages[1].content).toBe(
      `Lot 1 reçu (${plan.lots[0].fil}) ; ${lot2} tourne encore.`
    )
    expect(plan.lots.map((l) => l.etat)).toEqual(['fait', 'interrompu', 'a-faire'])

    // « Reprendre » relance le lot interrompu DANS son fil importé, et ouvre le lot à faire.
    const repris = await collegue.coord.reprendre(plan.chef, plan.id)
    expect(repris.ok).toBe(true)
    expect(collegue.lancements[0]).toBe(lot2)
    expect(collegue.lancements).toHaveLength(2)
    expect(collegue.store.get(collegue.lancements[1])?.title).toBe('Lot 3/3 — Lot 3')
  })

  it('un fil que le disque refuserait annule TOUT l’import, fils réservés compris', async () => {
    const { octets } = await exporter()
    const lecture = lirePaquet(await decoderPaquet(octets))
    if (!lecture.ok) throw new Error(lecture.erreur)
    const abime = lecture.paquet.conversations[2]
    abime.messages = [{ ...abime.messages[0], role: 'robot' as 'user' }]
    const collegue = posteDuCollegue()
    const avant = collegue.store.listResumes().length
    const r = await importerPaquet(
      {
        store: collegue.store,
        coordinateur: collegue.coord,
        git: gitSimule(() => null).git,
        maintenant: () => 3_000
      },
      lecture.paquet,
      undefined
    )
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.raison).toContain('illisible')
    expect(collegue.store.listResumes()).toHaveLength(avant)
    expect(collegue.coord.plans().map((p) => p.id)).toEqual(['plan-abc'])
  })
})

describe('etatDuCode', () => {
  it('dit « à jour » quand la branche contient le commit', async () => {
    const { git } = gitSimule(() => '')
    expect(await etatDuCode('C:\\d', SHA, git)).toBe('a-jour')
  })

  it('ramène le commit par un fetch, et dit qu’il reste à tirer dans la branche', async () => {
    const { git, appels } = gitSimule((args, faits) => {
      const cmd = args.join(' ')
      if (cmd === 'rev-parse --git-dir') return '.git'
      if (cmd.startsWith('merge-base')) return null
      if (cmd.startsWith('cat-file')) return faits.includes('fetch --all --quiet') ? '' : null
      return ''
    })
    expect(await etatDuCode('C:\\d', SHA, git)).toBe('a-tirer')
    expect(appels).toContain('fetch --all --quiet')
  })

  it('dit « manquant » quand aucun distant ne l’a, « inconnu » hors git ou sans commit noté', async () => {
    const absent = gitSimule((args) =>
      args.join(' ') === 'rev-parse --git-dir' ? '.git' : args[0] === 'fetch' ? '' : null
    )
    expect(await etatDuCode('C:\\d', SHA, absent.git)).toBe('manquant')
    expect(await etatDuCode('C:\\d', SHA, gitSimule(() => null).git)).toBe('inconnu')
    expect(await etatDuCode('C:\\d', undefined, gitSimule(() => '').git)).toBe('inconnu')
  })
})

describe('decoderPaquet', () => {
  it('relit un paquet compressé comme un JSON en clair, BOM compris', async () => {
    const paquet = { format: 'autowin-fil-exporte', version: 1 }
    expect(await decoderPaquet(await encoderPaquet(paquet as never))).toEqual(paquet)
    const clair = Buffer.from(String.fromCharCode(0xfeff) + JSON.stringify(paquet), 'utf8')
    expect(await decoderPaquet(clair)).toEqual(paquet)
  })
})

describe('nomDuFichier', () => {
  it('garde le titre, sans les caractères que Windows refuse', () => {
    expect(nomDuFichier('Plan : « tout » / v2?')).toBe('Plan « tout » v2.autowin-fil')
    expect(nomDuFichier('  ')).toBe('fil.autowin-fil')
  })
})

describe('dossierLocalSansDemander — un fil reçu d’un collègue, sans personne pour choisir', () => {
  const depot = { chemin: 'D:\\Projet-Factures', distants: [] } as unknown as Parameters<
    typeof dossierLocalSansDemander
  >[0]
  it('le même chemin s’il existe ici', () => {
    expect(dossierLocalSansDemander(depot, [], (c) => c === 'D:\\Projet-Factures')).toBe(
      'D:\\Projet-Factures'
    )
  })
  it('sinon un dossier de projet déjà connu du poste, au même nom', () => {
    const connus = ['C:\\Code\\autre', 'E:\\dev\\projet-factures\\']
    expect(dossierLocalSansDemander(depot, connus, (c) => c.startsWith('E:'))).toBe(
      'E:\\dev\\projet-factures\\'
    )
  })
  it('sinon aucun : le fil garde le chemin d’origine', () => {
    expect(dossierLocalSansDemander(depot, ['C:\\Code\\autre'], () => false)).toBeUndefined()
    expect(dossierLocalSansDemander(undefined, ['C:\\x'], () => true)).toBeUndefined()
  })
})

describe('texteDuFilRecu', () => {
  it('dit d’où vient le fil reçu, ou pourquoi il n’est pas entré', () => {
    const ok = {
      ok: true as const,
      depart: 'conv-9',
      fils: 1,
      poste: 'alice',
      code: 'inconnu' as const
    }
    expect(texteDuFilRecu({ compte: 'alice', id: 'a', titre: 'Export', resultat: ok })).toBe(
      'Fil « Export » reçu de alice : il est dans ta liste.'
    )
    expect(
      texteDuFilRecu({
        compte: 'alice',
        id: 'a',
        titre: 'Export',
        resultat: { ok: false, raison: 'disque plein' }
      })
    ).toBe('Fil « Export » envoyé par alice, non importé : disque plein')
  })
})
