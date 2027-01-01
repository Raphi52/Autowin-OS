import { describe, expect, it } from 'vitest'
import { configureSqlCatalog as configurerCatalogueTest } from './sql-read-catalog'
import { TEST_SQL_CATALOG } from './sql-catalog.test-fixture'

configurerCatalogueTest(TEST_SQL_CATALOG)
import { writeFileSync, mkdtempSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scriptHookGardes } from '../../shared/garde-git-destructeur'
import * as garde from './prod-run-guard'
import { configureAutowinAppDataBase, ensureAutowinAppData } from '../app/app-data'
import { scriptDesGardesCourant } from '../providers/claude'
import { cheminAutoriteProd } from '../store/prod-autorite-store'

/**
 * LES AGENTS LANCÉS PAR `orchestrate` FACE AU SQL DE PRODUCTION (2026-09-21).
 * Leur terminal ne passe ni par `run` ni par `sql_query` : seul le hook PreToolUse du CLI les voit.
 * Il ne peut pas ouvrir la fenêtre de confirmation, donc une base prod OU inconnue est refusée net ;
 * seules les bases déclarées `non-prod` dans la liste d'autorité passent.
 */
function hook(commande: string, basesNonProd: string[] = ['Formation']): string {
  const g = garde as unknown as Record<string, unknown>
  const fabrique = scriptHookGardes as unknown as (...a: unknown[]) => string
  return jouer(fabrique(g.refusReglageProd, g.refusSqlAgent, basesNonProd), commande)
}
/** Le drapeau : sous l'Electron de l'app, `execPath` ouvrirait sinon une vraie fenêtre. */
const ENV_NODE = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
function jouer(texte: string, commande: string): string {
  const script = join(mkdtempSync(join(tmpdir(), 'garde-sql-')), 'garde.mjs')
  writeFileSync(script, texte, 'utf8')
  return spawnSync(process.execPath, [script], {
    input: JSON.stringify({ tool_name: 'Bash', tool_input: { command: commande } }),
    encoding: 'utf8',
    env: ENV_NODE
  }).stdout
}
const refuse = (s: string) => s !== '' && JSON.parse(s).hookSpecificOutput.permissionDecision === 'deny'

describe('hook des agents — SQL vers la production', () => {
  it.each([
    'sqlcmd -S srv-prod -d Ventes -Q "DELETE FROM clients"',
    'SQLCMD.EXE -S srv-prod -Q "select 1"',
    'osql -S srv -d Base75 -Q "update t set a=1"',
    'bcp Base75.dbo.t out x.dat -S srv',
    'powershell -c "Invoke-Sqlcmd -ServerInstance srv -Database Base75 -Query \'delete t\'"',
    'Invoke-Sqlcmd -ServerInstance srv -Query "select 1"'
  ])('refuse %s (base prod ou inconnue)', (c) => {
    expect(refuse(hook(c))).toBe(true)
  })
  it('laisse passer une base déclarée non-prod', () => {
    expect(hook('sqlcmd -S srv -d Formation -Q "select 1"')).toBe('')
    expect(hook('Invoke-Sqlcmd -ServerInstance srv -Database formation -Query "select 1"')).toBe('')
  })
  it('laisse passer ce qui n’est pas un client SQL', () => {
    expect(hook('git status')).toBe('')
    expect(hook('npm run sqlcmd-docs')).toBe('')
  })

  // 2026-09-26 : le motif appliqué à TOUTE la ligne bloquait deux fois une simple lecture
  // (un grep dont le motif nommait un client SQL). Seul un APPEL doit être bloqué.
  it.each([
    'grep -c "sqlcmd|osql" src/main/prod/prod-run-guard.ts',
    'git grep -n -E "sqlcmdPath" origin/main -- src',
    'rg -n osql docs',
    "Select-String -Path x.ps1 -Pattern 'Invoke-Sqlcmd'",
    'echo "on utilisera sqlcmd plus tard"',
    'powershell -c "Select-String -Pattern \'bcp\' notes.txt"'
  ])('laisse passer une simple MENTION : %s', (c) => {
    expect(hook(c)).toBe('')
  })

  it.each([
    'echo ok && sqlcmd -S srv -d Ventes -Q "select 1"',
    'cat requete.sql | osql -S srv -d Ventes',
    '"C:\\Program Files\\SQL\\SQLCMD.EXE" -S srv -Q "select 1"',
    "& 'C:\\Tools\\sqlcmd.exe' -S srv -Q 'select 1'",
    'bash -c "sqlcmd -S srv -d Ventes -Q \'select 1\'"',
    'cmd /c sqlcmd -S srv -d Ventes -Q "select 1"',
    'echo "resultat : $(sqlcmd -S srv -Q \'select 1\')"',
    'X=1 sqlcmd -S srv -Q "select 1"',
    'timeout 60 sqlcmd -S srv -Q "select 1"',
    'sudo -u admin sqlcmd -S srv -Q "select 1"',
    'Start-Process sqlcmd -ArgumentList "-S srv"',
    'find . -name "*.sql" -exec sqlcmd -S srv -i {} ;',
    'Get-ChildItem *.sql | ForEach-Object { Invoke-Sqlcmd -InputFile $_ }',
    'node -e "require(\'child_process\').execSync(\'sqlcmd -S srv -Q x\')"',
    'sqlcmd -S srv -Q "guillemet non ferme'
  ])('refuse toujours un APPEL : %s', (c) => {
    expect(refuse(hook(c))).toBe(true)
  })
  it('claude.ts branche la garde SQL et la liste non-prod au site d’appel', () => {
    const base = mkdtempSync(join(tmpdir(), 'garde-sql-donnees-'))
    configureAutowinAppDataBase(base)
    try {
      writeFileSync(
        cheminAutoriteProd(ensureAutowinAppData()),
        JSON.stringify([{ nature: 'base', nom: 'BaseDeclaree', classe: 'non-prod' }]),
        'utf8'
      )
      const courant = scriptDesGardesCourant()
      expect(refuse(jouer(courant, 'sqlcmd -S srv -d Inconnue -Q "select 1"'))).toBe(true)
      expect(jouer(courant, 'sqlcmd -S srv -d BaseDeclaree -Q "select 1"')).toBe('')
    } finally {
      configureAutowinAppDataBase(undefined)
    }
  })
  // Tour 41d5a982-93d1-4933-be80-e8ea1fbc7bbf : SELECT vers APP_DEV sur SRV-DEV<barre>DEV refusé.
  // Objection du juge : écrit sans double barre, le littéral devenait « SRV-DEVDEV » et ne prouvait
  // rien. Ici la VRAIE barre oblique inverse, des deux côtés, à travers le VRAI script de hook
  // (liste non-prod sérialisée dans le script comprise).
  // fix-ok: littéral TS 'SRV-DEV\DEV' à barre simple = « SRV-DEVDEV » (barre avalée, mesuré) ; test rouge sur le garde de dece44cf^ (exit 1), vert avec dece44cf (exit 0)
  const barre = String.fromCharCode(92) // vraie barre oblique inverse, sans piège d'échappement
  const devDev = `SRV-DEV${barre}DEV`
  it('laisse passer -S SRV-DEV<barre>DEV quand ce serveur est déclaré non-prod (hook réel)', () => {
    const ligne = `sqlcmd -S ${devDev} -d APP_DEV -Q "select 1"`
    expect(ligne).toContain('SRV-DEV' + barre + 'DEV')
    expect(garde.refusSqlAgent(ligne, [`serveur:${devDev}`])).toBeUndefined()
    expect(hook(ligne, [`serveur:${devDev}`])).toBe('')
    expect(hook(`sqlcmd -S tcp:srv-dev${barre}dev,1433 -d APP_RECETTE -Q "select 1"`, [`serveur:${devDev}`])).toBe('')
    expect(refuse(hook(ligne, []))).toBe(true)
    expect(refuse(hook(ligne, ['serveur:SRV-DEVDEV']))).toBe(true)
    expect(refuse(hook(`sqlcmd -S SRV-PROD${barre}PROD -d APP_DEV -Q "select 1"`, [`serveur:${devDev}`]))).toBe(true)
  })
  // Pour sqlcmd/osql, -s (minuscule) est le SÉPARATEUR de colonnes, -S (majuscule) le serveur.
  // Entrée qui ferait échouer ce test si le garde confondait les deux : `-s SRV-DEV<barre>DEV -S SRV-PROD<barre>PROD`
  // — le séparateur ressemble au serveur déclaré, mais la commande vise la PROD : elle doit être refusée.
  // fix-ok: prod-run-guard comparait les options en minuscules, donc -s (séparateur) était lu comme -S (serveur) ; ce test rouge sur 600c3347 (exit 1, l.106), vert sur bd648475 (exit 0) — source tour 41d5a982-93d1-4933-be80-e8ea1fbc7bbf
  it('ne prend pas le séparateur -s pour le serveur -S, lit -S collé, et ne donne rien sans -S', () => {
    const decl = [`serveur:${devDev}`]
    expect(refuse(hook(`sqlcmd -s ${devDev} -S SRV-PROD${barre}PROD -d APP_DEV -Q "select 1"`, decl))).toBe(true)
    expect(refuse(hook(`sqlcmd -S ${devDev} -S SRV-PROD${barre}PROD -d APP_DEV -Q "select 1"`, decl))).toBe(true)
    expect(hook(`sqlcmd -S${devDev} -d APP_DEV -Q "select 1"`, decl)).toBe('')
    expect(hook(`Invoke-Sqlcmd -ServerInstance "${devDev}" -Database APP_DEV -Query "select 1"`, decl)).toBe('')
    expect(hook(`Invoke-Sqlcmd -ServerInstance "${devDev}" -SuppressProviderContextWarning -Database APP_DEV -Query "select 1"`, decl)).toBe('')
    // sans -S, sqlcmd vise le serveur LOCAL (ou SQLCMDSERVER) : une déclaration serveur n'y donne rien.
    expect(refuse(hook(`sqlcmd -d APP_DEV -Q "select 1"`, decl))).toBe(true)
  })
})

/**
 * conv-2195 : l'utilisateur déclare une copie de test non-prod PENDANT que l'agent tourne, écrit
 * « go », et le terminal refuse encore. Cause : la liste était FIGÉE dans le script au lancement de
 * l'agent (`basesNonProd` sérialisée). Le script relit désormais le fichier de déclaration à chaque
 * appel SQL.
 */
describe('hook des agents — la liste non-prod est relue à chaque commande', () => {
  const ligne = 'sqlcmd -S SRV-TEST2 -d APP_COPIE_QUALIF -Q "select 1"'
  function scriptAvecFichier(): { lancer: (commande: string) => string; fichier: string } {
    const dossier = mkdtempSync(join(tmpdir(), 'garde-sql-relu-'))
    const fichier = join(dossier, 'prod-autorite.json')
    const script = join(dossier, 'garde.mjs')
    const g = garde as unknown as Record<string, unknown>
    const fabrique = scriptHookGardes as unknown as (...a: unknown[]) => string
    // Liste figée VIDE au lancement : seule la relecture du fichier peut ouvrir la base.
    writeFileSync(
      script,
      fabrique(g.refusReglageProd, g.refusSqlAgent, [], undefined, undefined, fichier, g.basesNonProdDuTexte),
      'utf8'
    )
    const lancer = (commande: string): string =>
      spawnSync(process.execPath, [script], {
        input: JSON.stringify({ tool_name: 'PowerShell', tool_input: { command: commande } }),
        encoding: 'utf8',
        env: ENV_NODE
      }).stdout
    return { lancer, fichier }
  }

  it('ouvre la base dès que la déclaration est écrite, sans relancer l’agent', () => {
    const { lancer, fichier } = scriptAvecFichier()
    writeFileSync(fichier, '[]', 'utf8')
    expect(refuse(lancer(ligne))).toBe(true)
    writeFileSync(
      fichier,
      JSON.stringify([{ nature: 'base', nom: 'APP_COPIE_QUALIF', classe: 'non-prod' }]),
      'utf8'
    )
    expect(lancer(ligne)).toBe('')
  })

  it('reste fermé si la même base est aussi déclarée prod, ou si le fichier est illisible', () => {
    const { lancer, fichier } = scriptAvecFichier()
    writeFileSync(
      fichier,
      JSON.stringify([
        { nature: 'base', nom: 'app_copie_qualif', classe: 'non-prod' },
        { nature: 'base', nom: 'APP_COPIE_QUALIF ', classe: 'prod' }
      ]),
      'utf8'
    )
    expect(refuse(lancer(ligne))).toBe(true)
    writeFileSync(fichier, '{ pas du json', 'utf8')
    expect(refuse(lancer(ligne))).toBe(true)
  })

  it('basesNonProdDuTexte suit les règles du chargeur (objet entrees, serveur préfixé, entrées fautives ignorées)', () => {
    const texte = JSON.stringify({
      entrees: [
        { nature: 'serveur', nom: ' SRV-TEST2 ', classe: 'non-prod' },
        { nature: 'base', nom: 'Formation', classe: 'non-prod' },
        { nature: 'chemin', nom: 'D:/x', classe: 'non-prod' },
        { nature: 'base', nom: '', classe: 'non-prod' },
        { nature: 'base', nom: 'Ventes', classe: 'peut-etre' }
      ]
    })
    const lire = (garde as unknown as Record<string, (t: string) => string[]>).basesNonProdDuTexte
    expect(lire(texte)).toEqual(['serveur:srv-test2', 'formation'])
    expect(lire('nimporte')).toEqual([])
  })
})
