// @vitest-environment happy-dom
/**
 * Bloc Actions en variante C3 « frise » (choix de l'utilisateur, 2026-09-24) :
 * bilan dans l'en-tete, barre de temps (un segment par action), frise avec l'etat de chaque action.
 * L'etat vient des lignes de FIN emises par `claude.ts` au resultat d'outil (`Bash échoué - 31 s`).
 */
import { describe, expect, it, vi } from 'vitest'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { ThinkingBlock } from './ThinkingBlock'
import { actionsDuTour, bilanDesActions, statutLisible } from './thinking-block-corps'

const JOURNAL = [
  'Read · src/a.ts',
  'Read terminé - 2 s',
  'Bash · npm test',
  'Bash en cours - 30 s',
  'Bash échoué - 31 s',
  'Edit · src/a.ts',
  'Edit terminé - 1 s',
  'Bash · npm test',
  'Bash en cours - 7 s'
]

describe('bloc Actions — frise C3', () => {
  it('garde une ligne par commande ChatGPT et rattache l’échec à celle qui finit en premier', () => {
    const journal = [
      'PowerShell · npm test',
      'PowerShell_2 · git status',
      'PowerShell_2 échoué - 1 s',
      'PowerShell_2 erreur - Erreur git'
    ]
    expect(statutLisible(journal[1]!)).toBe('PowerShell · git status')
    expect(actionsDuTour(journal, undefined)).toMatchObject([
      { texte: 'PowerShell · npm test', famille: 'commande', etat: 'encours' },
      {
        texte: 'PowerShell · git status — 1 s',
        outil: 'PowerShell',
        famille: 'commande',
        etat: 'ko',
        erreur: 'Erreur git'
      }
    ])
    const fin = actionsDuTour([...journal, 'PowerShell terminé - 12 s'], undefined, true)
    expect(fin.map((a) => [a.etat, a.secondes])).toEqual([
      ['ok', 12],
      ['ko', 1]
    ])
  })

  it('ne lit pas un état ou un tiret dans la commande comme une fin d’action', () => {
    const commande = "PowerShell · rg 'terminé - ok — fin' src"
    const journal = [commande, 'PowerShell terminé - 3 s']
    expect(actionsDuTour(journal, undefined).map((a) => a.texte)).toEqual([commande + ' — 3 s'])
  })

  it('replie fins et battements sur la ligne de leur action, avec état et durée', () => {
    const actions = actionsDuTour(JOURNAL, 'Bash en cours - 7 s')
    expect(actions.map((a) => [a.texte, a.etat, a.secondes, a.famille])).toEqual([
      ['Read · src/a.ts — 2 s', 'ok', 2, 'lire'],
      ['Bash · npm test — 31 s', 'ko', 31, 'commande'],
      ['Edit · src/a.ts — 1 s', 'ok', 1, 'modifier'],
      ['Bash · npm test — 7 s', 'encours', 7, 'commande']
    ])
    expect(bilanDesActions(actions)).toBe('4 · 1 échec · 41 s')
  })

  // R5 (2026-10-10) : l'en-tete ECRIT le nombre et la duree ; le bilan complet (echecs
  // compris) reste son infobulle. DEUX LIGNES (2026-10-12, « Rond de verre ») : la barre
  // de temps sous la ligne devient le ROND a gauche — le nombre, teinte par l'exception la
  // plus grave — et la seconde ligne porte la legende des outils, colores seulement sur
  // l'exception. Visible bloc plie.
  it('dessine le rond, sa couleur, la legende et une ligne de frise par action', async ({
    onTestFinished
  }) => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    onTestFinished(() => {
      vi.unstubAllGlobals()
    })
    const host = document.createElement('div')
    document.body.appendChild(host)
    const root = createRoot(host)
    await act(async () => {
      root.render(
        createElement(ThinkingBlock, {
          text: '',
          done: false,
          status: 'Bash en cours - 7 s',
          statusLog: JOURNAL
        })
      )
    })
    const rond = host.querySelector('[data-testid="action-block-compte"]')
    // Le nombre est DANS le rond ; sa couleur dit l'exception la plus grave — ici l'echec, qui
    // prime sur l'action encore en cours.
    expect(rond?.querySelector('.anneau-nombre')?.textContent).toBe('4')
    expect(rond?.getAttribute('data-etats')).toBe('ok ko ok encours')
    expect(rond?.getAttribute('data-verdict')).toBe('ko')
    expect(host.querySelector('[data-testid="action-block-duree"]')?.textContent).toBe('41 s')
    expect(host.querySelector('[data-testid="action-block-capsule"]')?.getAttribute('title')).toBe(
      '4 · 1 échec · 41 s'
    )
    // DANS l'en-tete (visible bloc plie), et une seule fois : la barre de temps n'existe plus.
    expect(
      host.querySelector(
        '[data-testid="action-block"] > summary [data-testid="action-block-compte"]'
      )
    ).not.toBeNull()
    expect(host.querySelector('.thinking-frise-barre')).toBeNull()
    // Legende « couleur sur l'exception » : les reussites sans point, l'echec et l'action en cours
    // avec le leur — dans l'ordre des arcs.
    const legende = [
      ...host.querySelectorAll(
        '[data-testid="action-block"] > summary [data-testid="legende-outil"]'
      )
    ]
    expect(
      legende.map((l) => [
        l.textContent,
        l.getAttribute('data-etat'),
        Boolean(l.querySelector('.legende-point'))
      ])
    ).toEqual([
      ['Read', 'ok', false],
      ['Bash', 'ko', true],
      ['Edit', 'ok', false],
      ['Bash', 'encours', true]
    ])
    const lignes = [...host.querySelectorAll('[data-testid="action-frise-ligne"]')]
    expect(lignes.map((l) => l.getAttribute('data-etat'))).toEqual(['ok', 'ko', 'ok', 'encours'])
    // Le texte du corps reste les lignes d'action, une par ligne (contrat des tests existants).
    expect(host.querySelector('[data-testid="action-block-body"]')?.textContent).toBe(
      'Read · src/a.ts — 2 s\nBash · npm test — 31 s\nEdit · src/a.ts — 1 s\nBash · npm test — 7 s'
    )
    await act(async () => root.unmount())
    host.remove()
  })

  it('tour terminé sans lignes de fin (ancien historique) : aucune action n’est laissée en cours', () => {
    expect(actionsDuTour(['Read · a', 'Grep · b'], undefined, true).map((a) => a.etat)).toEqual([
      'ok',
      'ok'
    ])
  })

  it('replie les actions agy (`outil : cible` + `outil terminé - N s`) sur une seule ligne avec la bonne famille', () => {
    const actions = actionsDuTour(
      [
        'read_file : src/a.ts',
        'read_file terminé - 1 s',
        'edit_file : src/a.ts',
        'edit_file terminé - 2 s',
        'run_command : npm test',
        'run_command échoué - 3 s'
      ],
      undefined,
      false
    )
    expect(actions).toHaveLength(3)
    expect(actions.map((a) => [a.outil, a.famille, a.etat, a.secondes])).toEqual([
      ['read_file', 'lire', 'ok', 1],
      ['edit_file', 'modifier', 'ok', 2],
      ['run_command', 'commande', 'ko', 3]
    ])
  })
})
