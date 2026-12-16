import { describe, expect, it } from 'vitest'
import {
  CIBLES_SESSION_AGY,
  cibleDuCompteAgy,
  coffreAgyWindows,
  lireProcessusAgy,
  processusAgyVivants,
  scriptDuCoffre,
  type ExecuterCommande
} from './agy-coffre-windows'

const CIBLE_SESSION_AGY = CIBLES_SESSION_AGY[0]

/** Le script réellement envoyé à PowerShell, décodé depuis `-EncodedCommand`. */
function scriptEnvoye(args: readonly string[]): string {
  const index = args.indexOf('-EncodedCommand')
  return Buffer.from(args[index + 1], 'base64').toString('utf16le')
}

/** Un faux PowerShell : note chaque appel et sort avec le code demandé, sans rien lancer. */
function fauxPowerShell(
  code = 0,
  stdout = '',
  stderr = ''
): {
  executer: ExecuterCommande
  appels: Array<{ fichier: string; args: readonly string[]; timeout?: number }>
} {
  const appels: Array<{ fichier: string; args: readonly string[]; timeout?: number }> = []
  const executer: ExecuterCommande = async (fichier, args, options) => {
    appels.push({ fichier, args, timeout: options.timeout })
    if (code === 0) return { stdout, stderr }
    throw Object.assign(new Error(`Command failed: ${fichier}`), { code, stdout, stderr })
  }
  return { executer, appels }
}

describe('coffreAgyWindows — le secret ne sort jamais du script', () => {
  it('copie de coffre à coffre : seuls les NOMS des entrées voyagent, en -EncodedCommand', async () => {
    const { executer, appels } = fauxPowerShell(0)
    await expect(
      coffreAgyWindows(executer).copier(CIBLE_SESSION_AGY, cibleDuCompteAgy('default'))
    ).resolves.toBe('copie')

    expect(appels).toHaveLength(1)
    expect(appels[0].fichier).toBe('powershell.exe')
    expect(appels[0].timeout).toBeGreaterThan(0)
    const script = scriptEnvoye(appels[0].args)
    expect(script).toContain(
      "[CoffreAutowinAgy]::Copier('gemini:antigravity', 'autowin-agy:default')"
    )
    // Le contenu ne passe ni par la sortie ni par un argument : le script n'écrit rien.
    expect(script).not.toMatch(/Write-Output|Write-Host|Console\.Write/)
    expect(script).toContain('CredWriteW')
    // La copie est relue et comparée avant d'être déclarée faite.
    expect(script).toContain('Identiques(s, cible)')
  })

  it('code 2 → source absente ; code 3 → copie relue différente, refusée', async () => {
    await expect(
      coffreAgyWindows(fauxPowerShell(2).executer).copier('autowin-agy:compte-2', CIBLE_SESSION_AGY)
    ).resolves.toBe('source-absente')
    await expect(
      coffreAgyWindows(fauxPowerShell(3).executer).copier(CIBLE_SESSION_AGY, 'autowin-agy:compte-2')
    ).rejects.toThrow(/relue différente/)
  })

  it('une autre erreur remonte avec la cause de PowerShell', async () => {
    const coffre = coffreAgyWindows(fauxPowerShell(1, '', 'Accès refusé').executer)
    await expect(coffre.supprimer(CIBLE_SESSION_AGY)).rejects.toThrow(
      /coffre Windows \(Supprimer\) en échec : Accès refusé/
    )
  })

  it('trouverSession rend le NOM de l’entrée désignée par le code de sortie', async () => {
    const { executer, appels } = fauxPowerShell(10)
    expect(await coffreAgyWindows(executer).trouverSession()).toBe('gemini:antigravity')
    expect(await coffreAgyWindows(fauxPowerShell(11).executer).trouverSession()).toBe(
      'gemini:antigravity-unified'
    )
    expect(await coffreAgyWindows(fauxPowerShell(2).executer).trouverSession()).toBeUndefined()
    await expect(coffreAgyWindows(fauxPowerShell(12).executer).trouverSession()).rejects.toThrow(
      /en échec/
    )
    expect(scriptEnvoye(appels[0].args)).toContain(
      "[CoffreAutowinAgy]::Trouver(@('gemini:antigravity', 'gemini:antigravity-unified'), 0)"
    )
  })

  it('supprimer et attendreSession traduisent leur code de sortie', async () => {
    expect(
      await coffreAgyWindows(fauxPowerShell(0).executer).supprimer('autowin-agy:compte-2')
    ).toBe('supprimee')
    expect(
      await coffreAgyWindows(fauxPowerShell(2).executer).supprimer('autowin-agy:compte-2')
    ).toBe('absente')
    expect(await coffreAgyWindows(fauxPowerShell(2).executer).attendreSession(50)).toBe(false)
    const { executer, appels } = fauxPowerShell(11)
    expect(await coffreAgyWindows(executer).attendreSession(90_000)).toBe(true)
    expect(scriptEnvoye(appels[0].args)).toContain(
      "[CoffreAutowinAgy]::Trouver(@('gemini:antigravity', 'gemini:antigravity-unified'), 90000)"
    )
    // Le délai du processus couvre l'attente demandée.
    expect(appels[0].timeout).toBeGreaterThan(90_000)
  })

  it('refuse un nom d’entrée qui pourrait sortir de ses apostrophes, avant tout lancement', async () => {
    const { executer, appels } = fauxPowerShell(0)
    const coffre = coffreAgyWindows(executer)
    await expect(coffre.supprimer("x'); Remove-Item C:\\ -Recurse; ('")).rejects.toThrow(
      /nom d'entrée du coffre refusé/
    )
    await expect(coffre.copier(CIBLE_SESSION_AGY, 'autowin-agy:compte 2')).rejects.toThrow(/refusé/)
    expect(appels).toEqual([])
  })

  it('le script compile le C# puis sort avec le code de son unique appel', () => {
    const script = scriptDuCoffre("Supprimer('autowin-agy:default')")
    expect(script.split('\n')[0]).toBe("$ErrorActionPreference = 'Stop'")
    expect(script).toMatch(/Add-Type -TypeDefinition @'\n[\s\S]+\n'@\n\$code = /)
    expect(script.trim().endsWith('exit $code')).toBe(true)
  })
})

describe('processus agy vivants', () => {
  it('ne garde que le PID et la sous-commande', () => {
    expect(lireProcessusAgy('4242 acp\r\n17 usage\r\n\r\n99 ?\r\nbruit\r\n')).toEqual([
      { pid: 4242, commande: 'acp' },
      { pid: 17, commande: 'usage' },
      { pid: 99, commande: '?' }
    ])
    expect(lireProcessusAgy('')).toEqual([])
  })

  it('lit les processus par un script sans Add-Type ; un échec se lève', async () => {
    const { executer, appels } = fauxPowerShell(0, '4242 acp\r\n')
    await expect(processusAgyVivants(executer)).resolves.toEqual([{ pid: 4242, commande: 'acp' }])
    expect(scriptEnvoye(appels[0].args)).toContain("Name='agy.exe'")
    await expect(
      processusAgyVivants(fauxPowerShell(1, '', 'WMI indisponible').executer)
    ).rejects.toThrow(/WMI indisponible/)
  })
})
