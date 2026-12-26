/**
 * UNE DEMANDE FINIE N'ATTEND PAS LA SUIVANTE DU MÊME FIL. Vécu le 25/12/2026 (conv-444) : un panneau fini, d'abord
 * retenu par un réglage, a attendu une journée de plus parce que la demande suivante avait des tests rouges. La
 * porte juge toute la copie d'un bloc : au refus, l'état laissé par la dernière demande finie est rejugé seul.
 */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import {
  APRES,
  AVANT,
  CLOTURE,
  DEMANDE,
  FICHIER,
  corrige,
  ouvrirApp,
  type Appel
} from './fin-de-tour.harness'

const SUITE = 'Change encore le total.'
const ROUGE = 'total : 99\n'
const REPARE = 'total : 12\ntitre : facture\n'
const ENTREE_SEULE = /✅ .*entré dans main sans attendre la demande suivante/u
// Trois tours et leurs contrôles par cas, sur un poste souvent chargé.
const DELAI = 300_000

/** La demande 1 est finie dans la copie, mais un réglage à moitié allumé l'a retenue. */
async function premiereDemandeRetenue(premier: Appel = corrige()) {
  const app = await ouvrirApp({ controle: true })
  const envoyerTour = vi.fn(async (_fil: string, _prompt: string) => ({ ok: true }))
  app.reparationDuRefus.envoyerTour = envoyerTour
  const controles = vi.spyOn(app.bus, 'verifierAvantPublication')
  const git = (...args: string[]): string =>
    execFileSync('git', args, { cwd: app.depot, encoding: 'utf8' }).trim()
  app.os.setGitApresFil(false)
  await app.tour(DEMANDE, [premier])
  app.os.setGitApresFil(true)
  expect(app.etat().branche).toBe(false)
  expect(controles).not.toHaveBeenCalled()
  return {
    ...app,
    envoyerTour,
    controles,
    git,
    suite: (ecrit: string, demande = SUITE) => app.tour(demande, [{ ecrit, dit: CLOTURE }]),
    dansLaBranche: () => git('show', `HEAD:${FICHIER}`) + '\n',
    dansLaCopie: () => readFileSync(join(app.copie()!, FICHIER), 'utf8')
  }
}

describe('une demande finie, puis une demande rouge dans le même fil', () => {
  it(
    'la première entre seule et part, la seconde reste dans la copie et se répare',
    async () => {
      const app = await premiereDemandeRetenue()
      await app.suite(ROUGE)

      expect(app.dansLaBranche()).toBe(APRES)
      expect(app.git('status', '--porcelain')).toBe('')
      expect(app.git('log', '-1', '--format=%B')).toContain(`Porte: ${app.id}`)
      expect(app.dansLaCopie()).toBe(ROUGE)
      expect(app.controles).toHaveBeenCalledTimes(2)
      expect(app.ajouter).toHaveBeenCalledExactlyOnceWith(app.id, [], app.id, {
        commitsLocaux: true
      })
      expect(app.avis()).toMatch(ENTREE_SEULE)
      expect(app.avis()).toContain('Envoi en réparation')
      expect(app.envoyerTour).toHaveBeenCalledOnce()

      // La réparation finit la seconde demande : elle entre par-dessus la première, sans la défaire.
      await app.suite(REPARE, app.envoyerTour.mock.calls[0]![1])
      expect(app.dansLaBranche()).toBe(REPARE)
      expect(app.controles).toHaveBeenCalledTimes(3)
      expect(app.git('rev-list', '--count', 'origin/main..HEAD')).toBe('2')
    },
    DELAI
  )

  it(
    'rouge elle aussi, la première reste dehors, et ses réparations ne la rejugent pas',
    async () => {
      const app = await premiereDemandeRetenue({ ecrit: 'total : 98\n', dit: CLOTURE })
      await app.suite(ROUGE)
      expect(app.controles).toHaveBeenCalledTimes(2)
      // Un tour de réparation n'est pas une nouvelle demande : l'état rouge qu'il reprend n'est pas « fini ».
      await app.suite('total : 97\n', app.envoyerTour.mock.calls[0]![1])
      expect(app.controles).toHaveBeenCalledTimes(3)
      expect(app.dansLaBranche()).toBe(AVANT)
      expect(app.avis()).not.toMatch(ENTREE_SEULE)
    },
    DELAI
  )

  it(
    'un tour interrompu n’est pas une demande finie : c’est celle d’avant lui qui entre',
    async () => {
      const app = await premiereDemandeRetenue()
      // Coupé en pleine écriture : ce qu'il a laissé passerait le contrôle, sans être fini.
      await app.tour('Ajoute le titre.', [
        {
          dit: 'Je commence',
          rompu: true,
          pendant: async () => writeFileSync(join(app.copie()!, FICHIER), 'total : 12\ntit')
        }
      ])
      expect(app.dansLaCopie()).toBe('total : 12\ntit')
      await app.suite(ROUGE)
      expect(app.dansLaBranche()).toBe(APRES)
      expect(app.controles).toHaveBeenCalledTimes(2)
    },
    DELAI
  )

  it(
    'un « ne commite pas » de la seconde demande retient aussi la première',
    async () => {
      const app = await premiereDemandeRetenue()
      await app.suite(ROUGE, `${SUITE} Ne commite rien.`)
      expect(app.controles).not.toHaveBeenCalled()
      expect(app.dansLaBranche()).toBe(AVANT)
    },
    DELAI
  )

  it(
    'un travail que la seconde demande a retiré n’entre pas',
    async () => {
      const app = await premiereDemandeRetenue()
      await app.tour(SUITE, [
        {
          ecrit: AVANT,
          dit: CLOTURE,
          puis: (copie) => writeFileSync(join(copie, 'controle.cjs'), 'process.exit(1)')
        }
      ])
      expect(app.controles).toHaveBeenCalledOnce()
      expect(app.dansLaBranche()).toBe(AVANT)
    },
    DELAI
  )

  it(
    'la base du fil a bougé pendant la seconde demande : l’état noté ne vaut plus',
    async () => {
      const app = await premiereDemandeRetenue()
      const ref = `refs/autowin/base-de-fil/${app.id}`
      await app.tour(SUITE, [
        {
          ecrit: ROUGE,
          dit: CLOTURE,
          puis: () => {
            const base = app.git('rev-parse', ref)
            const autre = app.git('commit-tree', `${base}^{tree}`, '-p', base, '-m', 'Passage')
            app.git('update-ref', ref, autre)
          }
        }
      ])
      expect(app.controles).toHaveBeenCalledOnce()
      expect(app.dansLaBranche()).toBe(AVANT)
    },
    DELAI
  )
})
