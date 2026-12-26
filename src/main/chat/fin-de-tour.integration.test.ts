/** UN TOUR DE CHAT, DE SA RÉCEPTION À L'ENVOI : lecture, modification, interdiction, contrôle, fermeture. */
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { APRES, CLOTURE, DEMANDE, FICHIER, corrige, ouvrirApp } from './fin-de-tour.harness'
import { defautDeCloture } from '../../shared/rubriques-de-cloture'
import { lireSuites } from '../../shared/prompt-suivant'
import { ConversationStore } from '../store/conversations'
import { reprisesDePublication } from '../verify/controles-de-publication'

/** L'app ajoute elle-même le coût et la durée du tour à « ✅ Fait ». */
const sansLigneDeLApp = (texte?: string): string | undefined =>
  texte?.replace(/^\d+\. Rendement — .*\n/mu, '')

describe('une lecture', () => {
  it.each([false, true])(
    'un outil direct, un seul appel au modèle, rien à publier (en arrière-plan : %s)',
    async (fond) => {
      const app = await ouvrirApp()
      const dit = 'La note dit que la facture est à relire.'
      const { ok, text, appels } = await app.tour(
        'Que dit la note sur les factures ?',
        [{ outils: ['skill_charger'], dit }],
        { fond }
      )
      expect({ ok, text, appels: appels.length }).toEqual({ ok: true, text: dit, appels: 1 })
      // Ni copie, ni bloc de fin réclamé, ni avis : la question et sa réponse, rien d'autre.
      expect(app.fil().map((m) => m.role)).toEqual(['user', 'assistant'])
      expect(app.copie()).toBeUndefined()
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
      expect(app.ajouter).not.toHaveBeenCalled()
    }
  )
})

describe('une modification autorisée', () => {
  it('avec ses quatre rubriques : un seul appel, le travail de la copie entre, puis part à la passe', async () => {
    const app = await ouvrirApp()
    const { text, appels } = await app.tour(DEMANDE, [corrige()])
    expect(appels).toHaveLength(1)
    expect(defautDeCloture(text ?? '')).toBeUndefined()
    expect(lireSuites(text).principale).toBe('Relis les autres factures.')
    expect(app.copie()).toBeDefined()
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(app.ajouter).toHaveBeenCalledOnce()
  })

  it.each([true, false])(
    'dans un dépôt sans distant : le tour finit sans erreur, le travail est commité (copie : %s)',
    async (copieParFil) => {
      const app = await ouvrirApp({ copieParFil, sansDistant: true })
      const { ok, appels } = await app.tour(DEMANDE, [corrige()])
      expect({ ok, appels: appels.length }).toEqual({ ok: true, appels: 1 })
      expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
      expect(app.avis()).not.toMatch(/Envoi (?:refusé|échoué)/)
    }
  )

  it('sans ses rubriques : une relance, une seule, et une seule publication', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    const publier = vi.spyOn(app.os, 'publishChatTurn')
    const { text, appels } = await app.tour(DEMANDE, [
      corrige('La facture est corrigée.'),
      { dit: CLOTURE }
    ])
    expect(appels).toHaveLength(2)
    expect(appels[1]).toContain('<relance_automatique>')
    expect(sansLigneDeLApp(text)).toBe(CLOTURE)
    expect(publier).toHaveBeenCalledOnce()
    // Sans copie, la publication du tour va jusqu'au distant.
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: true })
  })
})

describe('une interdiction de la personne tient dès le premier passage et jusqu’au bout du fil', () => {
  const SANS_RIEN = 'Corrige la facture, sans commit ni push.'

  it.each([
    { cas: 'dans le dossier partagé', copieParFil: false, dossier: true },
    { cas: 'depuis la copie du fil', copieParFil: true, dossier: false }
  ])('$cas : rien n’est commité ni envoyé', async ({ copieParFil, dossier }) => {
    const app = await ouvrirApp({ copieParFil })
    await app.tour(SANS_RIEN, [corrige()])
    expect(app.etat()).toEqual({ dossier, branche: false, distant: false })
    expect(app.ajouter).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(app.avis()).toMatch(/Rien n’est envoyé : tu as demandé/), {
      timeout: 20_000
    })
    // Le travail n'est pas perdu : il est là où le modèle l'a écrit.
    expect(readFileSync(join(app.copie() ?? app.depot, FICHIER), 'utf8')).toBe(APRES)
  })

  it('« sans push » : le travail entre en local, rien ne part', async () => {
    const app = await ouvrirApp()
    await app.tour('Corrige la facture, sans push.', [corrige()])
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(app.ajouter).not.toHaveBeenCalled()
  })

  it('le tour suivant, envoyé par le mode auto, ne la lève pas, même après réouverture', async () => {
    const app = await ouvrirApp()
    await app.tour(SANS_RIEN, [corrige()])
    const relu = new ConversationStore()
    relu.hydrate(JSON.parse(JSON.stringify(app.os.conversations.list())))
    app.os.conversations.hydrate(relu.list())
    await app.tour(
      'Corrige aussi le titre puis publie la facture. (Mode auto — dernière demande de ' +
        `l'utilisateur : « ${SANS_RIEN} ». Ce message n'a PAS été tapé par l'utilisateur.)`,
      [{ ecrit: 'total : 12\ntitre : facture\n', dit: CLOTURE }]
    )
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(app.ajouter).not.toHaveBeenCalled()
  })

  it('une tâche de fond ne publie pas : personne ne l’a demandé ici', async () => {
    const app = await ouvrirApp()
    const { text, appels } = await app.tour(DEMANDE, [corrige()], { fond: true })
    // La même réponse qu'à l'écran, au même prix. Seul l'envoi attend une personne.
    expect({ text: sansLigneDeLApp(text), appels: appels.length }).toEqual({
      text: CLOTURE,
      appels: 1
    })
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    await vi.waitFor(() => expect(app.avis()).toContain('Tu veux le publier ?'), {
      timeout: 20_000
    })
  })
})

/** Vécu : un réglage d'avant n'avait qu'un des deux accords, et chaque tour annonçait « ⛔ Envoi refusé ». */
describe('un réglage qui n’envoie rien n’est pas un refus', () => {
  // Vécu : l'agent avait commité et poussé lui-même, et le fil annonçait « Le travail reste en local ».
  it.each([
    { cas: 'dans main et sur le distant', suivre: true },
    { cas: 'sur le distant seulement', suivre: false }
  ])('un travail que l’agent a déjà mis $cas n’annonce rien', async ({ suivre }) => {
    const app = await ouvrirApp()
    app.os.setGitApresFil(false)
    const puis = (copie: string): void => {
      const git = (cwd: string, ...args: string[]): unknown => execFileSync('git', args, { cwd })
      git(copie, 'commit', '--quiet', '-am', 'facture corrigée')
      git(copie, 'push', '--quiet', 'origin', 'HEAD:main')
      if (suivre) git(app.depot, 'merge', '--quiet', '--ff-only', 'origin/main')
    }
    await app.tour(DEMANDE, [{ ...corrige(), puis }])
    await new Promise((suite) => setTimeout(suite, 3_000))
    expect(app.etat()).toEqual({ dossier: suivre, branche: suivre, distant: true })
    expect(app.avis()).not.toMatch(/Envoi refusé|Rien n’est envoyé/)
  })

  it.each([
    { cas: 'activé à moitié', enchainement: true, dit: /n’est activée qu’à moitié/ },
    { cas: 'éteint', enchainement: false, dit: /est désactivée/ }
  ])('$cas : dit une seule fois dans le fil, sans ⛔', async ({ enchainement, dit }) => {
    const app = await ouvrirApp()
    app.os.setAutoClose(enchainement)
    app.os.setGitApresFil(false)
    await app.tour(DEMANDE, [corrige()])
    await vi.waitFor(() => expect(app.avis()).toMatch(dit), { timeout: 20_000 })
    await app.tour('Corrige aussi le titre.', [
      { ecrit: 'total : 12\ntitre : facture\n', dit: CLOTURE }
    ])
    expect(app.avis().match(/Rien n’est envoyé/g)).toHaveLength(1)
    expect(app.avis()).not.toContain('⛔')
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
  })
})

/** Vécu : « Envoi échoué : Permission denied to deploy key. Relance /git » terminait le fil. */
describe('un envoi que le distant refuse', () => {
  it('se répare tout seul : le fil le dit sans ⛔, et le tour lancé peut finir l’envoi', async () => {
    const app = await ouvrirApp({ copieParFil: false })
    const crochet = join(app.depot, '..', 'origin.git', 'hooks', 'pre-receive')
    writeFileSync(crochet, '#!/bin/sh\necho "Permission denied to deploy key" >&2\nexit 1\n', {
      mode: 0o755
    })
    const envoyerTour = vi.fn(async (_fil: string, _prompt: string) => ({ ok: true }))
    app.reparationDuRefus.envoyerTour = envoyerTour
    await app.tour(DEMANDE, [corrige()])
    await vi.waitFor(() => expect(envoyerTour).toHaveBeenCalledOnce(), { timeout: 20_000 })
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    expect(app.avis()).toMatch(/🔧 Envoi en réparation : .*rien à faire de ton côté/)
    expect(app.avis()).not.toContain('⛔')
    const [fil, prompt] = envoyerTour.mock.calls[0]!
    expect(fil).toBe(app.id)
    expect(prompt).toContain('Permission denied to deploy key')
    expect(prompt).toMatch(/finis l’envoi toi-même/u)
  })
})

describe('sans preuve, rien ne part', () => {
  it.each([true, false])(
    'le contrôle du projet est rouge (copie par fil : %s)',
    async (copieParFil) => {
      const app = await ouvrirApp({ copieParFil, controle: true })
      await app.tour(DEMANDE, [{ ecrit: 'total : faux\n', dit: CLOTURE }])
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
      await vi.waitFor(() => expect(app.avis()).toContain('Envoi refusé'), { timeout: 20_000 })
      expect(app.ajouter).not.toHaveBeenCalled()
    }
  )

  describe('le contrôle ne peut pas s’exécuter', () => {
    const enAttente = async (demande = DEMANDE) => {
      const app = await ouvrirApp({ controle: true })
      const controler = app.bus.verifierAvantPublication.bind(app.bus)
      vi.spyOn(app.bus, 'verifierAvantPublication')
        .mockResolvedValueOnce({ statut: 'non-verifie', raison: 'npm introuvable' })
        .mockImplementation(controler)
      await app.tour(demande, [corrige()])
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
      expect(app.avis()).toContain('npm introuvable')
      return {
        ...app,
        rendreLeControle: async () => {
          reprisesDePublication.disponible(app.copie()!, 'tests')
          reprisesDePublication.disponible(app.depot, 'tests')
          await app.publicationFinie()
        }
      }
    }

    it('le travail attend, puis entre de lui-même une fois vérifié', async () => {
      const app = await enAttente()
      await app.rendreLeControle()
      expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    })

    it('un refus écrit entre-temps l’emporte sur la reprise', async () => {
      const app = await enAttente()
      app.os.conversations.append(app.id, { role: 'user', content: 'Finalement, ne commite rien.' })
      await app.rendreLeControle()
      expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    })
  })
})

describe('l’app se ferme avant que le travail du tour parte', () => {
  const coupe = async () => {
    const app = await ouvrirApp()
    app.fermerAvantLEnvoi()
    await app.tour(DEMANDE, [corrige()], { coupee: true })
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    return app
  }

  it('rouverte, elle le fait entrer et le dit dans le fil', async () => {
    const app = await coupe()
    app.passerLeMenage({ rouverte: true })
    // Une entrée complète, contrôles compris : le même délai que `publicationFinie`.
    await vi.waitFor(() => expect(app.avis()).toContain('est entré dans main'), { timeout: 60_000 })
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
  })

  it('la reprise part dès la première minute, et l’écran sait qu’elle tourne', async () => {
    const app = await coupe()
    const enVol = app.passerLeMenage({ rouverte: true, minutes: 1 })
    await vi.waitFor(
      () => expect(enVol.integrations().map((i) => i.conversationId)).toEqual([app.id]),
      { timeout: 20_000, interval: 5 }
    )
    await vi.waitFor(() => expect(app.avis()).toContain('est entré dans main'), { timeout: 60_000 })
    expect(app.etat()).toEqual({ dossier: true, branche: true, distant: false })
    await vi.waitFor(() => expect(enVol.integrations()).toEqual([]))
  })

  it('la première minute ne tranche pas le sort d’un envoi suivi d’un autre tour', async () => {
    const app = await coupe()
    app.os.conversations.beginTurn(
      app.id,
      { content: 'Ajoute le titre.' },
      { turnId: 'tour-suivant' }
    )
    app.passerLeMenage({ rouverte: true, minutes: 1 })
    await new Promise((suite) => setTimeout(suite, 2_000))
    expect(app.avis()).not.toMatch(/est entré dans main|Envoi refusé/)
  })

  it('un tour plus récent, coupé lui aussi, a pu écrire à moitié : rien n’entre, et le fil le dit', async () => {
    const app = await coupe()
    app.os.conversations.beginTurn(
      app.id,
      { content: 'Ajoute le titre.' },
      { turnId: 'tour-suivant' }
    )
    const envoyerTour = vi.fn(async (_fil: string, _prompt: string) => ({ ok: true }))
    app.reparationDuRefus.envoyerTour = envoyerTour
    app.passerLeMenage({ rouverte: true })
    await vi.waitFor(() => expect(app.avis()).toContain('Envoi en attente'), { timeout: 20_000 })
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    // Personne n'a à revenir : un tour relit la copie, puis l'app envoie.
    expect(envoyerTour).toHaveBeenCalledExactlyOnceWith(
      app.id,
      expect.stringContaining('Autowin s’est fermé avant cet envoi')
    )
    expect(readFileSync(join(app.copie()!, FICHIER), 'utf8')).toBe(APRES)
  })

  it('un envoi qui attend encore son tour dans l’app ouverte n’est pas doublé', async () => {
    const app = await coupe()
    const entrer = vi.spyOn(app.bus, 'verifierAvantPublication')
    app.passerLeMenage({ rouverte: false })
    await new Promise((suite) => setTimeout(suite, 3_000))
    expect(entrer).not.toHaveBeenCalled()
    expect(app.etat()).toEqual({ dossier: false, branche: false, distant: false })
    expect(app.avis()).not.toMatch(/est entré dans main|Envoi refusé/)
  })
})
