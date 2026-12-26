import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ControlerUnArbre, VerdictDUnArbre } from '../store/controle-de-la-fusion-du-run'
import type { EntreeEnGroupe } from './entree-groupee'
import { EntreesDuProjet, type TravailAEntrer } from './file-par-projet'

vi.setConfig({ testTimeout: 180_000, hookTimeout: 180_000 })

const depots: string[] = []
afterEach(() => {
  for (const depot of depots.splice(0)) rmSync(depot, { recursive: true, force: true })
})

/**
 * Un vrai dépôt git, des travaux portés par des branches, et un contrôle dont le verdict se lit dans l'arbre
 * jugé. La porte de chaque travail recalcule sa fusion et refuse celle qui n'est pas attendue, comme `finalize`.
 */
class Banc {
  readonly repo = mkdtempSync(join(tmpdir(), 'entree-groupee-'))
  readonly file = new EntreesDuProjet()
  /** Les fichiers présents dans chaque arbre contrôlé, dans l'ordre. */
  readonly controles: string[][] = []
  pendantLeControle: (n: number) => void = () => {}
  avantLEntree: (nom: string) => void = () => {}
  dureeMs = 0

  constructor(private readonly verdict: (fichiers: string[], n: number) => VerdictDUnArbre) {
    depots.push(this.repo)
    this.git('init', '-q', '-b', 'main')
    this.git('config', 'user.email', 't@t')
    this.git('config', 'user.name', 'T')
    this.git('config', 'core.autocrlf', 'false')
    this.commit('base.txt', 'base\n')
    this.file.brancherLeControle(this.controler)
  }

  git(...args: string[]): string {
    return execFileSync('git', args, { cwd: this.repo, encoding: 'utf8' }).trim()
  }

  commit(fichier: string, contenu: string): void {
    writeFileSync(join(this.repo, fichier), contenu)
    this.git('add', '--', fichier)
    this.git('commit', '-q', '-m', fichier)
  }

  /** Une branche partie de main, qui écrit `fichier`. */
  travail(nom: string, fichier = `${nom}.txt`, contenu = `${nom}\n`): void {
    this.git('checkout', '-q', '-b', nom, 'main')
    this.commit(fichier, contenu)
    this.git('checkout', '-q', 'main')
  }

  readonly controler: ControlerUnArbre = async ({ arbre }) => {
    const fichiers = this.git('ls-tree', '--name-only', arbre).split('\n')
    const n = this.controles.push(fichiers)
    this.pendantLeControle(n)
    await new Promise((suite) => setTimeout(suite, this.dureeMs))
    return this.verdict(fichiers, n)
  }

  private fusion(tete: string, nom: string): string | undefined {
    try {
      return this.git('merge-tree', '--write-tree', tete, nom).split('\n')[0]
    } catch {
      return undefined
    }
  }

  private avancer(arbre: string, nom: string): string {
    this.avantLEntree(nom)
    if (this.fusion('HEAD', nom) !== arbre) return 'refaire'
    const commit = this.git('commit-tree', arbre, '-p', 'HEAD', '-p', nom, '-m', `entrée de ${nom}`)
    this.git('merge', '-q', '--ff-only', commit)
    return `entré ${nom}`
  }

  private readonly seul = async (nom: string): Promise<string> => {
    const arbre = this.fusion('HEAD', nom)
    if (!arbre) return `conflit ${nom}`
    const base = this.git('rev-parse', 'HEAD')
    const v = await this.controler({ repo: this.repo, base, arbre, fichiers: [] })
    return v.statut === 'vert' ? this.avancer(arbre, nom) : `${v.statut} ${nom}`
  }

  entree(nom: string, groupe: Partial<EntreeEnGroupe<string>> = {}): TravailAEntrer<string> {
    return {
      entrerSeul: () => this.seul(nom),
      groupe: {
        repo: this.repo,
        poser: async (tete) => {
          const arbre = this.fusion(tete, nom)
          if (!arbre) return undefined
          return { arbre, parent: nom, empreinte: this.git('rev-parse', `${nom}^{tree}`) }
        },
        entrer: async (arbre) => {
          const issue = this.avancer(arbre, nom)
          return issue === 'refaire' ? undefined : issue
        },
        avertir: (resultat, texte) => `${resultat} (${texte})`,
        ...groupe
      }
    }
  }

  /** Un premier travail occupe la file : ceux de `entrees` attendent ensemble. */
  async ensemble(entrees: TravailAEntrer<string>[]): Promise<string[]> {
    let liberer = (): void => {}
    const occupe = this.file.passer(['p'], () => new Promise<void>((s) => (liberer = s)))
    const issues = entrees.map((e) => this.file.entrer('p', e))
    await new Promise((s) => setTimeout(s))
    liberer()
    await occupe
    return Promise.all(issues)
  }

  /** Les titres entrés dans main par la première ligne de parents, du plus ancien au plus récent. */
  titres(): string[] {
    return this.git('log', '--first-parent', '--reverse', '--format=%s').split('\n')
  }
}

const VERT: VerdictDUnArbre = { statut: 'vert' }
const rougeAvec =
  (fautif: string) =>
  (fichiers: string[]): VerdictDUnArbre =>
    fichiers.includes(fautif) ? { statut: 'rouge', detail: fautif } : VERT

describe('les travaux qui attendent entrent ensemble', () => {
  it('trois en attente : un seul contrôle, de leur réunion, et trois commits distincts', async () => {
    const b = new Banc(() => VERT)
    for (const nom of ['un', 'deux', 'trois']) b.travail(nom)

    const issues = await b.ensemble(['un', 'deux', 'trois'].map((nom) => b.entree(nom)))

    expect(issues).toEqual(['entré un', 'entré deux', 'entré trois'])
    expect(b.controles).toEqual([['base.txt', 'deux.txt', 'trois.txt', 'un.txt']])
    expect(b.titres()).toEqual(['base.txt', 'entrée de un', 'entrée de deux', 'entrée de trois'])
  })

  it('un travail seul entre tout de suite, sans contrôle de groupe ni attente', async () => {
    const b = new Banc(() => VERT)
    b.travail('un')
    const poser = vi.fn()

    expect(await b.file.entrer('p', b.entree('un', { poser }))).toBe('entré un')

    expect(poser).not.toHaveBeenCalled()
    expect(b.controles).toHaveLength(1)
  })

  it('groupe rouge : le fautif seul est refusé, les autres entrent', async () => {
    const b = new Banc(rougeAvec('deux.txt'))
    for (const nom of ['un', 'deux', 'trois']) b.travail(nom)

    const issues = await b.ensemble(['un', 'deux', 'trois'].map((nom) => b.entree(nom)))

    expect(issues).toEqual(['entré un', 'rouge deux', 'entré trois'])
    expect(b.controles).toHaveLength(4)
    expect(b.titres()).toEqual(['base.txt', 'entrée de un', 'entrée de trois'])
  })

  it.each<[string, () => VerdictDUnArbre]>([
    ['rend indisponible', () => ({ statut: 'indisponible', detail: 'lanceur mort' })],
    [
      'plante',
      () => {
        throw new Error('contrôle mort')
      }
    ]
  ])('le contrôle du groupe %s : chacun repasse seul avec le sien', async (_nom, panne) => {
    const b = new Banc((_fichiers, n) => (n === 1 ? panne() : VERT))
    b.travail('un')
    b.travail('deux')

    expect(await b.ensemble([b.entree('un'), b.entree('deux')])).toEqual(['entré un', 'entré deux'])

    expect(b.controles).toHaveLength(3)
  })

  it('un travail en conflit sort du groupe, et passe seul ensuite sans rien perdre', async () => {
    const b = new Banc(() => VERT)
    b.travail('un', 'base.txt', 'version de un\n')
    b.travail('deux', 'base.txt', 'version de deux\n')
    b.travail('trois')

    const issues = await b.ensemble(['un', 'deux', 'trois'].map((nom) => b.entree(nom)))

    expect(issues).toEqual(['entré un', 'conflit deux', 'entré trois'])
    expect(b.controles).toHaveLength(1)
    expect(b.git('show', 'deux:base.txt')).toBe('version de deux')
  })

  it('un fichier visé modifié et non commité dans le dossier partagé : ce travail sort du groupe', async () => {
    const b = new Banc(() => VERT)
    for (const nom of ['un', 'deux', 'trois']) b.travail(nom)
    writeFileSync(join(b.repo, 'deux.txt'), 'brouillon de quelqu’un\n')

    const deux = { ...b.entree('deux'), entrerSeul: async () => 'refusé seul' }
    const issues = await b.ensemble([b.entree('un'), deux, b.entree('trois')])

    expect(issues).toEqual(['entré un', 'refusé seul', 'entré trois'])
    expect(b.controles).toEqual([['base.txt', 'trois.txt', 'un.txt']])
  })
})

describe('le contrôle du groupe sait de quels fils vient ce qui entre', () => {
  it.each([
    ['tous connus : il les reçoit', 'conv-2', ['conv-1', 'conv-2']],
    ['un seul inconnu : aucun, pour ne pas en taire un', undefined, undefined]
  ])('%s', async (_nom, filDeDeux, attendus) => {
    const b = new Banc(() => VERT)
    b.travail('un')
    b.travail('deux')
    const recus: unknown[] = []
    b.file.brancherLeControle(async (entree) => {
      recus.push('fils' in entree ? entree.fils : undefined)
      return VERT
    })

    await b.ensemble([
      b.entree('un', { fil: 'conv-1' }),
      b.entree('deux', filDeDeux ? { fil: filDeDeux } : {})
    ])

    expect(recus).toEqual([attendus])
  })
})

describe('rien n’entre sans contrôle', () => {
  it('main reçoit du code pendant le contrôle du groupe : chacun est recontrôlé', async () => {
    const b = new Banc(() => VERT)
    b.travail('un')
    b.travail('deux')
    b.pendantLeControle = (n) => n === 1 && b.commit('dehors.ts', 'export {}\n')

    expect(await b.ensemble([b.entree('un'), b.entree('deux')])).toEqual(['entré un', 'entré deux'])

    expect(b.controles).toHaveLength(3)
    expect(b.controles.slice(1).every((fichiers) => fichiers.includes('dehors.ts'))).toBe(true)
  })

  it('main ne reçoit qu’une documentation non testée : le vert du groupe est gardé', async () => {
    const b = new Banc(() => VERT)
    b.travail('un')
    b.travail('deux')
    b.pendantLeControle = () => b.commit('notes.md', '# notes\n')

    expect(await b.ensemble([b.entree('un'), b.entree('deux')])).toEqual(['entré un', 'entré deux'])

    expect(b.controles).toHaveLength(1)
    expect(existsSync(join(b.repo, 'notes.md'))).toBe(true)
  })

  it('un travail change pendant le contrôle : le vert du groupe ne vaut plus pour personne', async () => {
    const b = new Banc(() => VERT)
    b.travail('un')
    b.travail('deux')
    b.pendantLeControle = (n) => {
      if (n > 1) return
      b.git('checkout', '-q', 'deux')
      b.commit('ajout.txt', 'arrivé pendant le contrôle\n')
      b.git('checkout', '-q', 'main')
    }

    expect(await b.ensemble([b.entree('un'), b.entree('deux')])).toEqual(['entré un', 'entré deux'])

    expect(b.controles).toHaveLength(3)
    expect(b.controles[2]).toContain('ajout.txt')
  })

  it('un travail retiré pendant le contrôle : les autres repassent, contrôlés sans lui', async () => {
    const b = new Banc(() => VERT)
    b.travail('un')
    b.travail('deux')
    b.travail('trois')
    let retire = false
    b.pendantLeControle = () => (retire = true)
    const deux = b.entree('deux')
    const poser = deux.groupe!.poser
    deux.groupe!.poser = async (tete) => (retire ? undefined : poser(tete))
    deux.entrerSeul = async () => 'annulé'

    const issues = await b.ensemble([b.entree('un'), deux, b.entree('trois')])

    expect(issues).toEqual(['entré un', 'annulé', 'entré trois'])
    expect(b.controles).toHaveLength(3)
    expect(b.controles[2]).toEqual(['base.txt', 'trois.txt', 'un.txt'])
  })

  it('main avance entre deux entrées du groupe : les suivants repassent seuls, contrôlés', async () => {
    const b = new Banc(() => VERT)
    for (const nom of ['un', 'deux', 'trois']) b.travail(nom)
    let fois = 0
    b.avantLEntree = (nom) => {
      if (nom === 'deux' && fois++ === 0) b.commit('dehors.ts', 'export {}\n')
    }

    const issues = await b.ensemble(['un', 'deux', 'trois'].map((nom) => b.entree(nom)))

    expect(issues).toEqual(['entré un', 'entré deux', 'entré trois'])
    // Le groupe, la branche laissée avec « un » seul, puis « deux » et « trois » chacun.
    expect(b.controles).toHaveLength(4)
    expect(b.controles[3]).toContain('dehors.ts')
  })

  it.each([
    ['rouge : le compte rendu du travail entré le dit', true],
    ['vert : rien à dire', false]
  ])('un travail refusé au milieu, la branche sans lui est contrôlée — %s', async (_nom, rouge) => {
    const alerte = vi.spyOn(console, 'warn').mockImplementation(() => {})
    // « un » ne tient que si « deux » est là.
    const b = new Banc((f) => (rouge && !f.includes('deux.txt') ? rougeAvec('un.txt')(f) : VERT))
    b.travail('un')
    b.travail('deux')

    const issues = await b.ensemble([
      b.entree('un'),
      b.entree('deux', { entrer: async () => 'refusé par son crochet' })
    ])

    expect(issues[0]).toMatch(
      rouge ? /^entré un \(.*la branche sans lui est rouge/u : /^entré un$/u
    )
    expect(issues[1]).toBe('refusé par son crochet')
    expect(b.controles).toHaveLength(2)
    alerte.mockRestore()
  })

  it('une entrée qui plante rend son erreur à son travail seul', async () => {
    const b = new Banc(() => VERT)
    b.travail('un')
    b.travail('deux')
    const plante = b.entree('un', {
      entrer: async () => {
        throw new Error('écriture morte')
      }
    })

    const issues = await Promise.allSettled(
      [plante, b.entree('deux')].map((e) => b.file.entrer('p', e))
    )

    expect(issues).toMatchObject([
      { status: 'rejected', reason: { message: 'écriture morte' } },
      { status: 'fulfilled', value: 'entré deux' }
    ])
  })
})

it('MESURE : cinq travaux en attente, contrôle simulé de 4 s, un par un puis réunis', async () => {
  const noms = ['un', 'deux', 'trois', 'quatre', 'cinq']
  const passer = async (groupe: boolean): Promise<{ controles: number; ms: number }> => {
    const b = new Banc(() => VERT)
    b.dureeMs = 4_000
    if (!groupe) b.file.brancherLeControle(undefined)
    for (const nom of noms) b.travail(nom)
    const debut = Date.now()
    expect(await b.ensemble(noms.map((nom) => b.entree(nom)))).toEqual(
      noms.map((nom) => `entré ${nom}`)
    )
    return { controles: b.controles.length, ms: Date.now() - debut }
  }
  const avant = await passer(false)
  const apres = await passer(true)
  console.info(`[mesure] avant ${JSON.stringify(avant)} · après ${JSON.stringify(apres)}`)
  expect([avant.controles, apres.controles]).toEqual([5, 1])
})
