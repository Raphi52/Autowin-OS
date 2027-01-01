import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  PowerShellWindowsRelay,
  isolatedRelayLaunchArguments,
  taskOccurrenceFromAdditionalData,
  windowsRelayTaskName
} from './windows-relay'
import {
  appelUnique,
  declaration,
  evaluer,
  lireLeCode,
  option
} from '../app/structure-du-code.test-helpers'

function probeLegacyDisarm(
  legacyArguments: string,
  ownerArgument: string,
  migrateUnscoped = false
): string {
  const bridge = join(process.cwd(), 'resources', 'autowin-task-relay.ps1').replaceAll("'", "''")
  const command = [
    `$legacyArguments = '${legacyArguments.replaceAll("'", "''")}'`,
    'function Get-ScheduledTask { [CmdletBinding()] param([string]$TaskName) if ($TaskName -eq "Legacy") { [pscustomobject]@{ Actions = @([pscustomobject]@{ Arguments = $legacyArguments }) } } }',
    'function Unregister-ScheduledTask { [CmdletBinding(SupportsShouldProcess=$true, ConfirmImpact="None")] param([string]$TaskName) "REMOVED:$TaskName" }',
    `& '${bridge}' -Action Disarm -TaskName 'Hash-A' -LegacyTaskName 'Legacy' -LegacyOwnerArgument '${ownerArgument.replaceAll("'", "''")}'${migrateUnscoped ? ' -MigrateUnscopedLegacy' : ''}`
  ].join('\n')
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8'
  })
}

/**
 * Le script du relais, analysé sans être lancé : ses commandes dans l'ordre (nom, puis arguments), et pour
 * chaque boucle la commande qui a produit ce qu'elle parcourt.
 */
function analyseDuRelais(): { commandes: string[][]; boucles: string[] } {
  const script = join(process.cwd(), 'resources', 'autowin-task-relay.ps1').replaceAll("'", "''")
  const analyse = `
    $arbre = [Management.Automation.Language.Parser]::ParseFile('${script}', [ref]$null, [ref]$null)
    function Noeuds($type) { $arbre.FindAll({ $args[0].GetType().Name -eq $type }.GetNewClosure(), $true) }
    $commandes = @(Noeuds 'CommandAst' | Sort-Object { $_.Extent.StartOffset } | ForEach-Object {
      ,@($_.CommandElements | ForEach-Object { if ($_.Value -is [string]) { $_.Value } else { $_.Extent.Text } })
    })
    $boucles = @(Noeuds 'ForEachStatementAst' | ForEach-Object {
      $source = $_.Condition.Extent.Text
      Noeuds 'AssignmentStatementAst' | Where-Object { $_.Left.Extent.Text -eq $source } |
        ForEach-Object { $_.Right.PipelineElements[0].GetCommandName() }
    })
    ConvertTo-Json -Depth 4 -Compress @{ commandes = $commandes; boucles = $boucles }`
  return JSON.parse(
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', analyse], {
      encoding: 'utf8'
    })
  )
}

describe('Task Manager — relais Windows unique', () => {
  it('branche un nom de tache Windows propre a la racine canonique', () => {
    // Le démarrage du chat ne s'exécute pas en test : les options qu'il donne au relais sont calculées.
    const relais = appelUnique(lireLeCode('src/main/ipc/chat-veille.ts'), 'PowerShellWindowsRelay')
    const app = { getPath: () => 'C:\\Profils\\A\\autowin-os' }
    const donnee = (nom: string, valeurs: Record<string, unknown>): unknown =>
      evaluer(option(relais, nom) as Parameters<typeof evaluer>[0], valeurs)
    expect(donnee('taskName', { app, windowsRelayTaskName })).toBe(
      windowsRelayTaskName('C:\\Profils\\A\\autowin-os')
    )
    expect(
      [undefined, 'C:\\Profils\\A'].map((explicitUserDataDir) =>
        donnee('migrateUnscopedLegacy', { explicitUserDataDir })
      )
    ).toEqual([true, false])
    expect(windowsRelayTaskName('C:\\Profils\\A\\autowin-os')).toBe(
      windowsRelayTaskName('c:\\profils\\a\\autowin-os')
    )
    expect(windowsRelayTaskName('C:\\Profils\\A\\autowin-os')).not.toBe(
      windowsRelayTaskName('C:\\Profils\\B\\autowin-os')
    )
    expect(windowsRelayTaskName('C:\\Profils\\A\\autowin-os').length).toBeLessThanOrEqual(64)
    // L'essai de bout en bout guette ce même nom, propre à sa racine.
    expect(
      evaluer(declaration(lireLeCode('scripts/cdp-task-manager-e2e.mjs'), 'relayTaskName'), {
        relayTaskSuffix: 'suffixe'
      })
    ).toBe('Autowin OS - Prompt Relay - suffixe')
  })

  it('conserve chaque option technique isolée dans un argument distinct', () => {
    expect(
      isolatedRelayLaunchArguments({
        isolated: true,
        remoteDebuggingPort: '9254 --user-data-dir=C:\\profil reel',
        userDataPath: 'C:\\Autowin Test\\user-data'
      })
    ).toEqual([
      '--remote-debugging-port=9254',
      '--user-data-dir=C:\\Autowin Test\\user-data',
      '--isolated-test-instance',
      '--headless-test-instance'
    ])
  })

  it('transmet aussi le profil canonique d une instance non isolee', () => {
    expect(
      isolatedRelayLaunchArguments({
        isolated: false,
        remoteDebuggingPort: '',
        userDataPath: 'C:\\profil\\app-data\\autowin-os'
      })
    ).toEqual(['--user-data-dir=C:\\profil\\app-data\\autowin-os'])
  })

  it('récupère l’occurrence transmise par les données du verrou Electron', () => {
    expect(
      taskOccurrenceFromAdditionalData({ autowinTaskOccurrence: 'task-7@1785742200000' })
    ).toBe('task-7@1785742200000')
    expect(taskOccurrenceFromAdditionalData({ autowinTaskOccurrence: 'task-7' })).toBeUndefined()
    expect(taskOccurrenceFromAdditionalData(null)).toBeUndefined()
  })

  it('arme WakeToRun sans rattrapage et ne transmet que l’identifiant d’occurrence', async () => {
    const run = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        available: true,
        scheduledFor: 1785742200000,
        wakeToRun: true,
        startWhenAvailable: false,
        multipleInstances: 'IgnoreNew'
      }),
      stderr: ''
    })
    const relay = new PowerShellWindowsRelay({
      scriptPath: 'C:\\Autowin\\resources\\autowin-task-relay.ps1',
      executablePath: 'C:\\Autowin\\autowin-os.exe',
      launchArguments: ['--user-data-dir=C:\\Autowin Test\\user-data', '--isolated-test-instance'],
      run
    })

    const result = await relay.arm(1785742200000, 'task-7@1785742200000')

    expect(result).toMatchObject({
      available: true,
      wakeToRun: true,
      startWhenAvailable: false,
      multipleInstances: 'IgnoreNew'
    })
    const args = run.mock.calls[0][1] as string[]
    expect(args).toContain('task-7@1785742200000')
    expect(args.join(' ')).not.toContain('prompt secret')
    expect(args).toContain('-ScheduledForEpochMs')
    const legacyTaskNameIndex = args.indexOf('-LegacyTaskName')
    expect(legacyTaskNameIndex).toBeGreaterThan(0)
    expect(args[legacyTaskNameIndex + 1]).toBe('Autowin OS - Prompt Relay')
    const legacyOwnerIndex = args.indexOf('-LegacyOwnerArgument')
    expect(legacyOwnerIndex).toBeGreaterThan(0)
    expect(args[legacyOwnerIndex + 1]).toBe('--user-data-dir=C:\\Autowin Test\\user-data')
    const launchArgumentsIndex = args.indexOf('-LaunchArgumentsB64')
    expect(launchArgumentsIndex).toBeGreaterThan(0)
    expect(
      JSON.parse(Buffer.from(args[launchArgumentsIndex + 1], 'base64url').toString('utf8'))
    ).toEqual(['--user-data-dir=C:\\Autowin Test\\user-data', '--isolated-test-instance'])
  })

  it('désarme le relais lorsqu’aucune tâche Windows ne reste', async () => {
    const run = vi.fn().mockResolvedValue({
      stdout: JSON.stringify({
        available: true,
        scheduledFor: null,
        wakeToRun: true,
        startWhenAvailable: false,
        multipleInstances: 'IgnoreNew'
      }),
      stderr: ''
    })
    const relay = new PowerShellWindowsRelay({
      scriptPath: 'C:\\Autowin\\resources\\autowin-task-relay.ps1',
      executablePath: 'C:\\Autowin\\autowin-os.exe',
      migrateUnscopedLegacy: true,
      run
    })

    await relay.arm(null, null)

    expect(run.mock.calls[0][1]).toContain('Disarm')
    expect(run.mock.calls[0][1]).toContain('-MigrateUnscopedLegacy')
  })

  it.runIf(process.platform === 'win32')(
    'un profil A vide conserve le relais historique appartenant au profil B',
    () => {
      const output = probeLegacyDisarm(
        '--autowin-task-dispatch --user-data-dir=C:\\Profils\\B\\autowin-os',
        '--user-data-dir=C:\\Profils\\A\\autowin-os'
      )

      expect(output).not.toContain('REMOVED:Legacy')
    }
  )

  it.runIf(process.platform === 'win32')(
    'retire seulement le relais historique du meme profil et le legacy non scope du profil par defaut',
    () => {
      const owner = '--user-data-dir=C:\\Profils\\A\\autowin-os'

      expect(probeLegacyDisarm(`--autowin-task-dispatch ${owner}`, owner)).toContain(
        'REMOVED:Legacy'
      )
      const spacedOwner = '--user-data-dir=C:\\Autowin Test\\autowin-os'
      expect(probeLegacyDisarm(`--autowin-task-dispatch "${spacedOwner}"`, spacedOwner)).toContain(
        'REMOVED:Legacy'
      )
      expect(probeLegacyDisarm('--autowin-task-dispatch', owner, true)).toContain('REMOVED:Legacy')
    }
  )

  it('échoue fermé si les réglages Windows relus ne respectent pas le contrat', async () => {
    const relay = new PowerShellWindowsRelay({
      scriptPath: 'relay.ps1',
      executablePath: 'autowin-os.exe',
      run: vi.fn().mockResolvedValue({
        stdout: JSON.stringify({
          available: true,
          scheduledFor: 1785742200000,
          wakeToRun: false,
          startWhenAvailable: true,
          multipleInstances: 'Parallel'
        }),
        stderr: ''
      })
    })

    await expect(relay.arm(1785742200000, 'task-7@1785742200000')).rejects.toThrow(
      /contrat de réveil/i
    )
  })

  it.runIf(process.platform === 'win32')(
    'utilise le nom LogonType réellement accepté par le module ScheduledTasks Windows',
    () => {
      // Armer inscrirait une vraie tâche sur le poste : le script est analysé par PowerShell, jamais lancé.
      const { commandes, boucles } = analyseDuRelais()
      const seule = (nom: string): string[] => {
        const trouvees = commandes.filter(([commande]) => commande === nom)
        expect(trouvees).toHaveLength(1)
        return trouvees[0]!
      }
      const principal = seule('New-ScheduledTaskPrincipal')
      expect(principal[principal.indexOf('-LogonType') + 1]).toBe('Interactive')
      // Windows PowerShell rend le tableau JSON en un seul objet : il se parcourt, il ne se recopie pas.
      const decodage = commandes.find(([commande]) => commande === 'ConvertFrom-Json')
      expect(decodage).toBeDefined()
      expect(boucles).toEqual(['ConvertFrom-Json'])
      // L'ancien relais ne part qu'une fois son remplaçant inscrit (son retrait est joué plus haut).
      const noms = commandes.map(([commande]) => commande)
      expect(noms.lastIndexOf('Remove-OwnedLegacyRelayTask')).toBeGreaterThan(
        commandes.indexOf(seule('Register-ScheduledTask'))
      )
    }
  )
})
