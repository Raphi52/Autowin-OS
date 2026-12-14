import { describe, expect, it, vi } from 'vitest'
import { planProviderLogin, spawnLoginTerminal } from './provider-login'

describe('planProviderLogin', () => {
  it('claude sans compte vise → login `claude auth login`, dossier herite PURGE', () => {
    // La purge est le correctif du 2026-09-01 : un CLAUDE_CONFIG_DIR herite du shell parent
    // faisait authentifier le dossier d'un AUTRE compte, ce qui « remplacait » le compte courant.
    expect(planProviderLogin('claude')).toEqual({
      kind: 'terminal',
      command: 'Remove-Item Env:CLAUDE_CONFIG_DIR -ErrorAction SilentlyContinue; claude auth login'
    })
  })
  it('ChatGPT se connecte par le login officiel du CLI, dans un terminal', () => {
    expect(planProviderLogin('codex', 'C:\\outils\\codex.exe')).toEqual({
      kind: 'terminal',
      command: '& "C:\\outils\\codex.exe" login'
    })
  })
  it('compte ChatGPT ajouté : la connexion écrit dans SON dossier, pas dans ~/.codex', () => {
    // Sans ce préfixe, ajouter un second compte remplacerait la session du premier.
    expect(planProviderLogin('codex', 'C:\\outils\\codex.exe', 'C:\\d\\compte-2').command).toBe(
      '$env:CODEX_HOME = "C:\\d\\compte-2"; & "C:\\outils\\codex.exe" login'
    )
    expect(planProviderLogin('codex', undefined, 'C:\\d\\compte-2').command).toMatch(
      /\$env:CODEX_HOME = "C:\\d\\compte-2"; & "\$env:APPDATA\\npm\\codex\.cmd" login$/
    )
  })

  it('ChatGPT sans Codex installé : npm l’installe là où l’app le cherche, puis `codex login`', () => {
    // Défaut : un `codex login` nu tombait sur « n'est pas reconnu » et le bouton semblait mort.
    const commande = planProviderLogin('codex').command
    expect(commande).toContain('npm install -g --prefix "$env:APPDATA\\npm" @openai/codex')
    expect(commande).toMatch(/& "\$env:APPDATA\\npm\\codex\.cmd" login$/)
    expect(commande.indexOf('npm install')).toBeLessThan(commande.indexOf('codex.cmd'))
    // Sans npm, ou npm en échec : on s'arrête sur un message, au lieu d'un « codex n'est pas reconnu ».
    expect(commande).toMatch(/Get-Command npm[^}]*return \}/)
    expect(commande).toMatch(/\$LASTEXITCODE -ne 0\) \{[^}]*return \}/)
    // La commande traverse `cmd /c start` : rien hors ASCII, sinon les accents arrivent abîmés.
    expect(commande).toMatch(/^[\x20-\x7e]+$/)
  })
  it('MOTEURS RETIRÉS : Kimi et Gemini n’ont plus AUCUN plan de connexion', () => {
    // Contrôle négatif du retrait : réinjecter l'un de ces moteurs doit lever ici, plutôt
    // qu'ouvrir une console sur un moteur qui n'est plus branché (cf. routed-providers.ts).
    expect(() => planProviderLogin('kimi')).toThrow(/Aucun login connu/)
    expect(() => planProviderLogin('gemini')).toThrow(/Aucun login connu/)
  })
  it('provider inconnu → throw', () => {
    expect(() => planProviderLogin('provider-inconnu')).toThrow(/Aucun login connu/)
    expect(() => planProviderLogin('')).toThrow()
  })
})

describe('spawnLoginTerminal', () => {
  it('ouvre une fenêtre VISIBLE via cmd /c start + powershell, la commande après -Command, et unref', () => {
    const unref = vi.fn()
    const spawnFn = vi.fn(() => ({ unref })) as unknown as typeof import('node:child_process').spawn
    spawnLoginTerminal('claude auth login', { spawnFn })
    expect(spawnFn).toHaveBeenCalledTimes(1)
    const [exe, args, options] = (spawnFn as unknown as { mock: { calls: unknown[][] } }).mock
      .calls[0]
    expect(exe).toBe('cmd.exe')
    // `start` crée une fenêtre visible ; ExecutionPolicy Bypass pour les shims .ps1 ; commande après -Command
    expect(args).toEqual(
      expect.arrayContaining([
        '/c',
        'start',
        'powershell',
        '-ExecutionPolicy',
        'Bypass',
        '-NoExit',
        '-Command'
      ])
    )
    expect((args as string[])[(args as string[]).length - 1]).toBe('claude auth login')
    expect(options).toMatchObject({ detached: true, stdio: 'ignore', windowsHide: false })
    expect(unref).toHaveBeenCalled()
  })
  it('passe cwd quand fourni (codex → racine repo pour npm run)', () => {
    const spawnFn = vi.fn(() => ({
      unref: vi.fn()
    })) as unknown as typeof import('node:child_process').spawn
    spawnLoginTerminal('npm run codex:login', { spawnFn, cwd: 'C:\\Travail\\Autowin OS' })
    expect(spawnFn).toHaveBeenCalledWith(
      'cmd.exe',
      expect.any(Array),
      expect.objectContaining({ cwd: 'C:\\Travail\\Autowin OS' })
    )
  })
})
