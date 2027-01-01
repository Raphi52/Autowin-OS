import { describe, expect, it } from 'vitest'
import { statusEstUneAction, statusEstUneLecture, statutComplet } from './chat-turn-messages'
import { jouerLePilote, type Etape } from './banc-du-pilote.test-helpers'

/**
 * FAUSSE ALERTE « tu as ANNONCÉ ce que tu allais faire, sans rien faire ».
 *
 * Mesuré le 2026-09-22 : le tour avait créé `.arena/banc-roblox/lance-bras.sh` (Write),
 * modifié `skills/banc-roblox/SKILL.md` (Edit) et joué deux tests (Bash) — et le garde a répondu
 * « aucune commande n'a été exécutée ». Cause : `anyActionExecuted` n'est levé que par un `<cmd>`
 * Autowin ; les outils NATIFS du modèle passent par `chunk.status`, où seule la LECTURE était
 * reconnue (`statusEstUneLecture`). Le garde a donc exigé de refaire un travail déjà fait.
 */
describe('statusEstUneAction — un outil natif qui agit compte comme une action', () => {
  it('Write, Edit, MultiEdit et NotebookEdit sont des actions', () => {
    expect(statusEstUneAction('Write · D:/AutoWinOS/.arena/banc-roblox/lance-bras.sh')).toBe(true)
    expect(statusEstUneAction('Edit · skills/banc-roblox/SKILL.md')).toBe(true)
    expect(statusEstUneAction('MultiEdit · a.ts')).toBe(true)
    expect(statusEstUneAction('NotebookEdit · n.ipynb')).toBe(true)
  })

  it('un Bash qui n’est pas une simple lecture est une action', () => {
    expect(statusEstUneAction('Bash · npx vitest run src/main/x.test.ts')).toBe(true)
    expect(statusEstUneAction('Bash · tar -cf a.tar b && rm -rf b')).toBe(true)
  })

  it('CONTRE-EXEMPLE — une lecture n’est pas une action', () => {
    expect(statusEstUneAction('Read · src/main/agent-pilot/agent-pilot.ts')).toBe(false)
    expect(statusEstUneAction('Grep · motif')).toBe(false)
    expect(statusEstUneAction('Bash · cat fichier.txt')).toBe(false)
    expect(statusEstUneAction('')).toBe(false)
    expect(statusEstUneAction(undefined)).toBe(false)
  })

  /*
   * Codex passe par PowerShell : ses commandes n'étaient ni des lectures ni des actions. Mesuré sur
   * 30 jours : 73 de ses 229 tours relancés « tu n'as rien lu » après des dizaines de lectures, et
   * refaits en entier (333 minutes).
   */
  it('PowerShell : ce qui lit est une lecture, ce qui écrit est une action', () => {
    for (const lecture of [
      "PowerShell · rg -n 'perf.gels' src | Select-Object -First 10",
      "PowerShell · $n=0; Get-Content -Encoding utf8 -LiteralPath 'src/a.ts' | ForEach-Object { $n++ }",
      'PowerShell · $lignes = Get-Content src/a.ts',
      'PowerShell_2 · Get-ChildItem src -Recurse | Measure-Object',
      'PowerShell · git log -1',
      'Terminal · cat src/a.ts',
      'command_execution · "C:\\windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command \'Get-Content src/a.ts\''
    ]) {
      expect(statusEstUneLecture(lecture), lecture).toBe(true)
      expect(statusEstUneAction(lecture), lecture).toBe(false)
    }
    for (const action of [
      "PowerShell · Set-Content -Path a.txt -Value 'x'",
      'PowerShell · git commit -m x',
      'PowerShell · npx vitest run src/a.test.ts',
      'PowerShell_2 · Remove-Item -Recurse dist'
    ]) {
      expect(statusEstUneAction(action), action).toBe(true)
      expect(statusEstUneLecture(action), action).toBe(false)
    }
    // Une fin ou un battement parle d'une commande déjà classée à son départ.
    expect(statusEstUneAction('PowerShell terminé - 3 s')).toBe(false)
    expect(statusEstUneLecture('PowerShell terminé - 3 s')).toBe(false)
  })

  /*
   * Une commande émet son DÉPART (`Bash · grep …`), ses BATTEMENTS et sa FIN : seul le départ porte
   * la commande. Lire « terminé - 3 s » comme une commande en faisait une ACTION — un tour
   * qui n'avait fait que lire passait pour un tour qui avait agi.
   */
  it('les lignes de fin et de battement d’un Bash ne sont pas des actions', () => {
    expect(statusEstUneAction('Bash · grep -rn statusEstUneAction src')).toBe(false)
    expect(statusEstUneAction('Bash terminé - 3 s')).toBe(false)
    expect(statusEstUneAction('Bash échoué - 25 s')).toBe(false)
    expect(statusEstUneAction('Bash terminé - 2 min 30 s')).toBe(false)
    expect(statusEstUneAction('Bash en cours - 1 min')).toBe(false)
    expect(statusEstUneAction('Bash en cours - 1 min - grep -rn statusEstUneAction src')).toBe(
      false
    )
    expect(statusEstUneAction('Bash erreur - Exit code 1 · grep: src/x: No such file')).toBe(false)
    // Le départ d'une commande qui agit reste une action, comme un Bash sans commande.
    expect(statusEstUneAction('Bash · rm -rf build')).toBe(true)
    expect(statusEstUneAction('Bash')).toBe(true)
  })

  const ANNONCE = { texte: 'J’ai trouvé la fonction. Je vais corriger le classement maintenant.' }
  const relancePourAnnonce = async (geste: Etape): Promise<boolean> => {
    const demande = 'corrige statusEstUneAction'
    const { envois } = await jouerLePilote({ demande, appels: [[geste, ANNONCE]] })
    return envois.some((envoi) => envoi.includes('tu as ANNONCÉ ce que tu allais faire'))
  }
  // Le libellé est coupé : seule la commande entière dit qu'elle écrit.
  const longue = `R=/d/x; for d in a b; do cat ${'long/'.repeat(30)}f; done; rm -r "$R"`

  it.each<[string, Etape]>([
    ['un fichier modifié', { status: 'Edit · src/a.ts' }],
    ['un test joué', { status: 'Bash · npx vitest run src/a.test.ts' }],
    [
      'une écriture après la coupure du libellé',
      { status: `Bash · ${longue.slice(0, 120)}`, statusTarget: longue }
    ]
  ])('le garde « annonce sans action » se tait après %s', async (_cas, geste) => {
    expect(await relancePourAnnonce(geste)).toBe(false)
  })

  it('le garde « annonce sans action » relance après une simple lecture', async () => {
    expect(await relancePourAnnonce({ status: 'Read · src/a.ts' })).toBe(true)
  })
})

/**
 * LECTURE COMPOSÉE — (2026-09-25). « A agi » n'est plus « le 1er mot n'est pas un
 * lecteur » : c'est « AU MOINS UN segment n'est ni une lecture ni neutre, ou écrit dans un fichier ».
 * Sans cela, reconnaître `date; …; cat y` comme lecture aurait fait passer `date; rm -rf x; cat y`
 * pour un tour sans action.
 */
describe('statusEstUneAction sur une commande composée (conv-861)', () => {
  it('une lecture composée pure n’est pas une action', () => {
    expect(
      statusEstUneAction(
        'Bash · cd /d/AutoWinOS; date \'+%H:%M\'; tail -2 j.txt; ls x | grep -E "^m3|fin"'
      )
    ).toBe(false)
    expect(statusEstUneAction('Bash · N=/d/x; tail -12 $N/journal.txt 2>/dev/null')).toBe(false)
  })

  it('un seul segment qui agit suffit, où qu’il soit', () => {
    expect(statusEstUneAction('Bash · date; rm -rf x; cat y')).toBe(true)
    expect(statusEstUneAction('Bash · cat a > b')).toBe(true)
    expect(statusEstUneAction("Bash · sed -i 's/a/b/' f.ts")).toBe(true)
    expect(statusEstUneAction('Bash · T=$(mktemp -d); cat x')).toBe(true)
  })
})

/**
 * LA COMMANDE ENTIÈRE, PAS SON MOIGNON — rejeu des 134 commandes Bash (2026-09-25).
 * Le libellé est coupé à 120 caractères ; `R=...; DEST=...; for d in ...` y ressemblait à une
 * lecture pure alors que son `cp` / `rm -r` venait après la coupure.
 */
describe('statutComplet : la commande entière est jugée (conv-861)', () => {
  const longue =
    'R=/c/Users/x/.claude/runs; DEST=/d/AutoWinOS/.arena/banc-roblox/essais/t4-2026-09-24/runs; ' +
    'for d in t4-a-2 t4-b-1; do cp -rp "$R/$d" "$DEST/$d" && rm -r "$R/$d"; done'
  const coupe = `Bash · ${longue.slice(0, 120)}`

  it('reconstruit `Outil · cible` depuis statusTarget, et seulement cette forme', () => {
    expect(statutComplet(coupe, longue)).toBe(`Bash · ${longue}`)
    expect(statutComplet('Read · a.ts')).toBe('Read · a.ts')
    expect(statutComplet('Bash en cours - 2 min - banc', 'banc')).toBe(
      'Bash en cours - 2 min - banc'
    )
    expect(statutComplet(undefined)).toBe('')
  })

  it('le cp / rm après la coupure est une ACTION', () => {
    expect(statusEstUneAction(statutComplet(coupe, longue))).toBe(true)
  })

  it('un caractère échappé n’est ni une substitution ni un séparateur', () => {
    // Chaînes JS : `\\` donne UNE barre oblique dans la commande (grep -rn "subtitle: \`\${" src).
    expect(statusEstUneAction('Bash · grep -rn "subtitle: \\`\\${" src')).toBe(false)
    expect(statusEstUneAction('Bash · grep -n a\\;b f.ts')).toBe(false)
  })
})
