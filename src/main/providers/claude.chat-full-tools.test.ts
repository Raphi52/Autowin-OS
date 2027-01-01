import { describe, expect, it, vi } from 'vitest'
import { lancerPar, optionDe, outilsDe } from './claude-lance.test-helpers'
import { reglagesCliAutowin } from './claude'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

/**
 * TOUR DE CHAT PLEINEMENT OUTILLÉ — décision explicite de l'utilisateur (2026-08-26) :
 * « Tout ouvrir : Bash + Write + Edit, et ajuster les 3 tests qui verrouillent ».
 *
 * Avant : le tour de chat partait sans Write/Edit et avec un Bash borné à 5 périmètres git
 * (`CHAT_READ_ONLY_SHELL`). Conséquence mesurée : une correction d'une ligne dans
 * `home-decor-scene.ts` a exigé une orchestration complète, qui répond depuis un worktree ISOLÉ —
 * donc à côté du dépôt que l'utilisateur regarde. Plusieurs tours ont été dépensés à expliquer un
 * refus au lieu de faire le travail.
 *
 * Ce que ces tests verrouillent, et qui doit rester FALSIFIABLE :
 *  1. la branche chat AUTORISE `Bash`, `Write`, `Edit` nus ;
 *  2. la frontière du fond autonome (`watchdog-read-only`) reste, elle, sans aucune écriture ni
 *     aucun shell — c'est le DISCRIMINANT : une ouverture faite « en gros » sur tout le fichier
 *     ferait tomber ce second test.
 *
 * Entrée qui doit faire échouer (2) : un `Write` ou un `Bash` chargé ou autorisé sur ce chemin.
 */

describe('tour de chat — outils de mutation ouverts', () => {
  it.each([
    'Bash',
    'Write',
    'Edit',
    'MultiEdit',
    // L'aide de Bash renvoie vers Monitor (« Foreground sleep is blocked »).
    'Monitor',
    'TaskStop'
  ])('charge ET autorise %s, nu : un seul des deux serait annoncé puis refusé', async (outil) => {
    const { charges, autorises } = outilsDe((await lancerPar['tour de chat']()).args)
    expect(charges).toContain(outil)
    expect(autorises).toContain(outil)
  })

  it('Monitor lance une commande : mêmes gardes que Bash, en échec fermé', () => {
    const [terminal, autres] = (
      reglagesCliAutowin('G.mjs', 'N.mjs') as {
        hooks: { PreToolUse: { matcher: string; hooks: Record<string, unknown>[] }[] }
      }
    ).hooks.PreToolUse
    expect(terminal.matcher.split('|')).toContain('Monitor')
    expect(terminal.hooks.every((h) => h.onFailure === 'block')).toBe(true)
    // Matchers DISJOINTS : un appel qui passerait deux fois compterait double au détecteur de boucle.
    expect(autres.matcher.split('|')).not.toContain('Monitor')
  })

  it('passe bypassPermissions — sans lui, les outils sont déclarés mais refusés', async () => {
    // `--tools`/`--allowedTools` déclarent et autorisent, mais le CLI retombe sur une demande
    // d'autorisation interactive sans ce mode — donc échoue en lancement non interactif.
    const { args } = await lancerPar['tour de chat']()
    expect(optionDe(args, '--permission-mode')).toBe('bypassPermissions')
  })

  it('ne conserve aucun périmètre git résiduel qui rétrécirait Bash', async () => {
    const { autorises } = outilsDe((await lancerPar['tour de chat']()).args)
    expect(autorises.filter((nom) => nom.startsWith('Bash'))).toEqual(['Bash'])
  })

  it('DISCRIMINANT — le fond autonome (watchdog) reste sans écriture ni shell', async () => {
    // Monitor exécute une commande : ouvert ici, il rouvrirait le shell que cette branche ferme.
    // La liste EXACTE, plus forte qu'une liste d'interdits : tout outil ajouté se voit.
    const { args } = await lancerPar['fond autonome']()
    const lecture = ['Read', 'Grep', 'Glob', 'WebFetch', 'WebSearch']
    expect(outilsDe(args)).toEqual({ charges: lecture, autorises: lecture })
    expect(args).not.toContain('bypassPermissions')
  })
})

/**
 * RECHERCHE D'OUTILS (lot 1/3, 2026-11-03). La doc du CLI : « If you deny
 * `ToolSearch` or leave it out of `--tools`, MCP tools load upfront instead ». Le tour de chat
 * listait ses outils natifs SANS lui : les 55 outils du serveur Autowin partaient en entier à chaque
 * appel. Mesuré sur le CLI 2.1.317, 40 outils MCP de test : 15 236 jetons écrits sans `ToolSearch`,
 * 6 015 (3 810 écrits + 2 205 relus) avec ; l'outil différé reste appelable (ToolSearch puis appel).
 * Entrée qui fait échouer ce test : `ToolSearch` retiré du tour de chat, ou chargé sans être autorisé
 * (il serait refusé au premier appel).
 */
describe('tour de chat — définitions des outils MCP chargées à la demande', () => {
  it('charge ET autorise ToolSearch, dans la liste partagée avec la question à côté', async () => {
    const { OUTILS_TOUR_DE_CHAT } = await import('./claude')
    const { args } = await lancerPar['tour de chat']()
    expect(optionDe(args, '--tools')).toBe(OUTILS_TOUR_DE_CHAT)
    expect(outilsDe(args).charges).toContain('ToolSearch')
    expect(outilsDe(args).autorises).toContain('ToolSearch')
  })
})
