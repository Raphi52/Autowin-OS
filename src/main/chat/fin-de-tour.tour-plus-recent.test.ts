/**
 * DEUX TOURS DU MÊME FIL SE CHEVAUCHENT. Les contrôles d'un envoi durent des minutes ; un tour plus récent
 * change la copie pendant ce temps. Vécu le 25/12/2026 (conv-3190) : le premier envoi, vert au bout de 32 minutes, a
 * été refusé (« La copie a changé pendant les contrôles ») et un tour de réparation est parti, alors que l'envoi
 * du tour suivant, déjà en file, a tout fait entrer.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import { CLOTURE, DEMANDE, FICHIER, corrige, ouvrirApp, type Appel } from './fin-de-tour.harness'
import { ensureAutowinAppData } from '../app/app-data'
import { tourDeLEnvoiEngage } from '../copies/copie-de-tache'

const PLUS_RECENT = 'total : 12\ntitre : facture\n'
const SUITE = 'Ajoute le titre.'

/** Le premier tour est fini, et son envoi reste en contrôle jusqu'à `liberer`. */
async function premierEnvoiEnControle() {
  const app = await ouvrirApp({ controle: true })
  const envoyerTour = vi.fn(async () => undefined)
  app.reparationDuRefus.envoyerTour = envoyerTour
  const envois = vi.spyOn(app.os, 'publishChatTurn')
  const controler = app.bus.verifierAvantPublication.bind(app.bus)
  let liberer!: () => void
  const tenu = new Promise<void>((rendre) => (liberer = rendre))
  let commence!: () => void
  const debut = new Promise<void>((rendre) => (commence = rendre))
  vi.spyOn(app.bus, 'verifierAvantPublication').mockImplementationOnce(async (...args) => {
    commence()
    await tenu
    return controler(...args)
  })
  await app.tour(DEMANDE, [corrige()], { coupee: true })
  await debut
  return {
    ...app,
    liberer,
    envoyerTour,
    premierRapport: () => envois.mock.results[0]!.value,
    changerLaCopie: () => writeFileSync(join(app.copie()!, FICHIER), PLUS_RECENT, 'utf8'),
    suite: (appel: Appel) => app.tour(SUITE, [appel], { coupee: true }),
    envoiEngage: () => tourDeLEnvoiEngage(ensureAutowinAppData(), app.id),
    dansLaBranche: () => readFileSync(join(app.depot, FICHIER), 'utf8')
  }
}

describe('la copie a changé pendant les contrôles d’un envoi', () => {
  it('par un tour plus récent déjà fini : son contrôle fait l’entrée, sans refus ni réparation', async () => {
    const app = await premierEnvoiEnControle()
    await app.suite({ ecrit: PLUS_RECENT, dit: CLOTURE })
    app.liberer()
    expect((await app.premierRapport())?.project).toMatchObject({
      status: 'skipped',
      reason: 'tour-plus-recent'
    })
    await app.publicationFinie()
    expect(app.dansLaBranche()).toBe(PLUS_RECENT)
    expect(app.etat().branche).toBe(true)
    expect(app.avis()).not.toContain('Envoi refusé')
    expect(app.envoyerTour).not.toHaveBeenCalled()
  })

  it('par un tour plus récent encore en cours : même suite, à la fin de ce tour', async () => {
    const app = await premierEnvoiEnControle()
    await app.suite({
      dit: CLOTURE,
      ecrit: PLUS_RECENT,
      pendant: async () => {
        app.changerLaCopie()
        app.liberer()
        await app.premierRapport()
        expect(app.avis()).not.toContain('Envoi refusé')
      }
    })
    await app.publicationFinie()
    expect(app.dansLaBranche()).toBe(PLUS_RECENT)
    expect(app.avis()).not.toContain('Envoi refusé')
    expect(app.envoyerTour).not.toHaveBeenCalled()
  })

  it('le tour plus récent se coupe avant d’envoyer : le refus est dit à ce moment-là, rien n’entre', async () => {
    const app = await premierEnvoiEnControle()
    const { ok } = await app.suite({
      dit: 'Je commence',
      rompu: true,
      pendant: async () => {
        app.changerLaCopie()
        app.liberer()
        await app.premierRapport()
        expect(app.avis()).not.toContain('Envoi refusé')
        // Fermée ici, l'app trouverait à la réouverture un envoi sans issue, et le dirait.
        expect(app.envoiEngage()).toBeDefined()
      }
    })
    expect(ok).toBe(false)
    await attendreQue(() => /Envoi en attente : .*tour suivant/.test(app.avis()))
    expect(app.avis().split('Envoi en attente')).toHaveLength(2)
    expect(app.envoiEngage()).toBeUndefined()
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    // Le travail n'est pas perdu : le prochain tour du fil le reprendra dans la copie.
    expect(readFileSync(join(app.copie()!, FICHIER), 'utf8')).toBe(PLUS_RECENT)
  })

  it('sans tour plus récent : le refus reste, et sa réparation part', async () => {
    const app = await premierEnvoiEnControle()
    app.changerLaCopie()
    app.liberer()
    await app.publicationFinie()
    expect((await app.premierRapport())?.project).toMatchObject({
      reason: 'porte-refusee',
      detail: expect.stringContaining('La copie a changé pendant les contrôles')
    })
    expect(app.avis()).toContain('Envoi en réparation')
    expect(app.envoyerTour).toHaveBeenCalledExactlyOnceWith(
      app.id,
      expect.stringContaining('La copie a changé pendant les contrôles')
    )
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
  })
})
