/**
 * Lecture d'un serveur de DÉVELOPPEMENT servi par un conteneur Docker local (SQL Server sous Linux).
 *
 * Vécu le 03/12/2026 (conv-2319) : la copie de dev d'un dépôt de l'utilisateur vit sur un SQL Server
 * Docker `127.0.0.1,14330` (compte `sa`, aucune authentification Windows possible). `sql_query`
 * refusait le nom (« Nom de serveur invalide » : un port, un chiffre en tête) et ne savait se connecter
 * qu'en `-E`. Seule voie restante : déclarer la base hors production, ce qui demande des clics — trois
 * interventions de l'utilisateur pour une simple lecture qu'il avait déjà accordée.
 *
 * Le contrat : un serveur nommé dans `devConteneurs` est un serveur de dev (toutes ses bases lisibles,
 * sans clic) et sa lecture passe par le `sqlcmd` DU conteneur, avec le mot de passe que le conteneur
 * connaît (`MSSQL_SA_PASSWORD`) : aucun secret ne transite par Autowin ni par sa configuration.
 */
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { afterAll, describe, expect, it, vi } from 'vitest'
import {
  configureSqlCatalog,
  conteneurDuServeur,
  estServeurDev,
  parseSqlCatalogConfig,
  buildSqlTargetCatalog
} from '../prod/sql-read-catalog'
import { TEST_SQL_CATALOG } from '../prod/sql-catalog.test-fixture'
import { decideSqlRead } from '../prod/sql-read-guard'
import { runSqlRead } from './sql-read-command'

const SERVEUR = '127.0.0.1,14330'
const CONFIG = parseSqlCatalogConfig({
  ...TEST_SQL_CATALOG,
  devConteneurs: { [SERVEUR]: 'app-sql' }
})
configureSqlCatalog(CONFIG)
afterAll(() => configureSqlCatalog(TEST_SQL_CATALOG))

const CATALOGUE = buildSqlTargetCatalog([])
const cible = { server: SERVEUR, database: 'copie_dev', query: 'SELECT TOP 1 libelle FROM v2.T' }

function fakeChild(): EventEmitter & { stdout: PassThrough; stderr: PassThrough; kill: () => void } {
  const c = new EventEmitter() as EventEmitter & {
    stdout: PassThrough
    stderr: PassThrough
    kill: () => void
  }
  c.stdout = new PassThrough()
  c.stderr = new PassThrough()
  c.kill = vi.fn()
  return c
}

/** Joue une lecture : le conteneur écrit `sortie` sur stdout puis se ferme avec `code`. */
async function lire(sortie: string, code = 0) {
  const child = fakeChild()
  const spawnFn = vi.fn(() => child)
  const p = runSqlRead(cible, { spawnFn: spawnFn as never, catalog: CATALOGUE })
  await new Promise((r) => setImmediate(r))
  child.stdout.end(Buffer.from(sortie, 'utf8'))
  await new Promise((r) => setImmediate(r))
  child.emit('close', code)
  const resultat = await p
  const [bin, args, opts] = spawnFn.mock.calls[0] as unknown as [string, string[], { shell?: boolean }]
  return { resultat, bin, args, opts }
}

describe('configuration — devConteneurs', () => {
  it('accepte un serveur « hôte,port » et le range parmi les serveurs de dev', () => {
    expect(CONFIG).toBeDefined()
    expect(estServeurDev(SERVEUR)).toBe(true)
    expect(conteneurDuServeur(SERVEUR)).toBe('app-sql')
    expect(conteneurDuServeur('SRV-DEV\\DEV')).toBeUndefined()
  })

  it('refuse un nom de conteneur qui pourrait devenir une option ou une commande', () => {
    expect(parseSqlCatalogConfig({ ...TEST_SQL_CATALOG, devConteneurs: { [SERVEUR]: '--privileged' } })).toBeUndefined()
    expect(parseSqlCatalogConfig({ ...TEST_SQL_CATALOG, devConteneurs: { [SERVEUR]: 'a b' } })).toBeUndefined()
    expect(parseSqlCatalogConfig({ ...TEST_SQL_CATALOG, devConteneurs: { 'srv,abc': 'app-sql' } })).toBeUndefined()
  })
})

describe('garde — nom de serveur avec port', () => {
  it('laisse passer « 127.0.0.1,14330 » quand il est déclaré', () => {
    expect(decideSqlRead(cible, CATALOGUE).allowed).toBe(true)
  })

  it('refuse toujours un port qui n’est pas un nombre, ou un serveur non déclaré', () => {
    expect(decideSqlRead({ ...cible, server: '127.0.0.1,14330;x' }, CATALOGUE).allowed).toBe(false)
    expect(decideSqlRead({ ...cible, server: '127.0.0.1,1434' }, CATALOGUE).allowed).toBe(false)
  })
})

describe('exécution — par le sqlcmd du conteneur', () => {
  it('passe par docker exec, sans shell côté Windows et sans aucun mot de passe dans Autowin', async () => {
    const { bin, args, opts } = await lire('[{"libelle":"x"}]')
    expect(bin).toBe('docker')
    expect(opts.shell).toBe(false)
    expect(args[0]).toBe('exec')
    expect(args).toContain('app-sql')
    expect(args).not.toContain('-E')
    const script = args[args.indexOf('-c') + 1]
    expect(script).toContain('-P "$MSSQL_SA_PASSWORD"')
    expect(args.join(' ')).not.toMatch(/Password=/i)
    expect(args[args.indexOf('-d') + 1]).toBe('copie_dev')
    const batch = args[args.indexOf('-Q') + 1]
    expect(batch).toContain('ROLLBACK TRANSACTION')
    for (const drapeau of ['-b', '-X', '-x']) expect(args).toContain(drapeau)
  })

  it('rend les lignes lues sur la sortie du conteneur, accents intacts', async () => {
    const { resultat } = await lire('[{"libelle":"Dépôt des comptes annuels"}]')
    expect(resultat).toMatchObject({ ok: true, rowCount: 1 })
    expect(resultat.ok && resultat.rows[0].libelle).toBe('Dépôt des comptes annuels')
  })

  it('remonte l’erreur SQL Server du conteneur', async () => {
    const { resultat } = await lire("Msg 208, Level 16, State 1, Server x, Line 6\nInvalid object name 'v2.T'.\n", 1)
    expect(resultat.ok).toBe(false)
    expect(!resultat.ok && resultat.reason).toMatch(/Invalid object name/)
  })
})
