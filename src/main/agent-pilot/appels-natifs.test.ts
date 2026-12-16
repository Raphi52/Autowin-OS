import { describe, expect, it, vi } from 'vitest'

vi.mock('../runs/murs-store', () => ({
  chargerMurs: vi.fn(() => []),
  enregistrerMur: vi.fn()
}))

import { CATALOG } from '../commands/catalogue'
import type { CommandResult } from '../commands/commands'
import { cleDeVideo } from '../media/videos-livrees'
import { appelsNatifsDuTour, noterLAppel } from './appels-natifs'
import { etatInitialDuTour, type EtatDuTour } from './etat-du-tour'

/**
 * LES DEUX DRAPEAUX QU'AUCUN TEST NE TENAIT (lot 3).
 *
 * Le lot 3 a réinjecté cinq défauts dans `appels-natifs.ts` : trois étaient attrapés, deux non —
 * `anyActionExecuted` levé par un appel direct, et `anyActionFailed` dans la comptabilité. Les
 * tests existants lisent le TEXTE du pilote ; celui-ci exécute le module. Entrées qui le font
 * échouer : la ligne `etat.anyActionExecuted = true` retirée de `executerAppelNatif`, ou
 * `etat.anyActionFailed = true` retirée de `comptabiliserCommande`.
 */
const snapshot = { runs: [] } as unknown as Parameters<typeof etatInitialDuTour>[0]['snapshot']
const nouvelEtat = (): EtatDuTour =>
  etatInitialDuTour({
    resumeSessionId: undefined,
    compteAuDepart: undefined,
    blocsDuTour: [],
    maxIter: 5,
    conversationId: undefined,
    snapshot
  })

const outils = (etat: EtatDuTour, resultat: CommandResult) =>
  appelsNatifsDuTour({
    etat,
    catalogue: CATALOG,
    conversationId: undefined,
    provider: 'claude',
    signal: undefined,
    emit: () => undefined,
    execCommandTolerante: async () => resultat
  })

describe('appels directs du modèle — drapeaux du tour (appels-natifs.ts)', () => {
  it.each([
    ['réussi', { ok: true, data: { contenu: 'x' } } as CommandResult],
    ['en échec', { ok: false, error: 'refusé' } as CommandResult]
  ])('un appel direct %s lève anyActionExecuted', async (_cas, resultat) => {
    const etat = nouvelEtat()
    expect(etat.anyActionExecuted).toBe(false)
    await outils(etat, resultat).executerAppelNatif('get_state', {})
    expect(etat.anyActionExecuted).toBe(true)
  })

  it('la comptabilité lève anyActionFailed sur un échec', () => {
    const etat = nouvelEtat()
    const compte = outils(etat, { ok: true }).comptabiliserCommande(
      'edit_file',
      { path: 'a.ts' },
      { ok: false, error: 'old_string introuvable' },
      'a-1'
    )
    expect(compte.reussie).toBe(false)
    expect(etat.anyActionFailed).toBe(true)
  })

  it('la comptabilité laisse anyActionFailed à faux sur une réussite', () => {
    const etat = nouvelEtat()
    const compte = outils(etat, { ok: true }).comptabiliserCommande(
      'edit_file',
      { path: 'a.ts' },
      { ok: true, data: { applied: true } },
      'a-1'
    )
    expect(compte.reussie).toBe(true)
    expect(etat.anyActionFailed).toBe(false)
  })

  it('`verify` sans objet (projet sans tests déclarés) n’est pas un échec, mais reste un refus', () => {
    // Compté comme un échec, ce refus relançait deux fois un tour déjà fini.
    const refus = (sansObjet: boolean): CommandResult => ({
      ok: true,
      data: { allowed: false, ...(sansObjet ? { sansObjet: true } : {}), ok: false, exitCode: null }
    })
    const compter = (r: CommandResult): EtatDuTour => {
      const etat = nouvelEtat()
      outils(etat, { ok: true }).comptabiliserCommande('verify', { cible: 'a.cs' }, r, 'v-1')
      return etat
    }
    expect(compter(refus(true))).toMatchObject({
      anyActionFailed: false,
      echecDeLaDerniereIteration: false,
      verifyRefuseCeTour: true
    })
    // Tout autre refus (cible absente, copie impossible) reste un échec à corriger.
    expect(compter(refus(false))).toMatchObject({ anyActionFailed: true, verifyRefuseCeTour: true })
  })

  it.each([
    ['edit_file', { ok: true, data: { allowed: false, sansObjet: true } }],
    ['verify', { ok: false, error: 'interrompu', data: { sansObjet: true } }],
    ['verify', { ok: true, data: { allowed: true, exitCode: 1, sansObjet: true } }]
  ] as const)('sansObjet ne masque pas un véritable échec de %s', (nom, resultat) => {
    const etat = nouvelEtat()
    const { reussie } = outils(etat, resultat).comptabiliserCommande(nom, {}, resultat, 'x')
    expect(reussie).toBe(false)
    expect(etat.anyActionFailed).toBe(true)
    expect(etat.echecsASignaler.has(nom)).toBe(true)
  })

  it('un appel direct en échec passe par la même comptabilité', async () => {
    const etat = nouvelEtat()
    await outils(etat, { ok: false, error: 'refusé' }).executerAppelNatif('edit_file', {
      path: 'a.ts'
    })
    expect(etat.anyActionFailed).toBe(true)
  })
})

/**
 * APPELER N'EST PAS CHANGER. Les deux voies marquaient tout appel comme une action : `brain_read` puis
 * `skill_charger` suffisaient à réclamer un bloc de fin. Lecture ou changement se lit sur l'annotation
 * `readOnlyHint` du catalogue. Entrées qui font échouer ces tests : `changementCeTour` levé sans la
 * consulter, ou laissé faux pour une commande sans annotation.
 */
describe('ce que retient un appel : outil appelé, lecture, changement (noterLAppel)', () => {
  const noter = (nom: string, args: Record<string, unknown> = {}): EtatDuTour => {
    const etat = nouvelEtat()
    noterLAppel(etat, nom, args, CATALOG)
    return etat
  }

  it('chaque commande du catalogue suit son annotation, et toutes comptent comme un appel', () => {
    for (const { name, annotations } of CATALOG) {
      const etat = noter(name, { commande: 'npm install' })
      expect(etat.anyActionExecuted, name).toBe(true)
      expect(etat.changementCeTour, name).toBe(annotations?.readOnlyHint !== true)
    }
  })

  it('brain_read et skill_charger sont des lectures ; task_create et verify ne le sont pas', () => {
    expect(noter('brain_read').changementCeTour).toBe(false)
    expect(noter('skill_charger').changementCeTour).toBe(false)
    expect(noter('task_create').changementCeTour).toBe(true)
    expect(noter('verify').changementCeTour).toBe(true)
  })

  it('une commande inconnue du catalogue compte comme un changement', () => {
    expect(noter('commande_inconnue').changementCeTour).toBe(true)
  })

  it('run est jugé sur sa ligne, comme un Bash du modèle', () => {
    expect(noter('run', { commande: 'git log -3' }).changementCeTour).toBe(false)
    expect(noter('run', { commande: 'git commit -m x' }).changementCeTour).toBe(true)
    expect(noter('run').changementCeTour).toBe(true)
  })

  // « combien de messages dans ce fil ? » répondu après `conversation_read` était relancé : « tu n'as
  // appelé AUCUNE commande de lecture ».
  it('une lecture RÉUSSIE de l’app appuie un chiffre ; un aperçu ou un affichage, non', () => {
    const compter = (nom: string, resultat: CommandResult): boolean => {
      const etat = nouvelEtat()
      outils(etat, resultat).comptabiliserCommande(nom, {}, resultat, 'a-1')
      return etat.sortieDeCommandeObservee
    }
    const lu: CommandResult = { ok: true, data: { messages: 12 } }
    for (const nom of ['conversation_read', 'sql_query', 'brain_read', 'task_list'])
      expect(compter(nom, lu), nom).toBe(true)
    for (const nom of ['get_state', 'skill_charger', 'montrer_bloc', 'task_create'])
      expect(compter(nom, lu), nom).toBe(false)
    expect(compter('sql_query', { ok: false, error: 'base inconnue' })).toBe(false)
  })

  it('une lecture après un changement ne l’efface pas', () => {
    const etat = nouvelEtat()
    noterLAppel(etat, 'task_create', {}, CATALOG)
    noterLAppel(etat, 'brain_read', {}, CATALOG)
    expect(etat.changementCeTour).toBe(true)
  })
})

/**
 * LA VIDÉO D'UN `show_video` APPELÉ EN DIRECT ARRIVE DANS LE FIL.
 *
 * Constat du 2026-11-20 : l'outil répondait « montré », aucun lecteur n'apparaissait. La carte
 * part par `CommandResult.artifacts`, que seul le chemin `<cmd>` publiait. Entrée qui fait échouer
 * ce test : retirer de `executerAppelNatif` l'appel qui publie `r.artifacts`.
 */
describe('appels directs du modèle — cartes rendues par la commande (show_video)', () => {
  const chemin = 'D:\\Travail\\video-client\\demo.mp4'
  const carte = {
    id: 'video-demo-1',
    name: 'demo.mp4',
    mimeType: 'video/mp4',
    kind: 'video' as const,
    size: 30_000_000,
    createdAt: 1,
    path: chemin,
    fps: 30,
    source: { provider: 'autowin', tool: 'show_video', originalPath: chemin }
  }
  const executer = async (etat: EtatDuTour, fois = 1) => {
    const emis: Array<{ kind: string; artifact?: { id: string }; iteration?: number }> = []
    const appels = appelsNatifsDuTour({
      etat,
      catalogue: CATALOG,
      conversationId: undefined,
      provider: 'claude',
      signal: undefined,
      emit: (e) => emis.push(e as never),
      execCommandTolerante: async () => ({
        ok: true,
        data: { montre: true, nom: 'demo.mp4' },
        artifacts: [carte]
      })
    })
    for (let n = 0; n < fois; n++) await appels.executerAppelNatif('show_video', { path: chemin })
    return emis.filter((e) => e.kind === 'artifact')
  }

  it('émet la carte vidéo dans le fil, à l’itération en cours', async () => {
    const etat = nouvelEtat()
    etat.iterationNatif = 2
    const cartes = await executer(etat)
    expect(cartes).toEqual([
      expect.objectContaining({ iteration: 2, artifact: expect.objectContaining({ id: carte.id }) })
    ])
  })

  it('la note comme déjà montrée : la fin du tour ne la redouble pas', async () => {
    const etat = nouvelEtat()
    await executer(etat)
    expect(etat.videosDejaMontrees.has(cleDeVideo(chemin))).toBe(true)
    expect(etat.artefactsDejaEmis.has(carte.id)).toBe(true)
  })

  it('une même carte rendue deux fois ne fait qu’un lecteur', async () => {
    expect(await executer(nouvelEtat(), 2)).toHaveLength(1)
  })
})
