import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import type { VilleDuPoste } from '../../shared/ville'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { creerLecteurDesEcritures, empreinteCourte } from './fichiers-des-demandes'
import { BLOCS_MAX, creerMesureDeVille, mesurerLeFichier } from './lignes-de-ville'

const dossiers: string[] = []
const dossier = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'aw-ville-'))
  dossiers.push(d)
  return d
}
afterEach(() => dossiers.splice(0).forEach((d) => supprimerArbre(d)))

const UN = ['export function un() {', '  return 1111', '}']
const DEUX = ['export class Deux {', '  valeur = 2222', '  autre = 3333', '}']

describe('la part d’un fichier qu’une demande a écrite', () => {
  it('découpe en classes et fonctions, sans compter les lignes qui ne disent rien', () => {
    const { lignes, blocs } = mesurerLeFichier(
      ["import x from 'x'", '', ...UN, ...DEUX].join('\r\n')
    )
    expect(lignes).toBe(6)
    expect(blocs).toEqual([
      { nom: 'un', lignes: 3 },
      { nom: 'Deux', lignes: 3 }
    ])
    const beaucoup = Array.from({ length: 30 }, (_, i) => `const bloc${i} = ${i}000`).join('\n')
    const reunis = mesurerLeFichier(beaucoup)
    expect(reunis.blocs).toHaveLength(BLOCS_MAX)
    expect(reunis.blocs.reduce((n, b) => n + b.lignes, 0)).toBe(30)
  })

  it('du journal au bâtiment : seules les lignes encore là comptent, et l’inconnu n’est pas zéro', async () => {
    const racine = dossier()
    const projet = dossier()
    mkdirSync(join(racine, 'conversation-file-trace-spool'))
    writeFileSync(join(projet, 'A.ts'), [...UN, ...DEUX].join('\n'))
    writeFileSync(join(projet, 'muet.ts'), 'const muet = 1')
    const trace = (paths: string[], lignes?: string[]): string =>
      JSON.stringify({
        conversationId: 'c1',
        turnId: 't1',
        workspaceRoot: projet,
        source: 'chat_tool',
        nommeParCommande: true,
        paths,
        ...(lignes
          ? { pathLineFingerprints: { [paths[0]]: lignes.map(exactLineFingerprint) } }
          : {})
      })
    writeFileSync(
      join(racine, 'conversation-file-trace-spool', 'events.jsonl'),
      [trace(['A.ts'], [...DEUX, 'ligne réécrite depuis']), trace(['muet.ts'])].join('\n')
    )
    const ville = {
      projets: [
        {
          cle: 'p',
          nom: 'P',
          demandes: [{ cle: 'c1/m1', conversationId: 'c1', fichiers: ['A.ts', 'muet.ts'] }]
        }
      ],
      fils: { c1: { projet: 'p', dossier: projet, titre: '' } }
    } as unknown as VilleDuPoste
    const mesuree = await creerMesureDeVille({ racine })(
      ville,
      [
        {
          id: 'c1',
          messages: [
            { role: 'user', messageId: 'm1' },
            { role: 'assistant', turnId: 't1' }
          ]
        }
      ],
      await creerLecteurDesEcritures({ racine }).lire()
    )
    expect(mesuree.projets[0].batiments?.['a.ts']).toEqual({
      lignes: 5,
      blocs: [
        { nom: 'un', lignes: 2 },
        { nom: 'Deux', lignes: 3 }
      ]
    })
    expect(mesuree.projets[0].demandes[0].ecrites).toEqual({ 'a.ts': [0, 3] })
  })

  it('sans empreinte dans le journal, le commit du fil dit les lignes, à la bonne demande', async () => {
    const racine = dossier()
    const projet = dossier()
    const git = (...args: string[]): void => {
      execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: projet })
    }
    const commiter = (contenu: string[], sujet: string, date: string): void => {
      writeFileSync(join(projet, 'A.ts'), contenu.join('\n'))
      git('add', '.')
      git('commit', '-q', '-m', sujet, `--date=${date}`)
    }
    git('init', '-q')
    commiter(UN, 'feat: un (conv-7)', '2026-01-01T10:00:00Z')
    commiter([...UN, ...DEUX], 'feat: deux (conv-7)', '2026-01-01T12:00:00Z')
    commiter(
      [...UN, ...DEUX, 'const autre = 4444'],
      'feat: ailleurs (conv-8)',
      '2026-01-01T13:00:00Z'
    )
    const demande = (n: number, debut: string): object => ({
      cle: `conv-7/m${n}`,
      conversationId: 'conv-7',
      debut: Date.parse(debut),
      fichiers: ['A.ts']
    })
    const ville = {
      projets: [
        {
          cle: 'p',
          nom: 'P',
          demandes: [demande(1, '2026-01-01T09:00:00Z'), demande(2, '2026-01-01T11:00:00Z')]
        }
      ],
      fils: { 'conv-7': { projet: 'p', dossier: projet, titre: '' } }
    } as unknown as VilleDuPoste
    const { projets } = await creerMesureDeVille({ racine })(
      ville,
      [
        {
          id: 'conv-7',
          messages: [
            { role: 'user', messageId: 'm1' },
            { role: 'user', messageId: 'm2' }
          ]
        }
      ],
      new Map()
    )
    expect(projets[0].batiments?.['a.ts'].blocs.map((b) => b.lignes)).toEqual([2, 3, 1])
    expect(projets[0].demandes.map((d) => d.ecrites?.['a.ts'])).toEqual([
      [2, 0, 0],
      [0, 3, 0]
    ])
  })

  it('range les bâtiments : relue dans un autre ordre, la même ville reste la même', async () => {
    const projet = dossier()
    const fichiers = Array.from({ length: 40 }, (_, i) => `f${i + 10}.ts`)
    for (const f of fichiers) writeFileSync(join(projet, f), 'const muet = 1')
    const ville = {
      projets: [
        { cle: 'p', nom: 'P', demandes: [{ cle: 'c1/m1', conversationId: 'c1', fichiers }] }
      ],
      fils: { c1: { projet: 'p', dossier: projet, titre: '' } }
    } as unknown as VilleDuPoste
    const { projets } = await creerMesureDeVille({ racine: dossier() })(ville, [], new Map())
    expect(Object.keys(projets[0].batiments ?? {})).toEqual(fichiers)
  })

  it('les historiques de plusieurs projets se lisent ensemble, et chacun garde les siens', async () => {
    const racine = dossier()
    const noms = ['a', 'b']
    const lieux = noms.map(() => dossier())
    lieux.forEach((d) => writeFileSync(join(d, 'A.ts'), [...UN, ...DEUX].join('\n')))
    const ville = {
      projets: noms.map((cle, i) => ({
        cle,
        nom: cle,
        demandes: [
          { cle: `conv-${i}/m`, conversationId: `conv-${i}`, debut: 1, fichiers: ['A.ts'] }
        ]
      })),
      fils: Object.fromEntries(
        noms.map((cle, i) => [`conv-${i}`, { projet: cle, dossier: lieux[i], titre: '' }])
      )
    } as unknown as VilleDuPoste
    let ensemble = 0
    let auPlus = 0
    const mesurer = creerMesureDeVille({
      racine,
      lireCommits: async (d) => {
        auPlus = Math.max(auPlus, ++ensemble)
        const i = lieux.indexOf(d)
        // Le premier demandé finit le dernier : l'ordre des fins ne doit rien mélanger.
        await new Promise((r) => setTimeout(r, i ? 5 : 40))
        ensemble -= 1
        const lignes = new Set((i ? DEUX : UN).map((l) => empreinteCourte(exactLineFingerprint(l))))
        // Le fil de l'autre projet y figure aussi : il ne doit rien lui apporter.
        return noms.map((_, k) => ({
          fil: `conv-${k}`,
          quand: 2,
          lignes: new Map([['a.ts', lignes]])
        }))
      }
    })
    const { projets } = await mesurer(
      ville,
      noms.map((_, i) => ({ id: `conv-${i}`, messages: [{ role: 'user', messageId: 'm' }] })),
      new Map()
    )
    expect(auPlus).toBe(2)
    expect(projets.map((p) => p.demandes[0].ecrites?.['a.ts'])).toEqual([
      [2, 0],
      [0, 3]
    ])
  })
})
