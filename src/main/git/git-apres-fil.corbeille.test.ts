/**
 * L'ACCORD D'ENVOI D'UN LOT DONT LE FIL CHEF EST À LA CORBEILLE. Mesuré le 27/12/2026 : le chef
 * supprimé, le commit de son lot n'était plus « réclamé par aucun fil qui peut publier », et toute la
 * branche `main` du dépôt restait bloquée. Vraie corbeille, sur un vrai disque.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { ConversationStore } from '../store/conversations'
import { attendreEcrituresConversations, persistConversations } from '../store/conversations-disk'
import { CorbeilleDesConversations, dossierDeCorbeille } from '../store/corbeille-conversations'
import { autorisationDuFil, classerCommitLocal } from './git-apres-fil'

// Le journal des saisies du poste n'a rien à dire sur des fils inventés.
vi.mock('../store/journal-saisie', async (importer) => ({
  ...(await importer<typeof import('../store/journal-saisie')>()),
  lireSaisies: () => []
}))

const racine = mkdtempSync(join(tmpdir(), 'aos-accord-corbeille-'))
afterAll(async () => {
  await attendreEcrituresConversations()
  rmSync(racine, { recursive: true, force: true })
})
let cas = 0

function poste(demandeDuChef: string, demandeDuLot?: string) {
  const path = join(racine, `${++cas}.json`)
  const store = new ConversationStore()
  persistConversations(store, path)
  const corbeille = new CorbeilleDesConversations({ store, path, effacerFichiers: () => undefined })
  const chef = store.create({ title: 'Chef', provider: 'claude' }).id
  const lot = store.create({ title: 'Lot', provider: 'claude' }).id
  store.append(chef, { role: 'user', content: demandeDuChef })
  if (demandeDuLot) store.append(lot, { role: 'user', content: demandeDuLot })
  const os = {
    autoCloseEnabled: () => true,
    gitApresFilActif: () => true,
    contextePublication: (fil: string) => (fil === lot ? { chef } : {}),
    conversations: store,
    filEnCorbeille: (fil: string) => corbeille.lire(fil)
  }
  const refus = (): string | undefined => autorisationDuFil(os, lot).refus
  return {
    store,
    corbeille,
    chef,
    lot,
    refusDuChef: (): string | undefined => autorisationDuFil(os, chef).refus,
    fichier: join(dossierDeCorbeille(path), `${chef}.json`),
    refus,
    /** Ce que la passe fait du commit du lot resté sur la branche locale. */
    classe: () =>
      classerCommitLocal(
        { sha: 'a'.repeat(40), sujet: 'feat: règles', porte: lot, parents: 1 },
        { filDuRun: () => undefined, publiable: () => !refus(), planEnCours: () => false }
      )
  }
}

describe('autorisationDuFil — le fil du commit est lui-même à la corbeille', () => {
  it('relit sa demande, jusqu’à ce qu’il soit effacé pour de bon', async () => {
    const p = poste('Corrige le panneau')
    expect(await p.corbeille.jeter(p.chef)).toBe(true)
    expect(p.refusDuChef()).toBeUndefined()
    await p.corbeille.effacer(p.chef)
    expect(p.refusDuChef()).toBeDefined()
  })

  it('garde son interdiction de publier', async () => {
    const p = poste('Corrige le panneau, sans push')
    await p.corbeille.jeter(p.chef)
    expect(p.refusDuChef()).toMatch(/interdite/)
  })

  it('garde l’interdiction d’un lot supprimé avec son chef', async () => {
    const p = poste('Refais le panneau', 'finalement ne pousse pas')
    await p.corbeille.jeter(p.chef)
    await p.corbeille.jeter(p.lot)
    expect(p.refus()).toMatch(/interdite/)
    expect(p.classe()).toBe('non')
  })
})

describe('autorisationDuFil — le fil chef est à la corbeille', () => {
  it('relit sa demande : le commit de son lot part comme avant la suppression', async () => {
    const p = poste('Lance ce que j’ai validé')
    expect(p.classe()).toBe('oui')
    expect(await p.corbeille.jeter(p.chef)).toBe(true)
    expect(p.store.get(p.chef)).toBeUndefined()
    expect(p.refus()).toBeUndefined()
    expect(p.classe()).toBe('oui')
  })

  it.each([
    ['par le chef', 'Refais le panneau, sans push', undefined],
    ['par le lot', 'Refais le panneau', 'finalement ne pousse pas']
  ])('garde le refus d’un envoi interdit %s', async (_cas, chef, lot) => {
    const p = poste(chef, lot)
    await p.corbeille.jeter(p.chef)
    expect(p.refus()).toMatch(/interdite/)
    expect(p.classe()).toBe('non')
  })

  it('refuse à nouveau dès que le chef est effacé pour de bon', async () => {
    const p = poste('Lance')
    await p.corbeille.jeter(p.chef)
    expect(p.classe()).toBe('oui')
    await p.corbeille.effacer(p.chef)
    expect(p.refus()).toBeDefined()
    expect(p.classe()).toBe('non')
  })

  it('refuse sur une copie illisible, même après une lecture réussie', async () => {
    const p = poste('Lance')
    await p.corbeille.jeter(p.chef)
    expect(p.classe()).toBe('oui')
    writeFileSync(p.fichier, '{ coupé')
    expect(p.classe()).toBe('non')
  })

  it('le fil restauré gagne : une interdiction écrite depuis s’applique', async () => {
    const p = poste('Lance')
    await p.corbeille.jeter(p.chef)
    expect(p.classe()).toBe('oui')
    expect(await p.corbeille.restaurer(p.chef)).toEqual({ ok: true })
    p.store.append(p.chef, { role: 'user', content: 'Ne pousse pas' })
    expect(p.refus()).toMatch(/interdite/)
  })
})
