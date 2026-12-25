import { describe, expect, it, vi } from 'vitest'
import { TEST_SQL_CATALOG } from '../prod/sql-catalog.test-fixture'
import { buildSqlTargetCatalog, configureSqlCatalog } from '../prod/sql-read-catalog'
import { decideSqlRead } from '../prod/sql-read-guard'
import {
  aideSurLesNoms,
  nomsInvalides,
  requeteDuSchema,
  tablesDeLaRequete,
  type LigneDeSchema
} from './sql-noms-proches'
import { runSqlRead } from './sql-read-command'

const sqlcmd = vi.hoisted(() => ({ lots: [] as string[], reponses: [] as unknown[] }))
vi.mock('../prod/sqlcmd-runner', () => ({
  runSqlcmdJson: async (_serveur: string, _base: string, lot: string) => {
    sqlcmd.lots.push(lot)
    return sqlcmd.reponses.shift()
  }
}))

configureSqlCatalog(TEST_SQL_CATALOG)
const CATALOGUE = buildSqlTargetCatalog([{ server: 'SRV-PROD\\PROD', database: 'DB_ALPHA' }])
const COLONNES: LigneDeSchema[] = ['DMND_ID_DMND', 'DMND_DATE_CREATION', 'DMND_CODE_PROSS'].map(
  (c) => ({ t: 'DEMANDE', c })
)
const refus = (noms: string[]): string =>
  `Requête refusée par SQL Server : ${noms
    .map((n) => `Msg 207, Level 16, State 1, Server X, Line 7 Invalid column name '${n}'.`)
    .join(' ')}`

function lire(query: string, ...reponses: unknown[]): ReturnType<typeof runSqlRead> {
  sqlcmd.lots = []
  sqlcmd.reponses = reponses
  return runSqlRead(
    { server: 'SRV-PROD\\PROD', database: 'DB_ALPHA', query },
    { catalog: CATALOGUE }
  )
}

describe('un nom de colonne deviné reçoit les vrais noms dans le refus', () => {
  it('nomme les colonnes proches, puis toutes celles de la table lue', async () => {
    const out = await lire(
      'SELECT DMND_CODE_PROCESSUS FROM DEMANDE',
      { ok: false, reason: refus(['DMND_CODE_PROCESSUS']) },
      { ok: true, rows: COLONNES }
    )
    expect(out.ok).toBe(false)
    if (out.ok) return
    expect(out.reason).toContain("Invalid column name 'DMND_CODE_PROCESSUS'")
    expect(out.reason).toMatch(/Proches de « DMND_CODE_PROCESSUS » : DEMANDE\.DMND_CODE_PROSS/)
    expect(out.reason).toContain('Colonnes de DEMANDE : DMND_ID_DMND, DMND_DATE_CREATION')
    expect(sqlcmd.lots).toHaveLength(2)
    expect(sqlcmd.lots[1]).toContain("TABLE_NAME IN ('DEMANDE')")
    // La lecture du schéma garde l'enveloppe qui ne valide rien.
    expect(sqlcmd.lots[1]).toContain('ROLLBACK TRANSACTION')
  })

  it('une table absente reçoit les tables proches', async () => {
    const out = await lire(
      'SELECT 1 AS n FROM APP_PARAMETRE',
      { ok: false, reason: "Msg 208, Level 16 Invalid object name 'APP_PARAMETRE'." },
      { ok: true, rows: [{ t: 'dbo.PARAMETRE_GENERAL' }, { t: 'dbo.PARAMETRE' }] }
    )
    expect(out.ok ? '' : out.reason).toMatch(
      /Tables proches : dbo\.PARAMETRE, dbo\.PARAMETRE_GENERAL/
    )
  })

  it('garde le refus d’origine quand le schéma ne se lit pas', async () => {
    const reason = refus(['X_ABSENT'])
    const out = await lire(
      'SELECT X_ABSENT FROM DEMANDE',
      { ok: false, reason },
      { ok: false, reason: 'délai' }
    )
    expect(out).toEqual({ ok: false, reason })
  })

  it('ne lit rien de plus pour une autre erreur, ni pour une lecture réussie', async () => {
    await lire('SELECT 1 AS n FROM DEMANDE', { ok: false, reason: 'Msg 8134 Divide by zero' })
    expect(sqlcmd.lots).toHaveLength(1)
    await lire('SELECT 1 AS n FROM DEMANDE', { ok: true, rows: [{ n: 1 }] })
    expect(sqlcmd.lots).toHaveLength(1)
  })
})

describe('la lecture du schéma', () => {
  it('trouve les tables citées, sans se fier aux chaînes ni aux commentaires', () => {
    expect(
      tablesDeLaRequete(
        "SELECT 'from FAUX' AS a FROM [dbo].[DEMANDE] d LEFT JOIN dbo . PROCESSUS p ON 1 = 1 /* join RIEN */"
      )
    ).toEqual(['DEMANDE', 'PROCESSUS'])
  })

  it('passe elle-même la garde de lecture : elle ne sort pas de la base admise', () => {
    const schemas = [
      requeteDuSchema(
        nomsInvalides(refus(['X'])),
        'SELECT X FROM "O\'BRIEN" JOIN DEMANDE d ON 1 = 1'
      ),
      requeteDuSchema({ colonnes: [], objets: ['v2.DOSSIER_ANCIEN'] }, '')
    ]
    for (const query of schemas) {
      expect(query).toBeDefined()
      expect(
        decideSqlRead({ server: 'SRV-PROD\\PROD', database: 'DB_ALPHA', query }, CATALOGUE)
      ).toMatchObject({ allowed: true })
    }
  })

  it('borne l’aide et ne coupe jamais un nom', () => {
    const lignes = Array.from({ length: 400 }, (_, i) => ({
      t: 'GRANDE',
      c: `COLONNE_NUMERO_${i}`
    }))
    const aide = aideSurLesNoms({ colonnes: ['COLONNE_NUMERO'], objets: [] }, lignes)
    expect(aide.length).toBeLessThanOrEqual(2_600)
    expect(aide).toMatch(/COLONNE_NUMERO_\d+… \(400 en tout\)\.$/)
  })
})
