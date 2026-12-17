import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, it } from 'vitest'

const rendererRoot = join(process.cwd(), 'src', 'renderer', 'src')

function source(relativePath: string): string {
  return readFileSync(join(rendererRoot, relativePath), 'utf8')
}

describe('frontend cleanup guard', () => {
  it('keeps superseded assets out of the renderer sources', () => {
    expect(existsSync(join(rendererRoot, 'assets', 'autowin-galaxy-bg.png'))).toBe(false)
    expect(existsSync(join(rendererRoot, 'assets', 'autowin-logo.png'))).toBe(false)
  })

  it.each([
    ['components/BehaviourView.css', '.behaviour-context-bar'],
    ['components/BehaviourView.css', '.behaviour-reader'],
    ['components/ChatView.css', '.proof-lightbox'],
    ['components/ChatView.css', '.action-name'],
    ['assets/cosmic-outline.css', '.action-event'],
    ['assets/cosmic-outline.css', '.capability-controls'],
    ['components/SourceControlPane.css', '.sc-promptbar'],
    ['components/GraphView.css', '.panel-tabs'],
    ['components/GraphView.css', '.lod-presets'],
    ['components/GraphView.css', '.graph-toolbar__title'],
    ['components/GraphView.css', '.float-tooltip-kap'],
    ['components/TicketsView.css', '.tickets-batch-progress'],
    ['components/ObservatoryView.css', '.observatory-call-sent'],
    ['assets/ui-system.css', '.surface-card'],
    ['assets/cosmic-outline.css', '.behaviour-reader'],
    // L'entree `components/WorktreeMapView.css` a ete retiree AVEC son fichier : garder un test qui
    // lit une feuille supprimee ne verifie plus une interdiction, il jette.
    ['components/WorktreeView.css', '.git-ledger__ref-catalog']
  ])('does not restore stale selector %s → %s', (file, selector) => {
    expect(source(file)).not.toContain(selector)
  })

  it('ne monte QU’UNE vue Worktrees — et c’est la frise git', () => {
    // Historique de ce garde-fou, en deux temps. Il a d'abord exige l'INVERSE (que `WorktreeView`
    // n'existe PAS et que `App.tsx` monte `WorktreeMapView`), et il rougissait a chaque run depuis que
    // l'utilisateur avait redemande la frise. Corrige, il interdisait ensuite de monter la carte EN
    // PLUS de la frise, la carte restant dans le depot sans etre branchee.
    //
    // La carte est desormais SUPPRIMEE (decision utilisateur du 2026-08-13) : elle n'avait aucun
    // consommateur, deux gardes-fous la surveillaient pour rien, et deux tours de travail ont ete
    // depenses a aligner une vue que l'app ne montait pas. Ne reste donc a garantir qu'une chose :
    // l'onglet monte la frise, et aucun fichier ne ressuscite la carte sans qu'on le voie ici.
    expect(source('App.tsx')).toContain("<WorktreeView active={tab === 'worktree'} />")
    expect(existsSync(join(rendererRoot, 'components', 'WorktreeView.tsx'))).toBe(true)
    expect(existsSync(join(rendererRoot, 'components', 'WorktreeMapView.tsx'))).toBe(false)
  })

  it('mounts NO startup preflight popup — the Settings « ! » carries the alert', () => {
    // La popup de demarrage (FirstRunWizard) est retiree a la demande de l'utilisateur (
    // 2026-10-15) : un prerequis en echec s'annonce par le « ! » de Settings, 30 s apres le lancement.
    // Ce garde-fou refuse qu'une fenetre de demarrage revienne sans qu'on le voie ici.
    const app = source('App.tsx')
    expect(app).not.toContain('<FirstRunWizard />')
    expect(app).not.toContain('<PreflightBanner />')
    expect(existsSync(join(rendererRoot, 'components', 'FirstRunWizard.tsx'))).toBe(false)
    expect(app).toContain('data-testid="nav-settings-alert"')
  })

  it('does not remount Worktree when its tab visibility changes', () => {
    // Surveille la vue REELLEMENT montee. Il visait `WorktreeMapView`, qui n'est plus branchee : un
    // garde-fou pointe sur du code mort passe toujours, et ne protege plus rien.
    expect(source('components/WorktreeView.tsx')).not.toContain(
      "key={active ? 'active' : 'inactive'}"
    )
  })

  it('suspends the 3D graph while Knowledge is hidden', () => {
    const graph = source('components/GraphView.tsx')
    expect(graph).toContain('pauseAnimation')
    expect(graph).toContain('resumeAnimation')
  })

  it('suspends Workflows event listeners while its tab is hidden', () => {
    expect(source('App.tsx')).toContain("<WorkflowProfilesView active={tab === 'workflows'} />")
    expect(source('components/WorkflowProfilesView.tsx')).toContain('if (!active) return')
    expect(existsSync(join(rendererRoot, 'components', 'AgentStudioView.tsx'))).toBe(false)
    expect(existsSync(join(rendererRoot, 'components', 'AgentsTopologyView.tsx'))).toBe(false)
  })

  // L'écran « Agent Studio » n'existe plus : un texte qui y renvoie envoie l'utilisateur nulle part.
  // Les commentaires et les clés techniques (`agent-studio-default`) ne sont pas affichés.
  it('aucun texte affiché ne renvoie à l écran Agent Studio supprimé', () => {
    const racine = process.cwd()
    const fautifs: string[] = []
    for (const base of ['src/renderer/src', 'src/main', 'src/shared']) {
      for (const chemin of readdirSync(join(racine, base), { recursive: true, encoding: 'utf8' })) {
        if (!/\.tsx?$/.test(chemin) || /\.(test|fixture)\.tsx?$/.test(chemin)) continue
        const texte = readFileSync(join(racine, base, chemin), 'utf8')
        if (!/Agents? Studio/.test(texte)) continue
        const sansCommentaires = texte
          .replace(/\/\*[\s\S]*?\*\//g, '')
          .replace(/(^|\s)\/\/.*$/gm, '')
        if (/Agents? Studio/.test(sansCommentaires)) fautifs.push(`${base}/${chemin}`)
      }
    }
    expect(fautifs).toEqual([])
  })

  /*
   * AUCUNE TRACE DE MISE AU POINT DANS L'INTERFACE LIVREE.
   *
   * Defaut vecu le 2026-09-06 : un travail recupere depuis une copie isolee portait deux
   * `console.log` de debogage (« PANEL EFFET », « DOIT »). Ils ont traverse la relecture, les 373
   * tests du chat et la publication SANS que rien ne les arrete — cette garde de proprete existait
   * pourtant, mais elle ne regardait que les feuilles de style et les montages de vues. Une trace
   * de mise au point livree bavarde dans la console de tous les utilisateurs et peut exposer des
   * donnees internes. `console.warn` et `console.error` restent AUTORISES : ce sont des signaux
   * destines a etre lus, pas des traces oubliees.
   */
  it('ne livre aucun console.log de mise au point dans le renderer', () => {
    const fautifs: string[] = []
    const parcourir = (dossier: string): void => {
      for (const entree of readdirSync(dossier, { withFileTypes: true })) {
        const chemin = join(dossier, entree.name)
        if (entree.isDirectory()) {
          parcourir(chemin)
          continue
        }
        if (!/\.(ts|tsx)$/.test(entree.name) || /\.test\.tsx?$/.test(entree.name)) continue
        readFileSync(chemin, 'utf8')
          .split('\n')
          .forEach((ligne, index) => {
            if (/(^|[^.\w])console\.log\(/.test(ligne))
              fautifs.push(`${relative(rendererRoot, chemin)}:${index + 1}`)
          })
      }
    }
    parcourir(rendererRoot)

    expect(fautifs).toEqual([])
  })
})
