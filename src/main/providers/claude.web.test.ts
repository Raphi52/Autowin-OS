import { describe, expect, it, vi } from 'vitest'
import { lancerPar, outilsDe } from './claude-lance.test-helpers'

vi.mock('node:child_process', async (original) =>
  (await import('./claude-lance.test-helpers')).doublerLeLancement(await original())
)

/**
 * LE WEB EST UNE CAPACITÉ DE BASE, sur tous les chemins d'agent.
 *
 * Décision explicite de l'utilisateur (2026-08-13) : « je veux que les agents soient florissants,
 * expansifs, grandissants, libres ». Avant ce changement, AUCUNE branche de `claude.ts` ne chargeait
 * d'outil web — vérifié ligne par ligne. Un agent d'Autowin ne pouvait donc pas lire une page, même
 * en le demandant : il devinait au lieu d'aller voir, ce qui est précisément le défaut à supprimer.
 *
 * Ces tests existent pour une raison précise : chaque branche passe une liste EXPLICITE d'outils, et le
 * commentaire d'origine du fichier dit « le prompt système n'est qu'une consigne ; cette liste est la
 * capacité réelle ». Retirer `WebFetch` d'une seule branche suffirait donc à rendre ce chemin muet, sans
 * qu'aucun autre test ne s'en aperçoive. C'est ce silence-là qu'on interdit.
 */

const CHEMINS = Object.keys(lancerPar) as Array<keyof typeof lancerPar>

describe('capacité web', () => {
  it.each(CHEMINS)('« %s » charge ET autorise les outils web', async (chemin) => {
    // `--tools` charge, `--allowedTools` autorise : un seul des deux laisserait l'outil déclaré mais
    // refusé, ou l'inverse. Des noms SÉPARÉS : une chaîne à virgules sur `--allowedTools` fait pendre
    // la lecture d'une page jusqu'au délai maximum (mesuré sur le CLI réel).
    const { charges, autorises } = outilsDe((await lancerPar[chemin]()).args)
    for (const outil of ['WebFetch', 'WebSearch']) {
      expect(charges).toContain(outil)
      expect(autorises).toContain(outil)
    }
  })

  it.each(CHEMINS)('« %s » ne coupe pas tous les outils', async (chemin) => {
    // `--disallowedTools '*'` était utilisé quand aucun dossier n'était résolu : l'agent se retrouvait
    // sans AUCUN moyen de fonder une réponse. Sans disque à lire, il garde au moins le web.
    expect((await lancerPar[chemin]()).args).not.toContain('--disallowedTools')
  })

  it('le web n’ouvre NI écriture NI shell sur le FOND AUTONOME', async () => {
    // La capacité web est la lecture du monde extérieur, pas un élargissement des effets de bord. Le
    // tour de chat, lui, est pleinement outillé sur demande de l'utilisateur
    // (`claude.chat-full-tools.test.ts`). Le contexte du fond autonome n'est pas fiable et aucun
    // humain ne le déclenche : sa frontière reste fermée.
    const { charges, autorises } = outilsDe((await lancerPar['fond autonome']()).args)
    for (const interdit of ['Write', 'Edit', 'MultiEdit', 'Bash'])
      expect([...charges, ...autorises]).not.toContain(interdit)
  })
})
