import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { principal } from '../../../scripts/gels-classement.mjs'
import { NOM_CHANGEMENT_DE_SESSION } from '../../shared/gels-sessions'
import { lireGelsNommes } from './gels-nommes'

/* Lignes réelles de gels.jsonl du 2026-12-25, et l'heure de la reconnexion lue dans Windows. */
const GEL = {
  ts: '2026-12-25T10:28:09.800Z',
  blocageMs: 7501,
  operation: 'inconnu',
  cause: 'entree-sortie-bloquante'
}
const RECONNEXION = Date.parse('2026-12-25T10:28:03.753Z')
const AILLEURS = { ...GEL, ts: '2026-12-25T09:00:00.000Z' }

const dossiers: string[] = []
afterEach(() => {
  for (const d of dossiers.splice(0)) rmSync(d, { recursive: true, force: true })
})

function journal(gels: object[], profils: object[] = []): string {
  const dir = mkdtempSync(join(tmpdir(), 'gels-nommes-'))
  dossiers.push(dir)
  writeFileSync(join(dir, 'gels.jsonl'), gels.map((g) => JSON.stringify(g)).join('\n'))
  mkdirSync(join(dir, 'gels-profils'))
  const index = profils.map((p) => JSON.stringify(p)).join('\n')
  writeFileSync(join(dir, 'gels-profils', 'index.jsonl'), index)
  return dir
}

const noms = (r: { parOperation: Array<{ operation: string; gels: number }> }): object =>
  Object.fromEntries(r.parOperation.map((o) => [o.operation, o.gels]))

describe('gels du panneau de performance — changements de session Bureau à distance', () => {
  it('nomme les gels d’une bascule, piste comprise, et laisse les autres « inconnu »', async () => {
    const dir = journal([
      GEL,
      { ...GEL, indice: 'ipc:git:branch' },
      { ...GEL, operation: 'profil: realCanonique' },
      { ...GEL, operation: 'readFileSync' },
      AILLEURS
    ])
    const rapport = await lireGelsNommes(dir, 200, async () => [RECONNEXION])
    expect(rapport.bascules).toBe('lues')
    expect(noms(rapport)).toEqual({
      [NOM_CHANGEMENT_DE_SESSION]: 3,
      readFileSync: 1,
      inconnu: 1
    })
  })

  it('donne les mêmes noms que le classement en ligne de commande, sur le même journal', async () => {
    const profil = { debut: '2026-12-25T11:00:02.000Z', fin: '2026-12-25T11:00:10.000Z' }
    const couvert = { ...GEL, ts: '2026-12-25T11:00:10.000Z', blocageMs: 9000 }
    const dir = journal(
      [GEL, AILLEURS, { ...GEL, cause: 'boucle-tenue' }, couvert],
      [{ ...profil, fichier: 'absent.cpuprofile' }]
    )
    const bascules = [RECONNEXION, Date.parse('2026-12-25T11:00:05.000Z')]
    const lignes: string[] = []
    principal(
      ['--journal', join(dir, 'gels.jsonl'), '--depuis', '2026-12-25T00:00:00Z', '--json'],
      (l: string) => lignes.push(l),
      { lireBascules: () => bascules }
    )
    const classement = JSON.parse(lignes[0] ?? '{}').fenetre
    const panneau = noms(await lireGelsNommes(dir, 200, async () => bascules))
    expect(panneau).toEqual(noms({ parOperation: classement }))
    // Un profil est une mesure : le gel qu'il couvre ne prend pas le nom de la bascule.
    expect(panneau).toEqual({ [NOM_CHANGEMENT_DE_SESSION]: 1, inconnu: 3 })
  })

  it('dit que Windows n’a pas répondu, au lieu de laisser croire à une vérification', async () => {
    const rapport = await lireGelsNommes(journal([GEL]), 200, async () => undefined)
    expect(rapport.bascules).toBe('illisibles')
    expect(noms(rapport)).toEqual({ inconnu: 1 })
  })

  it('n’interroge pas Windows sans gel à nommer, et demande assez loin dans le passé sinon', async () => {
    const demandes: number[] = []
    const lire = async (depuis: number): Promise<number[]> => {
      demandes.push(depuis)
      return []
    }
    const mesure = journal([{ ...GEL, operation: 'readFileSync' }])
    expect((await lireGelsNommes(mesure, 200, lire)).bascules).toBe('sans-objet')
    expect(demandes).toEqual([])
    await lireGelsNommes(journal([AILLEURS, GEL]), 200, lire)
    expect(demandes).toEqual([Date.parse(AILLEURS.ts) - 7501 - 60_000])
  })

  it('ne touche pas au journal, compte les lignes abîmées, et dit quand il n’existe pas', async () => {
    const dir = journal([GEL])
    const source = join(dir, 'gels.jsonl')
    const texte = `${readFileSync(source, 'utf8')}\n{abîmée`
    writeFileSync(source, texte)
    const rapport = await lireGelsNommes(dir, 200, async () => [RECONNEXION])
    expect(rapport.lignesIllisibles).toBe(1)
    expect(readFileSync(source, 'utf8')).toBe(texte)
    const vide = await lireGelsNommes(join(dir, 'nulle-part'), 200, async () => [])
    expect(vide).toMatchObject({ disponible: false, bascules: 'sans-objet', gels: 0 })
  })
})
