import { join } from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ControleDesGroupes, EntreeEnGroupe } from './entree-groupee'

/**
 * Qui passe seul, qui passe en groupe, et à qui revient chaque issue, l'entrée groupée étant doublée.
 * Les vrais dépôts : `entree-groupee.test.ts`.
 */
const groupes = vi.hoisted(() => ({ entrer: vi.fn(), lire: vi.fn(), controler: vi.fn() }))
vi.mock('./entree-groupee', () => ({
  faireEntrerEnsemble: groupes.entrer,
  lireLesGroupesNotes: groupes.lire,
  controlerUnGroupeCoupe: groupes.controler
}))
const { cleDuProjet, EntreesDuProjet, FileParCle } = await import('./file-par-projet')

const unTour = (): Promise<void> => new Promise((suite) => setTimeout(suite))
const CONTROLE: ControleDesGroupes = {
  controler: async () => ({ statut: 'vert' }) as never,
  journal: 'journal'
}
/** Un travail groupable, qui n'est reconnu que par lui-même. */
const groupe = (repo: string): EntreeEnGroupe<string> => ({
  repo,
  poser: async () => undefined,
  entrer: async () => undefined,
  avertir: (resultat) => resultat
})

beforeEach(() => {
  vi.resetAllMocks()
  groupes.lire.mockResolvedValue([])
})

/** Des entrées retenues derrière un premier geste : elles arrivent donc toutes avant leur tour. */
async function ensemble(
  entrees: InstanceType<typeof EntreesDuProjet>,
  travaux: Parameters<InstanceType<typeof EntreesDuProjet>['entrer']>[1][]
): Promise<PromiseSettledResult<unknown>[]> {
  let finir!: () => void
  void entrees.passer(['p'], () => new Promise<void>((suite) => (finir = suite)))
  const attendus = Promise.allSettled(travaux.map((travail) => entrees.entrer('p', travail)))
  await unTour()
  finir()
  const issues = await attendus
  // La file se vide : un travail déjà passé avec un autre ne doit pas repasser à son propre tour.
  await entrees.passer(['p'], async () => undefined)
  return issues
}

describe('FileParCle', () => {
  it('la fin du premier ne libère pas la clé que le deuxième tient', async () => {
    const file = new FileParCle()
    let finir!: () => void
    const premier = file.passer(['a'], async () => undefined)
    const deuxieme = file.passer(['a'], () => new Promise<void>((suite) => (finir = suite)))
    await premier
    await unTour()
    const troisieme = vi.fn(async () => undefined)
    const fin = file.passer(['a'], troisieme)
    await unTour()
    expect(troisieme).not.toHaveBeenCalled()
    finir()
    await Promise.all([deuxieme, fin])
    expect(troisieme).toHaveBeenCalledTimes(1)
  })
})

describe('EntreesDuProjet — entrer', () => {
  it('sans contrôle commun, chacun passe seul, une fois, dans l’ordre', async () => {
    const seuls: string[] = []
    const issues = await ensemble(
      new EntreesDuProjet(),
      ['a', 'b'].map((nom) => ({
        entrerSeul: async () => seuls.push(nom),
        groupe: groupe('depot') as never
      }))
    )
    expect(seuls).toEqual(['a', 'b'])
    expect(issues.map((issue) => issue.status)).toEqual(['fulfilled', 'fulfilled'])
    expect(groupes.entrer).not.toHaveBeenCalled()
  })

  it('un seul groupable parmi ceux qui attendent : pas de groupe', async () => {
    const entrees = new EntreesDuProjet()
    entrees.brancherLeControle(CONTROLE)
    const issues = await ensemble(entrees, [
      { entrerSeul: async () => 'a', groupe: groupe('depot') as never },
      { entrerSeul: async () => 'b' }
    ])
    expect(issues.map((issue) => (issue as { value: unknown }).value)).toEqual(['a', 'b'])
    expect(groupes.entrer).not.toHaveBeenCalled()
  })

  it('en groupe : chacun reçoit SON issue, et celui qui n’est pas entré repasse seul', async () => {
    const entrees = new EntreesDuProjet()
    entrees.brancherLeControle(CONTROLE)
    const [a, b, c] = [groupe('depot'), groupe('depot'), groupe('depot')]
    groupes.entrer.mockImplementation(async (_groupables, _controle, faits) => {
      faits.set(a, { resultat: 'a en groupe' })
      faits.set(b, { erreur: new Error('b refusé') })
    })
    const seuls: string[] = []
    const travail = (nom: string, sien: EntreeEnGroupe<string>) => ({
      entrerSeul: async () => {
        seuls.push(nom)
        return `${nom} seul`
      },
      groupe: sien as never
    })
    const issues = await ensemble(entrees, [travail('a', a), travail('b', b), travail('c', c)])
    expect(groupes.entrer).toHaveBeenCalledTimes(1)
    expect(groupes.entrer.mock.calls[0][0]).toEqual([a, b, c])
    expect(issues).toEqual([
      { status: 'fulfilled', value: 'a en groupe' },
      { status: 'rejected', reason: new Error('b refusé') },
      { status: 'fulfilled', value: 'c seul' }
    ])
    expect(seuls).toEqual(['c'])
  })

  it('un groupe qui tombe en panne est signalé, et chacun passe seul', async () => {
    const alerte = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const entrees = new EntreesDuProjet()
    entrees.brancherLeControle(CONTROLE)
    groupes.entrer.mockRejectedValue(new Error('note impossible'))
    const issues = await ensemble(entrees, [
      { entrerSeul: async () => 'a', groupe: groupe('depot') as never },
      { entrerSeul: async () => Promise.reject(new Error('b')), groupe: groupe('depot') as never }
    ])
    expect(issues).toEqual([
      { status: 'fulfilled', value: 'a' },
      { status: 'rejected', reason: new Error('b') }
    ])
    expect(alerte.mock.calls[0]?.[0]).toContain('entrée groupée impossible')
    alerte.mockRestore()
  })
})

describe('EntreesDuProjet — les lots de plan et les autres fils', () => {
  const avecDesLots = (): InstanceType<typeof EntreesDuProjet> => {
    const entrees = new EntreesDuProjet()
    entrees.brancherLeControle(CONTROLE)
    entrees.brancherLesLots({
      estUnLot: (fil) => fil.startsWith('lot'),
      enCours: (cle) => cle === 'p'
    })
    return entrees
  }
  const du = (fil: string, seuls: string[], pendant?: () => void) => ({
    entrerSeul: async () => {
      seuls.push(fil)
      pendant?.()
      return fil
    },
    groupe: { ...groupe('depot'), fil } as never
  })

  it('les lots entrent ensemble et d’abord, sans la suite entière due à l’autre fil', async () => {
    const seuls: string[] = []
    const issues = await ensemble(avecDesLots(), [
      du('chat', seuls),
      du('lot-1', seuls),
      du('lot-2', seuls)
    ])
    expect(groupes.entrer).toHaveBeenCalledTimes(1)
    expect(groupes.entrer.mock.calls[0][0].map(({ fil }: { fil: string }) => fil)).toEqual([
      'lot-1',
      'lot-2'
    ])
    expect(seuls).toEqual(['lot-1', 'lot-2', 'chat'])
    expect(issues.map((issue) => (issue as { value: unknown }).value)).toEqual([
      'chat',
      'lot-1',
      'lot-2'
    ])
  })

  it('un lot arrivé pendant l’entrée des lots passe aussi avant l’autre fil, une seule fois', async () => {
    const entrees = avecDesLots()
    const seuls: string[] = []
    const tardifs: Promise<unknown>[] = []
    const arrive = (fil: string, pendant?: () => void): void => {
      tardifs.push(entrees.entrer('p', du(fil, seuls, pendant)))
    }
    await ensemble(entrees, [
      du('chat', seuls),
      du('lot-1', seuls, () => arrive('lot-2', () => arrive('lot-3')))
    ])
    await Promise.all(tardifs)
    await entrees.passer(['p'], async () => undefined)
    expect(seuls).toEqual(['lot-1', 'lot-2', 'chat', 'lot-3'])
  })

  it('un lot se juge toujours avant la file, un fil hors plan seulement si des lots y travaillent', () => {
    const entrees = avecDesLots()
    expect(entrees.seJugeAvantLaFile('p', 'chat')).toBe(true)
    expect(entrees.seJugeAvantLaFile('p', 'lot-1')).toBe(true)
    expect(entrees.seJugeAvantLaFile('autre', 'lot-1')).toBe(true)
    expect(entrees.seJugeAvantLaFile('autre', 'chat')).toBe(false)
    expect(new EntreesDuProjet().seJugeAvantLaFile('p', 'chat')).toBe(false)
  })
})

describe('EntreesDuProjet — les groupes coupés par une fermeture', () => {
  it('chacun est contrôlé à son tour dans la file de son projet, et la reprise attend la fin', async () => {
    const entrees = new EntreesDuProjet()
    entrees.brancherLeControle(CONTROLE)
    const depot = join('absent', 'depot')
    groupes.lire.mockResolvedValue([{ fichier: 'note.json', repo: depot }])
    let finirAvant!: () => void
    void entrees.passer(
      [cleDuProjet(depot)],
      () => new Promise<void>((suite) => (finirAvant = suite))
    )
    let finirControle!: () => void
    groupes.controler.mockReturnValue(new Promise<void>((suite) => (finirControle = suite)))
    const annoncer = vi.fn()
    let reprise = false
    const fin = entrees.reprendreLesGroupesCoupes(annoncer).then(() => (reprise = true))
    await unTour()
    expect(groupes.controler).not.toHaveBeenCalled()
    finirAvant()
    await unTour()
    expect(groupes.controler.mock.calls).toEqual([['note.json', CONTROLE.controler, annoncer]])
    expect(reprise).toBe(false)
    finirControle()
    await fin
    expect(groupes.lire.mock.calls).toEqual([['journal']])
  })

  it('sans contrôle, rien n’est lu ; un journal illisible est signalé sans bloquer le démarrage', async () => {
    const alerte = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const entrees = new EntreesDuProjet()
    await entrees.reprendreLesGroupesCoupes(vi.fn())
    expect(groupes.lire).not.toHaveBeenCalled()
    entrees.brancherLeControle(CONTROLE)
    groupes.lire.mockRejectedValue(new Error('EACCES'))
    await entrees.reprendreLesGroupesCoupes(vi.fn())
    expect(alerte.mock.calls[0]?.[0]).toContain('reprise des entrées groupées impossible')
    alerte.mockRestore()
  })
})

describe('cleDuProjet', () => {
  it('un dossier disparu garde une clé à lui', () => {
    const [un, deux] = ['un', 'deux'].map((nom) => cleDuProjet(join('Z:/absent', nom)))
    expect(un).toMatch(/absent.un$/iu)
    expect(deux).not.toBe(un)
  })
})
