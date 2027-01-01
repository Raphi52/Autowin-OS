import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { noyauReel } from '../app/os-reel.test-helpers'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { Orchestrator, type WorkflowRunOverride } from '../orchestration/orchestrator'
import { loadWorkflowSelections, workflowForConversation } from './workflow-selection'

let dossier: string
let chemin: string

beforeEach(() => {
  dossier = mkdtempSync(join(tmpdir(), 'wf-sel-'))
  chemin = join(dossier, 'workflow-selection.json')
})
afterEach(() => supprimerArbre(dossier))

describe('un workflow par conversation', () => {
  it('une conversation sans choix n’impose rien', () => {
    expect(workflowForConversation({ byConversation: {} }, 'conv-x')).toBeUndefined()
    expect(workflowForConversation({ byConversation: { a: 'x' } }, undefined)).toBeUndefined()
  })
})

describe('survie au disque', () => {
  it('un BOM ne fait pas perdre silencieusement tous les réglages', () => {
    // Déjà vu sur ce projet : PowerShell pose un BOM, JSON.parse jette, le catch retombe sur vide et
    // le réglage disparaît sans un mot.
    writeFileSync(chemin, '﻿' + JSON.stringify({ byConversation: { a: 'rapide' } }), 'utf8')
    expect(loadWorkflowSelections(chemin).byConversation).toEqual({ a: 'rapide' })
  })

  it('un fichier corrompu ne fait pas échouer le démarrage', () => {
    writeFileSync(chemin, 'pas du json', 'utf8')
    expect(loadWorkflowSelections(chemin)).toEqual({ byConversation: {} })
  })

  it('une valeur non textuelle est écartée, pas chargée', () => {
    writeFileSync(chemin, JSON.stringify({ byConversation: { a: 42, b: 'ok' } }), 'utf8')
    expect(loadWorkflowSelections(chemin).byConversation).toEqual({ b: 'ok' })
  })

  it('un fichier absent vaut « aucun choix »', () => {
    expect(loadWorkflowSelections(join(dossier, 'absent.json'))).toEqual({ byConversation: {} })
  })
})

describe('le choix atteint réellement le run du chat', () => {
  // Un magasin parfait que personne n'interroge au moment d'exécuter ne change RIEN au déroulé : le
  // défaut d'origine était exactement là — une sélection persistée que nul consommateur ne lisait.
  // L'ordre entre choix automatique et workflow actif est prouvé dans `app/os.workflow-par-defaut.test.ts`.
  afterEach(() => vi.restoreAllMocks())

  const TACHE =
    'Implémente le thème actuel dans toutes les vues, avec un test qui vérifie les couleurs.'

  /** Une demande de `fil` au vrai noyau : le workflow reçu par l'orchestrateur, et les appels au modèle. */
  async function lancer(
    fil: string,
    tache: string,
    reponse: () => Promise<{ text: string }>
  ): Promise<{ recu?: WorkflowRunOverride; departs: number; appels: number }> {
    const profil = (id: string, name: string): unknown => ({ id, name, phases: ['frame', 'build'] })
    const { os } = noyauReel({
      preparer: (donnees) => {
        writeFileSync(
          join(donnees, 'workflow-profiles.json'),
          JSON.stringify({
            profiles: [profil('a-la-main', 'Choisi à la main'), profil('auto', 'Choisi seul')],
            activeId: null,
            seeded: true
          })
        )
        writeFileSync(
          join(donnees, 'workflow-selection.json'),
          JSON.stringify({ byConversation: { 'conv-choisi': 'a-la-main' } })
        )
      }
    })
    const envoi = vi.spyOn(os.registry, 'send').mockImplementation(reponse as never)
    const recus: Array<WorkflowRunOverride | undefined> = []
    vi.spyOn(Orchestrator.prototype, 'run').mockImplementation(async function (this: Orchestrator) {
      recus.push(this.deps.currentWorkflow?.())
      return { result: '' } as never
    })
    const args = [tache, ...Array(6).fill(undefined), fil] as unknown
    await os.runTask(...(args as Parameters<typeof os.runTask>))
    return { recu: recus[0], departs: recus.length, appels: envoi.mock.calls.length }
  }
  const choisitSeul = async (): Promise<{ text: string }> => ({
    text: 'WORKFLOW: auto'
  })

  it('le workflow choisi à la main pilote le run, sans interroger de modèle', async () => {
    const { recu, appels } = await lancer('conv-choisi', TACHE, choisitSeul)
    expect(recu).toMatchObject({ explicit: true, identity: { name: 'Choisi à la main' } })
    expect(appels).toBe(0)
  })

  /** Sans ce branchement, le choix automatique existerait, parfaitement testé, et jamais appelé. */
  it('faute de choix manuel, le modèle est sollicité et son choix pilote le run', async () => {
    const { recu, appels } = await lancer('conv-libre', TACHE, choisitSeul)
    expect(appels).toBe(1)
    expect(recu?.identity).toEqual({ name: 'Choisi seul', source: 'modele' })
  })

  it('une demande de trois mots ne paie pas ce choix et part sans workflow', async () => {
    expect(await lancer('conv-libre', 'corrige ça vite', choisitSeul)).toEqual({
      recu: undefined,
      departs: 1,
      appels: 0
    })
  })

  it('le modèle en panne n’empêche pas le run de partir', async () => {
    const panne = await lancer('conv-libre', TACHE, () => Promise.reject(new Error('en panne')))
    expect(panne).toEqual({ recu: undefined, departs: 1, appels: 1 })
  })
})
