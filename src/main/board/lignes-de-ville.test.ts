import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { VilleDuPoste } from '../../shared/ville'
import { exactLineFingerprint } from '../fichiers/exact-line-fingerprint'
import { creerLecteurDesEcritures } from './fichiers-des-demandes'
import { BLOCS_MAX, creerMesureDeVille, mesurerLeFichier } from './lignes-de-ville'

const dossiers: string[] = []
const dossier = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'aw-ville-'))
  dossiers.push(d)
  return d
}
afterEach(() => dossiers.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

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
})
