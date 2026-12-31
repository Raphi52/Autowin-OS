import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  bandeauPublie,
  blocDuTour,
  lignesGitDuTour,
  noteATrier,
  commitsPublies,
  autorisationDuFil,
  tourDeLaPersonne,
  decisionGitApresFil,
  publicationInterditeDans,
  estDepotAutowin,
  estUnDepotGit,
  depotsDesCopiesDeFil,
  CALME_AVANT_PUBLICATION_MS,
  FileGitApresFil,
  filDeLaPasse,
  lireAmont,
  classerCommitLocal,
  filsDuCommit,
  filDesCommitsLocaux,
  planEnCoursDuFil,
  planTourneEncore,
  travauxParFil,
  travauxTentesSurDisque,
  type PasseGit,
  type TourFini
} from './git-apres-fil'
import {
  LONGUEUR_MAX_PROMPT,
  promptsDesBoutons
} from '../../renderer/src/components/bouton-prompt-html'
import type { AutoCloseReport, CommitLocal } from '../runs/run-autoclose'
import { annonceCommitLocal } from '../chat/annonce-commit-local'
import { REGLAGE_ETEINT, REGLAGE_INCOMPLET } from '../../shared/echec-publication'
import type { IssueDePasse } from './git-apres-fil-sans-tour'
import { viderFichiersEnAttente } from '../gel/ecriture-hors-fil'
import { composerPromptDeReparation } from '../chat/reparation-du-refus'
import { promptDOrdre } from '../conversations/messages-entre-fils-app'
import { creerPlan, lirePlanDeLots, promptDuLot, type PlanDeLots } from '../../shared/plan-de-lots'

// Le journal des saisies du poste n'a rien à dire sur des fils inventés.
const saisies = vi.hoisted(() =>
  vi.fn((): { texte: string; origine?: string; ts?: number; voie?: string }[] => [])
)
vi.mock('../store/journal-saisie', async (importer) => ({
  ...(await importer<typeof import('../store/journal-saisie')>()),
  lireSaisies: saisies
}))

/** Un plan réel d'un lot : le chef y écrit « sans push », comme dans 74 missions du registre. */
function planDUnLot(): PlanDeLots {
  const lu = lirePlanDeLots({
    titre: 'Refonte du panneau',
    contexte:
      'Le panneau est refait en plusieurs lots qui s’emboîtent. Aucun commit manuel, aucun push par les lots.',
    lots: [1, 2].map((rang) => ({
      titre: `Partie ${rang}`,
      demande: 'Refais cette partie du panneau, commit sur la branche, sans push.',
      critere: 'Le panneau s’affiche comme la maquette, tests verts.',
      fichiers: [`src/partie-${rang}.ts`]
    }))
  })
  if (!lu.ok) throw new Error(lu.erreur)
  return creerPlan(lu.plan, { id: 'plan-1', chef: 'chef', maintenant: 1 })
}

/** Un tour qui REMPLIT toutes les conditions : chaque test n'en casse qu'une. */
function tourPublie(partiel: Partial<TourFini> = {}): TourFini {
  return {
    accord: true,
    deFond: false,
    demande: 'Corrige le bouton du chat',
    demandesDuFil: ['Regarde le bouton du chat', 'Corrige le bouton du chat'],
    compteRendu: 'C’est corrigé.\nAUTOWIN_FIN_V1',
    rapport: rapportLaisse(),
    ...partiel
  }
}

function rapportLaisse(partiel: Partial<AutoCloseReport> = {}): AutoCloseReport {
  return {
    runId: 'conv-9 · tour abcd1234',
    branch: 'auto/conv-9-abcd1234',
    project: { status: 'skipped', reason: 'unattributed' },
    at: '2026-10-30T20:00:00.000Z',
    source: 'chat',
    exclus: [{ path: 'src/a.ts', motif: 'touche-par-un-autre-fil', fils: ['conv-8'] }],
    ...partiel
  }
}

describe('decisionGitApresFil — quand /git part tout seul', () => {
  it('part pour un fil fini dont l’enchaînement a laissé des fichiers faute de preuve', () => {
    expect(decisionGitApresFil(tourPublie())).toEqual({ lancer: true, fichiers: ['src/a.ts'] })
  })

  it('part aussi quand une partie est déjà publiée et qu’il reste des fichiers', () => {
    const rapport = rapportLaisse({
      project: { status: 'pushed', branch: 'main', files: 2, mode: 'direct' },
      exclus: [
        { path: 'src/a.ts', motif: 'modifie-avant-le-tour' },
        { path: 'src/b.ts', motif: 'autre-fil-en-cours' }
      ]
    })
    expect(decisionGitApresFil(tourPublie({ rapport }))).toEqual({
      lancer: true,
      fichiers: ['src/a.ts', 'src/b.ts']
    })
  })

  it('part aussi quand le passage d’un fil en copie est entré dans main local sans partir', () => {
    const rapport = rapportLaisse({ project: { status: 'committed', files: 3 }, exclus: undefined })
    expect(decisionGitApresFil(tourPublie({ rapport }))).toEqual({
      lancer: true,
      fichiers: [],
      commitsLocaux: true
    })
  })

  it('un passage refusé ou en attente n’a rien mis dans main local : rien à pousser', () => {
    for (const project of [
      { status: 'skipped', reason: 'porte-refusee', detail: 'conflit' },
      { status: 'skipped', reason: 'porte-en-attente', detail: 'copie occupée' }
    ] as const) {
      const rapport = rapportLaisse({ project, exclus: undefined })
      expect(decisionGitApresFil(tourPublie({ rapport }))).toMatchObject({ lancer: false })
    }
  })

  it('l’accord absent ne lance rien : c’est le défaut, et un lancement coûte un tour', () => {
    expect(decisionGitApresFil(tourPublie({ accord: false }))).toEqual({
      lancer: false,
      raison: 'accord-absent'
    })
  })

  it.each([
    [true, false, 'Corrige.', REGLAGE_INCOMPLET],
    [false, true, 'Corrige.', REGLAGE_INCOMPLET],
    [false, false, 'Corrige.', REGLAGE_ETEINT],
    [true, true, undefined, 'demande humaine introuvable'],
    [true, true, 'Corrige.', undefined]
  ])(
    'réglages %s et %s, demande %s : la cause exacte est dite',
    (enchainement, apresFil, demande, attendu) => {
      const os = {
        autoCloseEnabled: () => enchainement,
        gitApresFilActif: () => apresFil,
        conversations: {
          get: () => ({ messages: demande ? [{ role: 'user', content: demande }] : [] })
        }
      }
      const { refus, refusLocal } = autorisationDuFil(os, 'conv-reglage')
      expect({ refus, refusLocal }).toEqual({ refus: attendu, refusLocal: attendu })
    }
  )

  it('un fil sans AUTOWIN_FIN_V1 publie aussi : 32 des 35 /git tapés en 7 jours suivaient un tel tour (conv-1544)', () => {
    const compteRendu = ['Corrigé.', 'AUTOWIN_PROMPT_V1: [80] Ajoute un test.'].join('\n')
    expect(decisionGitApresFil(tourPublie({ compteRendu }))).toEqual({
      lancer: true,
      fichiers: ['src/a.ts']
    })
  })

  it.each([
    ['tests rouges', { status: 'skipped', reason: 'tests-rouges' }, 'tests-rouges'],
    ['typage rouge', { status: 'skipped', reason: 'typage-rouge' }, 'typage-rouge']
  ] as const)('%s : le travail n’est pas validé, /git ne part pas', (_nom, project, motif) => {
    const rapport = rapportLaisse({ project, exclus: [{ path: 'src/a.ts', motif }] })
    expect(decisionGitApresFil(tourPublie({ rapport }))).toEqual({
      lancer: false,
      raison: 'pas-valide'
    })
  })

  it('un refus sans rapport avec le dossier partagé ne relance rien (secret détecté)', () => {
    const rapport = rapportLaisse({ project: { status: 'skipped', reason: 'secret-detected' } })
    expect(decisionGitApresFil(tourPublie({ rapport }))).toEqual({
      lancer: false,
      raison: 'pas-valide'
    })
  })

  it('une publication en échec ne se relance pas à l’aveugle', () => {
    const rapport = rapportLaisse({ project: { status: 'failed', error: 'rejected' } })
    expect(decisionGitApresFil(tourPublie({ rapport }))).toEqual({
      lancer: false,
      raison: 'pas-valide'
    })
  })

  it('tout est parti, ou l’interrupteur est éteint (aucun rapport) : rien à rattraper', () => {
    const toutParti = rapportLaisse({
      project: { status: 'pushed', branch: 'main', files: 1, mode: 'direct' },
      exclus: undefined
    })
    for (const rapport of [toutParti, undefined])
      expect(decisionGitApresFil(tourPublie({ rapport }))).toEqual({
        lancer: false,
        raison: 'rien-a-rattraper'
      })
  })

  it('tout dépôt déclenche, pas seulement celui d’Autowin : la décision ne lit plus le dossier', () => {
    // 2026-11-21 (conv-2108) : un autre projet du poste se publie comme Autowin.
    expect(decisionGitApresFil(tourPublie())).toMatchObject({ lancer: true })
    expect(Object.keys(tourPublie())).not.toContain('dossierAutowin')
  })

  it('un tour de fond ne déclenche pas : sa fin a son propre suivi', () => {
    expect(decisionGitApresFil(tourPublie({ deFond: true })).lancer).toBe(false)
  })

  it.each(['/git', '/git : publie le travail de conv-9', '/salvage all origin main'])(
    'le tour %s ne se relance pas lui-même : c’est la garde contre la boucle',
    (demande) => {
      expect(decisionGitApresFil(tourPublie({ demande }))).toEqual({
        lancer: false,
        raison: 'deja-une-publication'
      })
    }
  )

  it.each([
    'Corrige ça. Ne publie rien.',
    'Fais-le sans commit',
    'Sans `git commit` ni `git push`',
    'Corrige, aucun push pour l’instant',
    'corrige mais ne pousse pas',
    'tu ne commites pas',
    'ne commit pas',
    'ne fais pas de commit',
    'Ne pas publier',
    'pas de push ce soir',
    'Vérifie tout, sans rien commiter',
    'Corrige, ni commit ni push',
    'je ne veux pas qu’il soit push à tout le monde',
    'ces fichiers ne doivent PAS être publiés',
    'faut pas les push sur le repo',
    'Interdit : modifier un fichier, commiter, pousser.',
    'évite de pousser pour le moment',
    'Fix it, but do not push',
    'sort the copies without committing anything'
  ])('la demande « %s » interdit de publier : elle prime sur l’accord', (demande) => {
    expect(decisionGitApresFil(tourPublie({ demande }))).toEqual({
      lancer: false,
      raison: 'publication-interdite'
    })
  })

  it('une interdiction posée plus tôt dans le fil vaut encore à sa fin', () => {
    const demandesDuFil = ['Refais le panneau. Ne publie rien pour l’instant.', 'ok continue']
    expect(decisionGitApresFil(tourPublie({ demande: 'ok continue', demandesDuFil }))).toEqual({
      lancer: false,
      raison: 'publication-interdite'
    })
  })

  it.each([
    'Corrige le bandeau de publication',
    // Un constat n'est pas un ordre : il bloquait le fil pour toute sa vie.
    'Le correctif n’est commité nulle part, retrouve-le',
    'rien n’est poussé depuis hier, regarde pourquoi',
    'N’oublie pas de push à la fin',
    'n’oublie pas de commiter',
    'il faut pas oublier de pousser',
    'tu dois pas casser le push'
  ])('la demande « %s » parle de publication sans l’interdire', (demande) => {
    expect(decisionGitApresFil(tourPublie({ demande })).lancer).toBe(true)
  })
  it.each([
    'Teste « sans commit ni push »',
    'Documente `ne publie pas`',
    '> Ne publie rien\nCorrige le bouton'
  ])('une citation ne décide pas pour le fil : %s', (demande) => {
    expect(decisionGitApresFil(tourPublie({ demande })).lancer).toBe(true)
    expect(decisionGitApresFil(tourPublie({ demande, accord: false })).lancer).toBe(false)
  })
  it('une interdiction hors citation prime toujours', () => {
    const demande = 'Le modèle propose « publie ». Corrige sans commit ni push.'
    expect(decisionGitApresFil(tourPublie({ demande }))).toEqual({
      lancer: false,
      raison: 'publication-interdite'
    })
  })
})

/*
 * UNE INTERDICTION NE VIENT QUE D'UNE PERSONNE. Mesuré le 2026-12-15, trois heures après la mise en
 * service du contrôle : quatre fils refusés « par une demande du fil », et les quatre phrases étaient
 * écrites par l'app (« Ne commite pas et ne pousse pas » du tour de réparation). Dans le registre des
 * plans, 74 lots sur 480 portent un « sans push » ou un « aucun commit manuel » écrit par leur chef.
 */
describe('autorisationDuFil — qui a parlé', () => {
  const source = (
    fils: Record<string, string[]>,
    contexte?: { chef?: string; deFond?: boolean }
  ): Parameters<typeof autorisationDuFil>[0] => ({
    autoCloseEnabled: () => true,
    gitApresFilActif: () => true,
    contextePublication: () => contexte ?? {},
    conversations: {
      get: (fil) =>
        fils[fil] && { messages: fils[fil].map((content) => ({ role: 'user', content })) }
    }
  })
  const reparation = composerPromptDeReparation('Conflit avec main : src/a.ts.')
  const ordre = promptDOrdre({
    id: 'msg-1',
    de: 'conv-8',
    texte: 'Commite tes fichiers, sans pousser.'
  })
  const reveil =
    'RÉVEIL DU PLAN DE LOTS « Refonte » (plan-1) — message de l’app, pas de l’utilisateur.\nAucun push.'
  const mission = promptDuLot(planDUnLot(), planDUnLot().lots[0]!)

  it.each([
    ['le tour de réparation', reparation],
    ['un ordre d’un autre agent', ordre],
    ['le réveil d’un plan', reveil]
  ])('%s n’interdit rien au nom de l’utilisateur', (_nom, texte) => {
    expect(publicationInterditeDans([texte])).toBe(true)
    const vu = autorisationDuFil(source({ fil: ['Corrige la facture', texte] }), 'fil', {
      demande: texte
    })
    expect(vu).toMatchObject({ demande: 'Corrige la facture' })
    expect(vu.refus).toBeUndefined()
  })

  it('la consigne d’un redémarrage, écrite par l’agent, n’interdit rien, même des jours après', () => {
    const consigne = 'Reprise après redémarrage. Vérifie en lecture seule, sans rien commiter.'
    saisies.mockReturnValue([{ texte: 'Corrige' }, { texte: consigne, origine: 'redemarrage' }])
    try {
      const os = source({ fil: ['Corrige', consigne] })
      expect(autorisationDuFil(os, 'fil', { demande: consigne })).toMatchObject({
        demande: 'Corrige'
      })
      expect(autorisationDuFil(os, 'fil', { demande: consigne }).refus).toBeUndefined()
      // Tapée par la personne, la même phrase interdit.
      saisies.mockReturnValue([{ texte: consigne }])
      expect(autorisationDuFil(source({ fil: [consigne] }), 'fil').interdit).toBe('commit')
    } finally {
      saisies.mockReturnValue([])
    }
  })

  describe('une frappe qui colle un message du mode auto', () => {
    const colle = [
      'Relance les tests',
      '',
      "(Mode auto — dernière demande de l'utilisateur : « Teste le cas « X ». Puis ne pousse pas ». Ce message n'a PAS été tapé par l'utilisateur : l'agent l'a écrit et le mode auto l'a envoyé seul. Si cette suite s'en éloigne, dis-le et",
      'arrête la chaîne au lieu de dériver.)'
    ].join('\n')
    const APRES = Date.parse('2026-12-17T08:00:00Z')
    const AVANT = Date.parse('2026-10-01T08:00:00Z')
    afterEach(() => saisies.mockReturnValue([]))

    it.each([
      ['ce qu’elle ajoute compte', colle + '\n\nNe pousse pas', undefined, APRES, 'envoi'],
      ['ce qu’elle cite ne compte pas', colle, undefined, APRES, undefined],
      [
        'envoyée par le mode auto, rien ne compte',
        colle + '\nNe pousse pas',
        'mode-auto',
        APRES,
        undefined
      ],
      // Le journal ne notait pas encore l'origine : la signature désigne le mode auto.
      [
        'd’avant les origines, rien ne compte',
        colle + '\nNe pousse pas',
        undefined,
        AVANT,
        undefined
      ]
    ])('%s', (_cas, texte, origine, ts, interdit) => {
      saisies.mockReturnValue([{ texte: 'Corrige' }, { texte, origine, ts }])
      const vu = autorisationDuFil(source({ fil: ['Corrige', texte] }), 'fil', { demande: texte })
      expect(vu.interdit).toBe(interdit)
      expect(vu.demandesDuFil.includes(texte)).toBe(!origine && ts === APRES)
    })

    it('une frappe d’avant les origines, sans signature, garde son refus', () => {
      saisies.mockReturnValue([{ texte: 'Corrige, sans push', ts: AVANT }])
      expect(autorisationDuFil(source({ fil: ['Corrige, sans push'] }), 'fil').interdit).toBe(
        'envoi'
      )
    })
  })

  it('la mission d’un lot, rédigée par son chef, n’interdit rien ; la demande du chef décide', () => {
    expect(publicationInterditeDans([mission])).toBe(true)
    const contexte = { chef: 'chef' }
    const libre = source({ chef: ['Refais le panneau'], fil: [mission] }, contexte)
    expect(autorisationDuFil(libre, 'fil', { demande: mission }).refus).toBeUndefined()
    const interdit = source({ chef: ['Refais, sans push'], fil: [mission] }, contexte)
    expect(autorisationDuFil(interdit, 'fil', { demande: mission }).refus).toMatch(/interdite/i)
  })

  it('ce que la personne écrit dans le fil d’un lot compte toujours', () => {
    const os = source(
      { chef: ['Refais'], fil: [mission, 'finalement ne pousse pas'] },
      { chef: 'chef' }
    )
    expect(autorisationDuFil(os, 'fil').refus).toMatch(/interdite/i)
  })

  it('un message de l’app après une interdiction humaine ne la lève pas', () => {
    const os = source({ fil: ['Corrige sans commit ni push', reparation] })
    expect(autorisationDuFil(os, 'fil', { demande: reparation }).refus).toMatch(/interdite/i)
  })

  it('un tour ordonné par un agent après un « /git » publie son propre travail', () => {
    const os = source({ fil: ['/git', ordre] })
    expect(autorisationDuFil(os, 'fil', { demande: ordre }).refus).toBeUndefined()
    const commande = source({ fil: ['Corrige', '/git'] })
    expect(autorisationDuFil(commande, 'fil', { demande: '/git' }).refus).toMatch(/second/i)
  })

  it.each([
    ['Corrige, sans push', 'envoi'],
    ['Corrige, n’envoie rien sur GitHub', 'envoi'],
    ['ne mets rien en ligne', 'envoi'],
    ["n'envoie pas sur le dépôt distant", 'envoi'],
    ['rien sur GitHub', 'envoi'],
    ['ne le mets pas sur github', 'envoi'],
    ['ne livre rien sur github', 'envoi'],
    ['Ne les envoie pas vers le serveur', 'envoi'],
    ['Ne livre pas au distant', 'envoi'],
    ['l’envoi échoue, corrige', undefined],
    ['n’envoie pas de mail', undefined],
    ['rien n’est arrivé sur GitHub', undefined],
    ['pourquoi ça n’envoie rien sur GitHub ?', undefined],
    ['n’oublie pas d’envoyer sur GitHub', undefined],
    ['je ne vois rien sur GitHub', undefined],
    ['Ça ne le met pas sur GitHub', undefined],
    ['Teste « ne livre rien sur GitHub »', undefined],
    ['ne pousse rien', 'envoi'],
    ['Corrige sans commit ni push', 'commit'],
    ['ne pousse pas et ne commite rien', 'commit'],
    ['Ne publie rien', 'commit'],
    ['Corrige', undefined]
  ])('« %s » interdit : %s', (demande, interdit) => {
    const vu = autorisationDuFil(source({ fil: [demande] }), 'fil', { demande })
    expect(vu.interdit).toBe(interdit)
    expect(Boolean(vu.refus)).toBe(interdit !== undefined)
    // L'entrée dans la branche locale n'envoie rien : seul un refus de commiter la ferme.
    expect(Boolean(vu.refusLocal)).toBe(interdit === 'commit')
  })
  it('réglage éteint ou tour de fond : le passage automatique du chat reste fermé des deux côtés', () => {
    const eteint = { ...source({ fil: ['Corrige, sans push'] }), gitApresFilActif: () => false }
    expect(autorisationDuFil(eteint, 'fil')).toMatchObject({
      interdit: 'envoi',
      refusLocal: expect.stringMatching(/à moitié/)
    })
    const fond = autorisationDuFil(source({ fil: ['Corrige'] }), 'fil', { deFond: true })
    expect(fond.refusLocal).toBe(fond.refus)
  })

  it('hors de son tour, un « /git » passé ne retient ni les commits ni les travaux du fil', () => {
    expect(autorisationDuFil(source({ fil: ['Corrige', '/git'] }), 'fil').refus).toBeUndefined()
    const interdit = source({ fil: ['Corrige sans push', '/git'] })
    expect(autorisationDuFil(interdit, 'fil').refus).toMatch(/interdite/i)
  })
})

describe('autorisationDuFil — le refus que l’agent a compris', () => {
  type Source = Parameters<typeof autorisationDuFil>[0]
  type Message = NonNullable<ReturnType<Source['conversations']['get']>>['messages'][number]
  const DECLARE = 'C’est noté.\nAUTOWIN_BESOIN_V1: suite · envoi interdit'
  const REFUS = 'La mise en ligne, c’est mon boulot.'
  let rang = 0
  /** Un échange tel que `beginTurn` le range : la réponse est liée à la demande. */
  const echange = (demande: string, texte: string, reponse: Partial<Message> = {}): Message[] => {
    const n = ++rang
    return [
      { role: 'user', content: demande, messageId: `q${n}` },
      {
        role: 'assistant',
        content: texte,
        messageId: `r${n}`,
        parentMessageId: `q${n}`,
        turnId: `t${n}`,
        status: 'completed',
        runtime: { provider: 'claude', ouvertDepuisLeChat: true },
        parts: [{ kind: 'text', text: texte }],
        ...reponse
      }
    ]
  }
  const source = (fils: Record<string, Message[]>, chef?: string): Source => ({
    autoCloseEnabled: () => true,
    gitApresFilActif: () => true,
    contextePublication: () => ({ chef }),
    conversations: { get: (fil) => fils[fil] && { messages: fils[fil] } }
  })
  const interdit = (messages: Message[]): string | undefined =>
    autorisationDuFil(source({ fil: messages }), 'fil').interdit
  afterEach(() => saisies.mockReturnValue([]))

  it('les règles de mots ratent bien cette phrase, sinon ce bloc ne prouve rien', () => {
    expect(publicationInterditeDans([REFUS])).toBe(false)
    expect(interdit(echange(REFUS, 'C’est noté.\nAUTOWIN_BESOIN_V1: suite'))).toBeUndefined()
  })

  it('« envoi interdit » laisse entrer en local, « commit interdit » garde aussi la copie', () => {
    const envoi = autorisationDuFil(source({ fil: echange(REFUS, DECLARE) }), 'fil')
    expect(envoi).toMatchObject({ interdit: 'envoi', refus: expect.stringMatching(/interdite/) })
    expect(envoi.refusLocal).toBeUndefined()
    const commit = autorisationDuFil(
      source({ fil: echange(REFUS, DECLARE.replace('envoi', 'commit')) }),
      'fil'
    )
    expect(commit).toMatchObject({
      interdit: 'commit',
      refus: expect.stringMatching(/interdite/),
      refusLocal: expect.stringMatching(/commit interdit/)
    })
  })

  it('ne peut que retenir : ni une ligne sans suffixe ni une déclaration plus faible ne lèvent rien', () => {
    const suite = echange('Corrige aussi le titre', 'Fait.\nAUTOWIN_BESOIN_V1: suite')
    expect(interdit([...echange(REFUS, DECLARE), ...suite])).toBe('envoi')
    expect(interdit(echange('Corrige sans commit ni push', DECLARE))).toBe('commit')
    expect(
      interdit([
        ...echange(REFUS, DECLARE.replace('envoi', 'commit')),
        ...echange('Le push attendra', DECLARE)
      ])
    ).toBe('commit')
    // Écrit par l'utilisateur, le refus tient même si l'agent n'a rien déclaré.
    expect(interdit(echange('Corrige, sans push', 'Fait.\nAUTOWIN_BESOIN_V1: suite'))).toBe('envoi')
  })

  const signee = "Continue (Mode auto — dernière demande de l'utilisateur : « Corrige ». Suite)"
  const ordre = promptDOrdre({ id: 'msg-1', de: 'conv-8', texte: 'Finis.' })
  const reveil =
    'RÉVEIL DU PLAN DE LOTS « Refonte » (plan-1) — message de l’app, pas de l’utilisateur.'
  it.each([
    ['une suggestion signée du mode auto', echange(signee, DECLARE)],
    ['un ordre d’un autre agent', echange(ordre, DECLARE)],
    ['un réveil écrit par l’app', echange(reveil, DECLARE)],
    ['un tour de réparation', echange(composerPromptDeReparation('Conflit'), DECLARE)],
    [
      'un texte libre envoyé par chat_send',
      echange('Continue', DECLARE, { runtime: { provider: 'claude' } })
    ]
  ])('ne compte pas après %s', (_cas, messages) => {
    expect(interdit([...echange('Corrige', 'Fait.'), ...messages])).toBeUndefined()
    expect(tourDeLaPersonne(source({ fil: messages }), 'fil', messages[1].turnId!)).toBe(false)
  })

  it('ne compte pas après un envoi du mode auto que seul le journal des saisies désigne', () => {
    const messages = [...echange('Corrige', 'Fait.'), ...echange('Continue', DECLARE)]
    const demanderLaLigne = () =>
      tourDeLaPersonne(source({ fil: messages }), 'fil', messages.at(-1)!.turnId!)
    saisies.mockReturnValue([{ texte: 'Corrige' }, { texte: 'Continue', origine: 'mode-auto' }])
    expect(demanderLaLigne()).toBe(false)
    expect(interdit(messages)).toBeUndefined()
    saisies.mockReturnValue([{ texte: 'Corrige' }, { texte: 'Continue', origine: 'redemarrage' }])
    expect(demanderLaLigne()).toBe(false)
    expect(interdit(messages)).toBeUndefined()
    saisies.mockReturnValue([{ texte: 'Corrige' }, { texte: 'Continue' }])
    expect(demanderLaLigne()).toBe(true)
    expect(interdit(messages)).toBe('envoi')
  })

  // Le journal écrit le texte MASQUÉ : sans le même masquage côté fil, un envoi du mode auto qui
  // cite un mot de passe ne retrouvait plus sa saisie et passait pour une décision de la personne.
  it('reconnaît l’envoi du mode auto dont le journal a masqué un mot de passe', () => {
    const envoi = 'Continue avec le mdp: Tr0ub4dor&3'
    const messages = [...echange('Corrige', 'Fait.'), ...echange(envoi, DECLARE)]
    const demanderLaLigne = () =>
      tourDeLaPersonne(source({ fil: messages }), 'fil', messages.at(-1)!.turnId!)
    saisies.mockReturnValue([
      { texte: 'Corrige' },
      { texte: 'Continue avec le mdp: [REDACTED]', origine: 'mode-auto' }
    ])
    expect(demanderLaLigne()).toBe(false)
    expect(interdit(messages)).toBeUndefined()
    // Écrite avant le masquage, la même saisie est en clair dans le journal : toujours reconnue.
    saisies.mockReturnValue([{ texte: 'Corrige' }, { texte: envoi, origine: 'mode-auto' }])
    expect(demanderLaLigne()).toBe(false)
    expect(interdit(messages)).toBeUndefined()
  })

  // fix-ok: pour ces quatre états, autorisationDuFil rendait une interdiction absente malgré
  // la même ligne complète que dans une réponse terminée.
  it.each([
    ['coupée', { status: 'interrupted' }],
    ['arrêtée', { status: 'cancelled' }],
    ['en échec', { status: 'failed' }],
    ['encore en cours', { status: 'streaming' }]
  ] satisfies [string, Partial<Message>][])(
    'une réponse %s retient déjà le travail',
    (_cas, reponse) => {
      expect(interdit(echange(REFUS, DECLARE, reponse))).toBe('envoi')
      expect(interdit(echange(REFUS, DECLARE.replace('envoi', 'commit'), reponse))).toBe('commit')
      expect(interdit(echange(signee, DECLARE, reponse))).toBeUndefined()
    }
  )

  it('un avis écrit par l’app, sans tour, ne compte pas', () => {
    expect(interdit(echange(REFUS, DECLARE, { turnId: undefined }))).toBeUndefined()
  })

  it('un bloc de code ou un résultat d’outil qui cite la ligne ne compte pas', () => {
    expect(interdit(echange(REFUS, '```\n' + DECLARE + '\n```'))).toBeUndefined()
    const outil = echange(REFUS, 'Lu.', {
      content: DECLARE,
      parts: [
        { kind: 'action', name: 'Read', ok: true, data: DECLARE },
        { kind: 'text', text: 'Lu.' }
      ]
    })
    expect(interdit(outil)).toBeUndefined()
  })

  it('une consigne tapée pendant un tour du mode auto est un message humain, pas un clic automatique', () => {
    const [auto, reponse] = echange(signee, DECLARE)
    const consigne = { role: 'user', content: REFUS, orientation: true as const, messageId: 'o' }
    expect(interdit([auto, consigne, reponse])).toBe('envoi')
    expect(interdit([auto, reponse, consigne])).toBe('envoi')
    saisies.mockReturnValue([{ texte: REFUS, origine: 'mode-auto', voie: 'orientation' }])
    expect(interdit([auto, consigne, reponse])).toBeUndefined()
  })

  it('sans journal, une consigne tapée pendant un tour compte parmi les demandes ; un signe seul, non', () => {
    const pendant = (content: string): Message => ({ role: 'user', content, orientation: true })
    const [demande, reponse] = echange('Corrige', 'Fait.')
    const fil = [demande, pendant('Sans push'), pendant('...'), reponse]
    const vu = autorisationDuFil(source({ fil }), 'fil')
    expect(vu.demandesDuFil).toEqual(['Corrige', 'Sans push'])
    expect(vu.interdit).toBe('envoi')
  })

  it('un tour lancé hors du chat reste celui qui est jugé, déjà écrit dans le fil ou pas encore', () => {
    const avant = echange('Corrige la facture', 'Fait.')
    const lanceur = (messages: Message[], demande: string): string[] =>
      autorisationDuFil(source({ fil: messages }), 'fil', { demande }).lancePar
    expect(lanceur(avant, '/git').at(-1)).toBe('/git')
    expect(
      autorisationDuFil(source({ fil: avant }), 'fil', { demande: '/git' }).refus
    ).toBeDefined()
    const [ecrit, reponse] = echange('/git', 'Envoyé.', { runtime: { provider: 'claude' } })
    expect(lanceur([...avant, ecrit, reponse], '/git').at(-1)).toBe('/git')
    expect(lanceur(avant, '...').at(-1)).toBe('Corrige la facture')
  })

  it('la suite d’un tour coupé répond toujours à la personne', () => {
    const [demande, coupee] = echange(REFUS, 'Je regarde', { status: 'interrupted' })
    const [, reprise] = echange('', DECLARE, { parentMessageId: coupee.messageId })
    expect(interdit([demande, coupee, reprise])).toBe('envoi')
  })

  it('une réponse refaite par l’app garde ce que la première avait déclaré', () => {
    const refaite = echange(REFUS, 'Fait.', {
      reponsesRemplacees: [{ rang: 0, parts: [{ kind: 'text', text: DECLARE }] }]
    })
    expect(interdit(refaite)).toBe('envoi')
  })

  it('pour un lot, celle du fil chef vaut aussi ; celle du lot après sa mission, non', () => {
    const plan = planDUnLot()
    const mission = promptDuLot(plan, plan.lots[0]!)
    const lotEnCours = echange(mission, '', { status: 'streaming' })
    expect(tourDeLaPersonne(source({ fil: lotEnCours }), 'fil', lotEnCours[1].turnId!)).toBe(false)
    const libre = echange('Refais le panneau', 'Plan déposé.\nAUTOWIN_BESOIN_V1: nouveau')
    const lot = (chef: Message[], fil: Message[]): string | undefined =>
      autorisationDuFil(source({ chef, fil }, 'chef'), 'fil', { demande: mission }).refus
    expect(lot(libre, echange(mission, 'Fait.'))).toBeUndefined()
    expect(lot(echange(REFUS, DECLARE), echange(mission, 'Fait.'))).toMatch(/interdite/)
    expect(
      lot(echange(REFUS, DECLARE, { status: 'streaming' }), echange(mission, 'Fait.'))
    ).toMatch(/interdite/)
    expect(lot(libre, echange(mission, DECLARE))).toBeUndefined()
  })
})

describe('estDepotAutowin', () => {
  const dossiers: string[] = []
  afterEach(() => {
    for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
  })
  function dossierAvec(paquet?: string): string {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-depot-'))
    dossiers.push(dossier)
    if (paquet !== undefined) writeFileSync(join(dossier, 'package.json'), paquet)
    return dossier
  }

  it('reconnaît ce dépôt à son paquet, pas à son emplacement', () => {
    expect(estDepotAutowin(process.cwd())).toBe(true)
    expect(estDepotAutowin(dossierAvec('{"name":"autowin-os"}'))).toBe(true)
  })

  it('tout le reste vaut « pas Autowin », même sans paquet ou avec un paquet abîmé', () => {
    expect(estDepotAutowin(dossierAvec('{"name":"un-autre-projet"}'))).toBe(false)
    expect(estDepotAutowin(dossierAvec())).toBe(false)
    expect(estDepotAutowin(dossierAvec('pas du json'))).toBe(false)
  })
})

// fix-ok: l'ouverture d'une copie se trie sur estUnDepotGit ; ce test en tient le contrat, un dépôt git seul.
describe('estUnDepotGit', () => {
  const dossiers: string[] = []
  afterEach(() => {
    for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
  })
  function dossierVide(): string {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-depot-git-'))
    dossiers.push(dossier)
    return dossier
  }

  it('un dossier qui porte son .git est un dépôt, quel que soit son projet', () => {
    const depot = dossierVide()
    execFileSync('git', ['init', '-q', depot])
    expect(estUnDepotGit(depot)).toBe(true)
  })

  it('une copie liée (un .git fichier) est un dépôt : elle a son propre arbre de travail', () => {
    const copie = dossierVide()
    writeFileSync(join(copie, '.git'), 'gitdir: D:/ailleurs/.git/worktrees/copie\n')
    expect(estUnDepotGit(copie)).toBe(true)
  })

  it('un sous-dossier de dépôt, un dossier nu ou absent ne sont pas un dépôt', () => {
    const depot = dossierVide()
    execFileSync('git', ['init', '-q', depot])
    const sousDossier = join(depot, 'src')
    mkdirSync(sousDossier)
    expect(estUnDepotGit(sousDossier)).toBe(false)
    expect(estUnDepotGit(dossierVide())).toBe(false)
    expect(estUnDepotGit(join(depot, 'absent'))).toBe(false)
  })
})

describe('bandeauPublie', () => {
  const commits = [
    { sha: '1a2b3c4d', sujet: 'fix(chat): le bouton <revient> (conv-9)' },
    { sha: '5e6f7a8b', sujet: 'test(chat): le bouton (conv-9)' }
  ]

  it('dit ce qui est parti et offre l’annulation par un bouton du fil', () => {
    const bandeau = bandeauPublie(commits)
    expect(bandeau.startsWith('```html-render\n')).toBe(true)
    expect(bandeau.endsWith('\n```')).toBe(true)
    expect(bandeau).toContain('2 commits')
    expect(bandeau).toContain('1a2b3c4d')
    // Le fil envoie le LIBELLÉ du lien : c’est lui qui nomme ce qui sera annulé.
    expect(bandeau).toContain(
      '<a class="aw-chip awp-annuler" href="#autowin-prompt">Annuler la publication (git revert 1a2b3c4d 5e6f7a8b, puis push)</a>'
    )
  })

  it('le bouton hérite de la couleur du thème, sans couleur écrite en dur', () => {
    expect(bandeauPublie(commits)).toContain('.awp-annuler{')
    expect(bandeauPublie(commits)).toMatch(/\.awp-annuler\{[^}]*color:inherit/)
    expect(bandeauPublie(commits)).not.toMatch(/#[0-9a-f]{3,6}\b(?!autowin)/i)
  })

  it('le fil reconnaît le bouton, et son libellé tient dans la limite d’un bouton', () => {
    const vingtCinq = Array.from({ length: 25 }, (_, i) => ({
      sha: i.toString(16).padStart(8, '0'),
      sujet: 's'
    }))
    const [prompt] = promptsDesBoutons(bandeauPublie(vingtCinq))
    expect(prompt).toContain('git revert 00000000')
    expect(prompt!.length).toBeLessThanOrEqual(LONGUEUR_MAX_PROMPT)
  })

  // « Publié sans /git » ne disait ni l'action ni la commande ; l'utilisateur veut
  // « GIT : N commit », le nom du commit, l'action et la ligne exacte envoyée au shell.
  it('titre de statut, nomme l’action et cite les lignes git exactes du tour', () => {
    const ligne =
      'cd /d/X && git commit -q -m "a <b>" && ALLOW_MAIN_PUSH=1 git push -q origin HEAD:main'
    const bandeau = bandeauPublie(commits, [ligne])
    // Le titre est un statut, « N commits et push <distant> <branche> réussi ».
    expect(bandeau).toContain('<div class="aw-kicker">2 commits et push origin main réussi</div>')
    expect(bandeau).not.toContain('GIT : 2 commits')
    expect(bandeau).not.toContain('Publié sans /git')
    expect(bandeau).toContain('git push -q origin HEAD:main')
    expect(bandeau).toContain('&quot;a &lt;b&gt;&quot;'.replace(/&quot;/g, '"'))
  })

  // /draft « 1 · Compact rail » : un rail, une ligne par étape, qui se déplie sur sa
  // commande ; trait de 3 px et points de 10 px, les réglages choisis par l'utilisateur.
  it('rail compact : Commit, Push puis Annuler, chaque commande sous son étape', () => {
    const commit = "cd /d/X; git add -- a.ts\ngit commit -q -F - <<'EOF'\nfeat: a (conv-9)\nEOF"
    const push = 'cd /d/X; ALLOW_MAIN_PUSH=1 git push origin HEAD:main 2>&1 | tail -8'
    const bandeau = bandeauPublie(commits, [commit, push])
    const position = (texte: string): number => bandeau.indexOf(texte)
    expect(bandeau).toContain('<div class="awp-rail">')
    // Un seul point creux, celui de l'annulation : les deux étapes faites ont un point plein.
    expect(bandeau.match(/awp-pt awp-vide"/g)).toHaveLength(1)
    expect(position('<b>Commit</b>')).toBeGreaterThan(-1)
    // La commande de commit est pliée sous Commit, celle du push sous Push, le bouton en dernier.
    expect(position('<b>Commit</b>')).toBeLessThan(position('git commit -q'))
    expect(position('git commit -q')).toBeLessThan(position('<b>Push</b>'))
    expect(position('<b>Push</b>')).toBeLessThan(position('git push origin HEAD:main'))
    expect(position('git push origin HEAD:main')).toBeLessThan(position('awp-annuler" href'))
    expect(bandeau).toContain('vers origin/main')
    // L'ancienne phrase redisait ce que les étapes nomment déjà.
    expect(bandeau).not.toContain('de ce fil <b>en ligne</b>')
  })

  it('rail compact : un seul commit montre son sha et son sujet sur la ligne Commit', () => {
    const bandeau = bandeauPublie([commits[0]!])
    expect(bandeau).toMatch(
      /<summary><b>Commit<\/b><span class="aw-chip awp-sha">1a2b3c4d<\/span><span class="aw-discret awp-coupe">fix\(chat\): le bouton &lt;revient&gt;/
    )
    // Sans ligne de push lue, « en ligne » (lu sur l'amont) et aucune destination inventée.
    expect(bandeau).toMatch(/<b>Push<\/b><span class="aw-discret awp-coupe">en ligne<\/span>/)
  })

  it('rail compact : trait de 3 px, points de 10 px, peints en image (le thème clair force le fond)', () => {
    const style = bandeauPublie(commits).match(/<style>(.*?)<\/style>/)?.[1] ?? ''
    expect(style).toMatch(/\.awp-pt\{[^}]*width:10px;height:10px/)
    expect(style).toMatch(/\.awp-trait\{[^}]*width:3px/)
    expect(style).not.toMatch(/background-color/)
    expect(style).not.toMatch(/background:/)
  })

  it('sans ligne lue, le dit au lieu d’inventer une commande', () => {
    expect(bandeauPublie(commits)).toContain('Commande du shell non retrouvée')
  })

  it('dit ce que la passe n’a pas pu prouver, au lieu de le taire', () => {
    expect(bandeauPublie(commits, [], ['tests non joués : aucun test'])).toContain(
      '<div class="aw-attention">tests non joués : aucun test</div>'
    )
  })

  it('la note « à trier » borne sa liste et tient le bouton sous la limite', () => {
    const note = noteATrier(
      'conv-9',
      Array.from({ length: 20 }, (_, i) => `f${i}.ts : <x>`)
    )
    expect(note).toContain('f11.ts : &lt;x&gt;')
    expect(note).not.toContain('f12.ts')
    expect(note).toContain('8 autres')
    expect(promptsDesBoutons(note)[0]!.length).toBeLessThanOrEqual(LONGUEUR_MAX_PROMPT)
  })

  /*
   * Vécu le 06/11/2026 : « GIT : rien publié » puis, trois minutes plus tard dans le même fil,
   * « 1 commit et push origin main réussi ». La note ne parle que des changements qu'elle liste :
   * un commit du même fil peut partir à côté (publication du tour, ou travail d'agent de la passe).
   */
  it('la note ne dit pas « rien publié » : elle ne parle que des changements qu’elle liste', () => {
    const note = noteATrier('conv-9', ['scripts/a.mjs : aussi touché par conv-2'])
    expect(note).not.toMatch(/rien publié|Publication auto arrêtée/u)
    expect(note).toContain('GIT : reste à trier')
    expect(note).toContain('ces changements')
  })

  it('échappe les sujets de commit : ils ne fixent pas le HTML du fil', () => {
    expect(bandeauPublie(commits)).toContain('le bouton &lt;revient&gt;')
  })

  it('renonce au bouton au-delà de ce qu’un libellé porte, et le dit', () => {
    const beaucoup = Array.from({ length: 40 }, (_, i) => ({ sha: `aaaa00${i}`, sujet: 's' }))
    const bandeau = bandeauPublie(beaucoup)
    expect(bandeau).not.toContain('#autowin-prompt')
    expect(bandeau).toContain('40 commits')
    expect(bandeau).toContain('trop nombreux')
  })
})

/*
 * « le style du bloc qu'on a drafté s'applique jamais ». Mesuré le 05/11 : 136 commits sur
 * main depuis la veille, une douzaine de blocs git. Les publications passaient par le fil lui-même
 * (`publier-isole.ps1`, `git push` dans son tour) ou par l'enchaînement auto, qui n'en posaient aucun.
 */
describe('blocDuTour — le rail aussi quand le fil ou l’enchaînement auto publie (conv-1574)', () => {
  const commit = { sha: 'abc12345', sujet: 'fix(x): le rail partout (conv-9)' }
  const pousseParLeFil = [
    'Bash · git status --short',
    "Bash · cd /d/AutoWinOS; git add -- src/a.ts; git commit -q -m 'fix(x): le rail partout (conv-9)'",
    'Bash terminé - 2 s',
    'Bash · ALLOW_MAIN_PUSH=1 git push origin HEAD:main 2>&1 | tail -3',
    'Bash · git log -1 --format=%s; git show --stat HEAD'
  ]
  const rapportPousse = (branche = 'main'): AutoCloseReport => ({
    runId: 'chat-conv-9',
    branch: 'autowin/chat-conv-9',
    at: '2026-11-05T11:20:00Z',
    source: 'chat',
    project: { status: 'pushed', branch: branche, files: 2, mode: 'direct' }
  })

  it('un fil qui pousse lui-même reçoit le rail, avec ses vraies commandes', () => {
    const bloc = blocDuTour({
      commits: [commit],
      actionsLog: pousseParLeFil,
      rapport: undefined,
      contenusDuFil: []
    })
    expect(bloc).toContain('awp-rail')
    expect(bloc).toContain('awp-sha">abc12345</span>')
    const commitEnPremier = bloc!.indexOf('git commit -q')
    const push = bloc!.indexOf('ALLOW_MAIN_PUSH=1 git push origin HEAD:main')
    expect(commitEnPremier).toBeGreaterThan(-1)
    expect(push).toBeGreaterThan(commitEnPremier)
  })

  it('les commandes git qui ne font que lire ne sont pas citées', () => {
    expect(lignesGitDuTour(pousseParLeFil)).toEqual([
      "cd /d/AutoWinOS; git add -- src/a.ts; git commit -q -m 'fix(x): le rail partout (conv-9)'",
      'ALLOW_MAIN_PUSH=1 git push origin HEAD:main 2>&1 | tail -3'
    ])
  })

  it('publier-isole.ps1 compte quand il est LANCÉ, pas quand une lecture le nomme (vu dans conv-1590)', () => {
    const lance =
      "Bash · powershell -NoProfile -File scripts/publier-isole.ps1 -Message 'fix (conv-9)'"
    const lu =
      'Bash · git fetch -q origin; for f in scripts/publier-isole.ps1; do [ "$(git rev-parse origin/main:$f)" = "$(git hash-object $f)" ] && echo identique; done'
    expect(lignesGitDuTour([lance, lu])).toEqual([lance.slice('Bash · '.length)])
  })

  it('l’enchaînement auto cite la ligne qu’il envoie (run-autoclose.ts), pas une ligne inventée', () => {
    const bloc = blocDuTour({
      commits: [commit],
      actionsLog: [],
      rapport: rapportPousse(),
      contenusDuFil: []
    })
    expect(bloc).toContain('ALLOW_MAIN_PUSH=1 git push origin abc12345:refs/heads/main')
    expect(bloc).not.toContain('non retrouvée')
    expect(bloc).toContain('push origin main réussi')
  })

  it('un commit déjà montré dans un bloc du fil ne revient pas ; le citer dans une réponse ne compte pas', () => {
    const dejaMontre = bandeauPublie([commit])
    expect(
      blocDuTour({
        commits: [commit],
        actionsLog: [],
        rapport: undefined,
        contenusDuFil: [dejaMontre]
      })
    ).toBeUndefined()
    expect(
      blocDuTour({
        commits: [commit],
        actionsLog: [],
        rapport: undefined,
        contenusDuFil: ['Publié : abc12345 sur origin/main.']
      })
    ).toContain('awp-rail')
  })

  it('le bloc déjà posé par la clôture d’un run (annonce-commit-local.ts) compte comme montré', () => {
    const blocDuRun = annonceCommitLocal(
      { outcome: 'merged', committed: true, publishedSha: `${commit.sha}ffffffff` },
      'run-1',
      'tâche (conv-9)',
      { branche: 'main', mode: 'direct' }
    )
    expect(blocDuRun).toContain('awp-rail')
    expect(
      blocDuTour({
        commits: [commit],
        actionsLog: [],
        rapport: undefined,
        contenusDuFil: [blocDuRun!]
      })
    ).toBeUndefined()
  })

  it('aucun commit du fil arrivé en amont : aucun bloc', () => {
    expect(
      blocDuTour({
        commits: [],
        actionsLog: pousseParLeFil,
        rapport: rapportPousse(),
        contenusDuFil: []
      })
    ).toBeUndefined()
  })
})

describe('les fils de plan (conv-1544) : une passe dans le chef, à la fin du plan', () => {
  const lot = { role: 'enfant' as const, plan: { chef: 'conv-1', statut: 'en-cours' as const } }
  const chef = (statut: 'en-cours' | 'termine' | 'suspendu-quota' | 'bloque' | 'arrete') => ({
    role: 'chef' as const,
    plan: { chef: 'conv-1', statut }
  })

  it('un lot publie dans le chef ; un fil hors plan, dans lui-même', () => {
    expect(filDeLaPasse('conv-2', lot)).toBe('conv-1')
    expect(filDeLaPasse('conv-1', chef('en-cours'))).toBe('conv-1')
    expect(filDeLaPasse('conv-7', undefined)).toBe('conv-7')
  })

  it('le chef attend tant que des lots peuvent encore écrire', () => {
    expect(planTourneEncore(chef('en-cours'))).toBe(true)
    expect(planTourneEncore(chef('suspendu-quota'))).toBe(true)
    for (const fin of ['termine', 'bloque', 'arrete'] as const)
      expect(planTourneEncore(chef(fin))).toBe(false)
    // Un lot ne porte aucune passe : c'est le chef qui la porte.
    expect(planTourneEncore(lot)).toBe(false)
    expect(planTourneEncore(undefined)).toBe(false)
  })

  it('un lot comme son chef sont « dans un plan en cours » tant que le plan tourne', () => {
    expect(planEnCoursDuFil(lot)).toBe(true)
    expect(planEnCoursDuFil(chef('en-cours'))).toBe(true)
    expect(planEnCoursDuFil(chef('termine'))).toBe(false)
    expect(planEnCoursDuFil(undefined)).toBe(false)
  })
})

describe('les commits restés sur la branche locale : à qui ils sont, et s’ils peuvent partir', () => {
  const runs: Record<string, string> = { 'run-4aec23b50831-1': 'conv-7' }
  const filDuRun = (run: string): string | undefined => runs[run]
  const commit = (partiel: Partial<CommitLocal>): CommitLocal => ({
    sha: 'a'.repeat(40),
    parents: 1,
    sujet: 'fix(x): y',
    ...partiel
  })

  it('lit le fil dans la porte, puis dans le sujet, puis dans le run de l’agent', () => {
    expect(
      filsDuCommit(commit({ porte: 'conv-1', sujet: 'feat(a): b (conv-2)' }), filDuRun)
    ).toEqual(['conv-1'])
    expect(filsDuCommit(commit({ sujet: 'fix(git): a (conv-2) (conv-3)' }), filDuRun)).toEqual([
      'conv-2',
      'conv-3'
    ])
    expect(filsDuCommit(commit({ sujet: 'agent run-4aec23b50831-1' }), filDuRun)).toEqual([
      'conv-7'
    ])
    expect(
      filsDuCommit(commit({ sujet: 'agent run-4aec23b50831-1: corrige le bouton' }), filDuRun)
    ).toEqual(['conv-7'])
    // Un commit de l'utilisateur, ou d'un run inconnu : aucun fil.
    expect(filsDuCommit(commit({ sujet: 'wip' }), filDuRun)).toEqual([])
    expect(filsDuCommit(commit({ sujet: 'agent run-inconnu-1' }), filDuRun)).toEqual([])
  })

  it('ne laisse partir que les commits de fils qui peuvent publier, plan fini', () => {
    const deps = {
      filDuRun,
      publiable: (fil: string) => fil !== 'conv-9',
      planEnCours: (fil: string) => fil === 'conv-5'
    }
    expect(classerCommitLocal(commit({ porte: 'conv-1' }), deps)).toBe('oui')
    expect(classerCommitLocal(commit({ sujet: 'wip' }), deps)).toBe('non')
    // « ne publie rien » dans ce fil : son commit ne part pas avec la branche d'un autre.
    expect(classerCommitLocal(commit({ porte: 'conv-9' }), deps)).toBe('non')
    expect(classerCommitLocal(commit({ sujet: 'feat(a): b (conv-1) (conv-9)' }), deps)).toBe('non')
    // Un lot d'un plan qui tourne : la branche attend la passe de fin du plan.
    expect(classerCommitLocal(commit({ porte: 'conv-5' }), deps)).toBe('plus-tard')
    // Une fusion automatique n'est pas jugée : les commits qu'elle apporte le sont, chacun.
    for (const sujet of [
      "Merge commit 'b4940aa39f861bfd' into HEAD",
      "Merge branch 'main' into HEAD",
      'Merge origin/main : travail publié seul, au-dessus du distant',
      "Merge commit 'ef3628518a7215cd0c8b7dcc09a871575ee44bf9'",
      "Merge remote-tracking branch 'origin/main'",
      "Merge remote-tracking branch 'origin/main' into HEAD"
    ])
      expect(classerCommitLocal(commit({ parents: 2, sujet }), deps)).toBe('oui')
    // Le même titre suivi d'un texte à la main, ou sur un commit qui n'est pas une fusion : jugé.
    for (const partiel of [
      { parents: 2, sujet: "Merge commit 'ef3628518a72' : conflits réglés à la main" },
      { parents: 2, sujet: "Merge remote-tracking branch 'origin/main' avec mes retouches" },
      { parents: 1, sujet: "Merge commit 'ef3628518a72'" }
    ])
      expect(classerCommitLocal(commit(partiel), deps)).toBe('non')
    // Une fusion écrite à la main se juge comme un commit : sans fil, elle ne part pas.
    expect(
      classerCommitLocal(commit({ parents: 2, sujet: 'fusion à la main du correctif' }), deps)
    ).toBe('non')
    expect(classerCommitLocal(commit({ parents: 2, sujet: 'merge: reprise (conv-1)' }), deps)).toBe(
      'oui'
    )
  })

  // Un redémarrage vide la file en mémoire : au démarrage, git dit ce qui attend, et la passe doit
  // repartir dans un fil que l'app connaît, sinon personne ne la lance.
  it('après un redémarrage, rend le fil du commit le plus récent qu’un fil connu réclame', () => {
    const connu = (fil: string): boolean => ['conv-1900', 'conv-7'].includes(fil)
    const commits = [
      commit({ parents: 2, sujet: "Merge commit 'b4940aa39f861bfd' into HEAD" }),
      commit({ sujet: 'feat(a): b (conv-404)' }),
      commit({ sujet: 'fix(c): d (conv-1900)' }),
      commit({ porte: 'conv-7' })
    ]
    expect(filDesCommitsLocaux(commits, { filDuRun, connu })).toBe('conv-1900')
    expect(
      filDesCommitsLocaux([commit({ sujet: 'agent run-4aec23b50831-1' })], { filDuRun, connu })
    ).toBe('conv-7')
    // Aucun fil connu : la passe n'aurait nulle part où se dire, elle ne part pas.
    expect(filDesCommitsLocaux([commit({ sujet: 'wip' })], { filDuRun, connu })).toBeUndefined()
    expect(filDesCommitsLocaux([], { filDuRun, connu })).toBeUndefined()
    // Le titre d'une fusion sur un commit qui n'en est pas une : il compte comme les autres.
    const imite = commit({ parents: 1, sujet: "Merge branch 'x' (conv-7)" })
    expect(filDesCommitsLocaux([imite], { filDuRun, connu })).toBe('conv-7')
  })
})

describe('les travaux d’agents restés hors de la branche (conv-1544)', () => {
  const travaux = [
    { agentId: 'run-a-1', fichiers: ['src/a.ts'], conversationId: 'conv-5' },
    { agentId: 'run-b-1', fichiers: ['src/b.ts'], conversationId: 'conv-5' },
    { agentId: 'run-c-1', fichiers: ['src/c.ts'], conversationId: 'conv-6' },
    { agentId: 'run-d-1', fichiers: ['src/d.ts'] },
    { agentId: 'run-e-1', fichiers: ['src/e.ts'], conversationId: 'conv-7' }
  ]

  it('les range par fil du run, sans les déjà tentés, les orphelins ni les fils interdits', () => {
    const parFil = travauxParFil({
      travaux,
      dejaTentes: new Set(['run-c-1']),
      publiable: (fil) => fil !== 'conv-7'
    })
    expect([...parFil.keys()]).toEqual(['conv-5'])
    expect(parFil.get('conv-5')!.map((t) => t.agentId)).toEqual(['run-a-1', 'run-b-1'])
    expect(parFil.get('conv-5')![0]).not.toHaveProperty('conversationId')
  })

  it('la liste des tentés survit au redémarrage, et une lecture abîmée vaut liste vide', async () => {
    const dossier = mkdtempSync(join(tmpdir(), 'autowin-tentes-'))
    try {
      const chemin = join(dossier, 'tentes.json')
      travauxTentesSurDisque(chemin).noter(['run-a-1', 'run-b-1'])
      travauxTentesSurDisque(chemin).noter(['run-b-1', 'run-c-1'])
      await viderFichiersEnAttente()
      expect([...travauxTentesSurDisque(chemin).lire()]).toEqual(['run-a-1', 'run-b-1', 'run-c-1'])
      const abime = join(dossier, 'abime.json')
      writeFileSync(abime, '{pas du json')
      expect(travauxTentesSurDisque(abime).lire().size).toBe(0)
    } finally {
      rmSync(dossier, { recursive: true, force: true })
    }
  })
})

const publiee: IssueDePasse = {
  publie: true,
  lignesShell: ['git commit --only -m "fix(chat): x (conv-1)" -- a.ts'],
  notes: [],
  aTrier: []
}

describe('FileGitApresFil — une passe à la fois', () => {
  function banc(
    sur: {
      commits?: Array<{ sha: string; sujet: string }>
      occupe?: boolean
      calmeMs?: number
      issue?: IssueDePasse
      trierSeul?: (fil: string, motifs: readonly string[]) => boolean
    } = {}
  ) {
    const fins: Array<() => void> = []
    const lances: string[] = []
    const passes: PasseGit[] = []
    const annonces: Array<[string, string]> = []
    const etat = { occupe: sur.occupe === true }
    const tentes: string[] = []
    const filsLus: string[][] = []
    const file = new FileGitApresFil(
      {
        publier: (fil, passe) => {
          lances.push(fil)
          passes.push(passe)
          return new Promise((resolve) => fins.push(() => resolve(sur.issue ?? publiee)))
        },
        filOccupe: () => etat.occupe,
        lireAmont: async () => 'avant',
        commitsDepuis: async (_fil, _depuis, fils) => {
          filsLus.push([...fils])
          return sur.commits ?? []
        },
        annoncer: (fil, contenu) => annonces.push([fil, contenu]),
        contenusDuFil: () => [],
        trierSeul: sur.trierSeul,
        noterTravauxTentes: (ids) => tentes.push(...ids),
        journal: () => undefined
      },
      { calmeMs: sur.calmeMs ?? 0 }
    )
    return { file, fins, lances, passes, annonces, etat, tentes, filsLus }
  }
  const attendre = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 5))

  it('deux fils finis en même temps passent l’un après l’autre, jamais ensemble', async () => {
    const { file, fins, lances } = banc()
    file.ajouter('conv-1', ['a.ts'])
    file.ajouter('conv-2', ['b.ts'])
    await attendre()
    expect(lances).toEqual(['conv-1'])
    fins[0]!()
    await attendre()
    expect(lances).toEqual(['conv-1', 'conv-2'])
    fins[1]!()
    await attendre()
  })

  it('un fil présenté deux fois en attente ne part qu’une fois, avec tous ses fichiers', async () => {
    const passes: PasseGit[] = []
    const fins: Array<() => void> = []
    const file = new FileGitApresFil(
      {
        publier: (_fil, passe) => {
          passes.push(passe)
          return new Promise((resolve) => fins.push(() => resolve(publiee)))
        },
        filOccupe: () => false,
        lireAmont: async () => 'avant',
        commitsDepuis: async () => [],
        annoncer: () => undefined,
        contenusDuFil: () => [],
        journal: () => undefined
      },
      { calmeMs: 0 }
    )
    file.ajouter('conv-1', ['a.ts'])
    file.ajouter('conv-2', ['b.ts'])
    file.ajouter('conv-2', ['c.ts'])
    await attendre()
    fins[0]!()
    await attendre()
    expect(passes).toHaveLength(2)
    expect(passes[1]!.fichiers).toEqual(['b.ts', 'c.ts'])
    fins[1]!()
    await attendre()
  })

  it('les commits restés sur main local partent avec la passe du fil', async () => {
    const { file, fins, passes } = banc()
    file.ajouter('conv-1', [], 'conv-1', { commitsLocaux: true })
    await attendre()
    expect(passes[0]).toMatchObject({ fichiers: [], commitsLocaux: true })
    fins[0]!()
    await attendre()
  })

  it('un fil qui reprend pendant la passe d’un autre garde ses commits locaux pour la sienne', async () => {
    const occupes = new Set<string>()
    const passes: Array<[string, PasseGit]> = []
    const fins: Array<() => void> = []
    const file = new FileGitApresFil(
      {
        publier: (fil, passe) => {
          passes.push([fil, passe])
          return new Promise((resolve) => fins.push(() => resolve(publiee)))
        },
        filOccupe: (fil) => occupes.has(fil),
        lireAmont: async () => 'avant',
        commitsDepuis: async () => [],
        annoncer: () => undefined,
        contenusDuFil: () => [],
        journal: () => undefined
      },
      { calmeMs: 0 }
    )
    file.ajouter('conv-1', ['a.ts'])
    file.ajouter('conv-2', [], 'conv-2', { commitsLocaux: true })
    await attendre()
    // Le second fil reprend pendant la passe du premier : sa passe est remise, pas perdue.
    occupes.add('conv-2')
    fins[0]!()
    await attendre()
    expect(passes.map(([fil]) => fil)).toEqual(['conv-1'])
    occupes.delete('conv-2')
    await attendre()
    expect(passes.map(([fil]) => fil)).toEqual(['conv-1', 'conv-2'])
    expect(passes[1]![1]).toMatchObject({ commitsLocaux: true })
    fins[1]!()
    await attendre()
  })

  describe('le calme qui vaut « fini » (conv-1544)', () => {
    afterEach(() => vi.useRealTimers())
    const MINUTE = 60_000

    it('attend le calme du fil, puis part une seule fois', async () => {
      vi.useFakeTimers()
      const { file, lances, fins } = banc({ calmeMs: CALME_AVANT_PUBLICATION_MS })
      file.ajouter('conv-1', ['a.ts'])
      await vi.advanceTimersByTimeAsync(CALME_AVANT_PUBLICATION_MS - 1)
      expect(lances).toEqual([])
      await vi.advanceTimersByTimeAsync(1)
      expect(lances).toEqual(['conv-1'])
      fins[0]!()
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      expect(lances).toEqual(['conv-1'])
    })

    it('un nouveau tour repousse la passe : une seule passe par pause, avec tous les fichiers', async () => {
      vi.useFakeTimers()
      const { file, lances, passes } = banc({ calmeMs: 3 * MINUTE })
      file.ajouter('conv-1', ['a.ts'])
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      file.ajouter('conv-1', ['b.ts'])
      await vi.advanceTimersByTimeAsync(2 * MINUTE)
      expect(lances).toEqual([])
      await vi.advanceTimersByTimeAsync(1 * MINUTE)
      expect(lances).toEqual(['conv-1'])
      expect(passes[0]!.fichiers).toEqual(['a.ts', 'b.ts'])
    })

    it('les lots d’un plan et les travaux d’agents partent en UNE passe dans le chef', async () => {
      vi.useFakeTimers()
      const { file, lances, passes, fins, tentes, filsLus } = banc({
        calmeMs: 3 * MINUTE,
        commits: [{ sha: '1a2b3c4d', sujet: 'fix (conv-2)' }]
      })
      file.ajouter('conv-1', ['src/a.ts'], 'conv-2')
      file.ajouter('conv-1', ['src/b.ts'], 'conv-3')
      file.ajouterTravaux('conv-1', [{ agentId: 'run-x-1', fichiers: ['src/x.ts'] }], 'conv-2')
      await vi.advanceTimersByTimeAsync(3 * MINUTE)
      expect(lances).toEqual(['conv-1'])
      expect(passes[0]!.fils).toEqual(['conv-1', 'conv-2', 'conv-3'])
      expect(passes[0]!.fichiers).toContain('src/b.ts')
      expect(passes[0]!.travaux.map((t) => t.agentId)).toEqual(['run-x-1'])
      // Noté AVANT la passe : une passe qui plante ne le reproposera pas à chaque fin de run.
      expect(tentes).toEqual(['run-x-1'])
      fins[0]!()
      await vi.advanceTimersByTimeAsync(0)
      // Le bandeau cherche les commits de tous les fils du plan, pas du seul chef.
      expect(filsLus).toEqual([['conv-1', 'conv-2', 'conv-3']])
    })

    it('une liste de travaux vide n’arme rien', async () => {
      vi.useFakeTimers()
      const { file, lances } = banc({ calmeMs: 3 * MINUTE })
      file.ajouterTravaux('conv-1', [])
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      expect(lances).toEqual([])
    })

    it('un fil occupé quand le calme sonne est attendu, pas sauté', async () => {
      vi.useFakeTimers()
      const { file, lances, etat } = banc({ occupe: true, calmeMs: 3 * MINUTE })
      file.ajouter('conv-1', ['a.ts'])
      await vi.advanceTimersByTimeAsync(10 * MINUTE)
      expect(lances).toEqual([])
      etat.occupe = false
      await vi.advanceTimersByTimeAsync(3 * MINUTE)
      expect(lances).toEqual(['conv-1'])
    })
  })

  it('annonce le bandeau seulement si des commits du fil sont arrivés en amont', async () => {
    const avec = banc({ commits: [{ sha: '1a2b3c4d', sujet: 'fix (conv-1)' }] })
    avec.file.ajouter('conv-1', ['a.ts'])
    await attendre()
    avec.fins[0]!()
    await attendre()
    expect(avec.annonces).toHaveLength(1)
    expect(avec.annonces[0]![1]).toContain('1a2b3c4d')

    const sans = banc()
    sans.file.ajouter('conv-1', ['a.ts'])
    await attendre()
    sans.fins[0]!()
    await attendre()
    expect(sans.annonces).toEqual([])
  })

  // « je veux pas que ça envoie un message à ma place » — la passe n'ouvre plus de tour.
  it('publié : le fil ne reçoit QUE le bloc git, avec les lignes git vraiment lancées', async () => {
    const { file, fins, annonces } = banc({ commits: [{ sha: '1a2b3c4d', sujet: 'fix (conv-1)' }] })
    file.ajouter('conv-1', ['a.ts'])
    await attendre()
    fins[0]!()
    await attendre()
    expect(annonces).toHaveLength(1)
    // Le banc ne lance que `git commit` : aucun push vu, donc « en ligne », jamais « réussi ».
    expect(annonces[0]![1]).toContain('<div class="aw-kicker">1 commit en ligne</div>')
    expect(annonces[0]![1]).toContain('git commit --only -m')
  })

  it('à trier : une note et un bouton /git que l’utilisateur clique lui-même', async () => {
    const { file, fins, annonces } = banc({
      issue: {
        publie: false,
        lignesShell: [],
        notes: [],
        aTrier: ['a.ts : aussi touché par conv-8']
      }
    })
    file.ajouter('conv-1', ['a.ts'])
    await attendre()
    fins[0]!()
    await attendre()
    expect(annonces).toHaveLength(1)
    expect(annonces[0]![1]).toContain('aussi touché par conv-8')
    expect(promptsDesBoutons(annonces[0]![1])).toEqual([
      '/git : publie le travail terminé de ce fil (conv-1), et lui seul'
    ])
  })

  it.each([
    { cas: 'part : le fil ne reçoit pas de note', parti: true, notes: 0 },
    { cas: 'ne part pas : la note reste, avec son bouton', parti: false, notes: 1 }
  ])('le tri lancé par l’app $cas', async ({ parti, notes }) => {
    const trierSeul = vi.fn(() => parti)
    const { file, fins, annonces } = banc({
      issue: { publie: false, lignesShell: [], notes: [], aTrier: ['a.ts : changé en amont'] },
      trierSeul
    })
    file.ajouter('conv-1', ['a.ts'])
    file.ajouterTravaux('conv-1', [{ agentId: 'run-9', fichiers: ['b.ts'] }])
    await attendre()
    fins[0]!()
    await attendre()
    // La copie de travail est nommée : son seul nombre ne dirait pas quoi trier.
    expect(trierSeul).toHaveBeenCalledExactlyOnceWith('conv-1', [
      'a.ts : changé en amont',
      'copie de travail run-9 : b.ts'
    ])
    expect(annonces).toHaveLength(notes)
  })

  /*
   * Relevé du 18/11 : la même note « GIT : reste à trier », au caractère près, deux fois de suite dans
   * un fil. La première après la fin de son tour ; la seconde après un redémarrage de l'app, dont le
   * rattrapage des commits restés sur main local relance une passe sur les mêmes commits.
   */
  describe('la note à trier ne revient pas quand rien n’a changé', () => {
    const COMMIT_D_UN_AUTRE =
      'commits restés sur main local : af1d49bc6 « feat(lancement): x (conv-1979) » n’est réclamé par aucun fil qui peut publier'
    function fileSur(contenus: Map<string, string[]>, aTrier: string[]): FileGitApresFil {
      return new FileGitApresFil(
        {
          publier: async () => ({ publie: false, lignesShell: [], notes: [], aTrier }),
          filOccupe: () => false,
          lireAmont: async () => 'avant',
          commitsDepuis: async () => [],
          contenusDuFil: (fil) => contenus.get(fil) ?? [],
          annoncer: (fil, contenu) => contenus.set(fil, [...(contenus.get(fil) ?? []), contenu]),
          journal: () => undefined
        },
        { calmeMs: 0 }
      )
    }

    it('après un redémarrage, la passe de rattrapage ne repose pas la même note', async () => {
      const fil = new Map<string, string[]>()
      fileSur(fil, [COMMIT_D_UN_AUTRE]).ajouter('conv-1980', [], 'conv-1980', {
        commitsLocaux: true
      })
      await attendre()
      expect(fil.get('conv-1980')).toHaveLength(1)
      // Une file neuve : la mémoire de l'app est vide, le fil garde sa note.
      fileSur(fil, [COMMIT_D_UN_AUTRE]).ajouter('conv-1980', [], 'conv-1980', {
        commitsLocaux: true
      })
      await attendre()
      expect(fil.get('conv-1980')).toHaveLength(1)
    })

    it('un nouveau changement à trier donne une note, avec tout ce qui reste à trier', async () => {
      const fil = new Map<string, string[]>([
        ['conv-1', [noteATrier('conv-1', [COMMIT_D_UN_AUTRE])]]
      ])
      fileSur(fil, [COMMIT_D_UN_AUTRE, 'b.ts : aussi touché par conv-8']).ajouter('conv-1', [
        'b.ts'
      ])
      await attendre()
      expect(fil.get('conv-1')).toHaveLength(2)
      expect(fil.get('conv-1')![1]).toContain('af1d49bc6')
      expect(fil.get('conv-1')![1]).toContain('aussi touché par conv-8')
    })

    it('la même note dans un AUTRE fil n’empêche pas celle-ci', async () => {
      const fil = new Map<string, string[]>([
        ['conv-2', [noteATrier('conv-2', [COMMIT_D_UN_AUTRE])]]
      ])
      fileSur(fil, [COMMIT_D_UN_AUTRE]).ajouter('conv-1', [], 'conv-1', { commitsLocaux: true })
      await attendre()
      expect(fil.get('conv-1')).toHaveLength(1)
    })
  })

  it('une passe en échec n’annonce rien et ne bloque pas la suivante', async () => {
    const journal = vi.fn()
    const lances: string[] = []
    const annoncer = vi.fn()
    const file = new FileGitApresFil(
      {
        publier: async (fil) => {
          lances.push(fil)
          if (fil === 'conv-1') throw new Error('git indisponible')
          return { publie: false, lignesShell: [], notes: [], aTrier: [] }
        },
        filOccupe: () => false,
        lireAmont: async () => 'avant',
        commitsDepuis: async () => [{ sha: '1a2b3c4d', sujet: 'fix' }],
        annoncer,
        contenusDuFil: () => [],
        journal
      },
      { calmeMs: 0 }
    )
    file.ajouter('conv-1', ['a.ts'])
    file.ajouter('conv-2', ['b.ts'])
    await attendre()
    expect(lances).toEqual(['conv-1', 'conv-2'])
    expect(annoncer).not.toHaveBeenCalled()
    expect(journal).toHaveBeenCalled()
  })
})

describe('commitsPublies — lu sur un vrai dépôt et son distant', () => {
  const dossiers: string[] = []
  afterEach(() => {
    for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
  })
  const git = (cwd: string, ...args: string[]): string =>
    execFileSync('git', args, { cwd, encoding: 'utf8', windowsHide: true })
  const runGit = async (args: string[], cwd: string): Promise<string> => git(cwd, ...args)

  function depot(): { local: string } {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-git-apres-fil-'))
    dossiers.push(racine)
    const distant = join(racine, 'distant.git')
    const local = join(racine, 'local')
    execFileSync('git', ['init', '--bare', '-b', 'main', distant], { windowsHide: true })
    execFileSync('git', ['init', '-b', 'main', local], { windowsHide: true })
    git(local, 'config', 'user.email', 'test@example.invalid')
    git(local, 'config', 'user.name', 'Test')
    git(local, 'remote', 'add', 'origin', distant)
    git(local, 'commit', '--allow-empty', '-m', 'init')
    git(local, 'push', '-u', 'origin', 'main')
    return { local }
  }
  function commit(local: string, message: string): void {
    writeFileSync(join(local, `${message.length}-${Date.now()}.txt`), message)
    git(local, 'add', '-A')
    git(local, 'commit', '-m', message)
  }

  it('rend les seuls commits de CE fil arrivés en amont, du plus récent au plus ancien', async () => {
    const { local } = depot()
    const avant = await lireAmont(runGit, local)
    commit(local, 'fix: un (conv-9)')
    commit(local, 'fix: autre fil (conv-8)')
    commit(local, 'fix: conv-99 ne se confond pas (conv-99)')
    commit(local, 'test: deux (conv-9)')
    git(local, 'push', 'origin', 'main')
    const commits = await commitsPublies(runGit, local, avant!, 'conv-9')
    expect(commits.map((c) => c.sujet)).toEqual(['test: deux (conv-9)', 'fix: un (conv-9)'])
    expect(commits[0]!.sha).toMatch(/^[0-9a-f]{8}$/)
  })

  it('plusieurs fils (les lots d’un plan) : les commits de chacun, et d’aucun autre', async () => {
    const { local } = depot()
    const avant = await lireAmont(runGit, local)
    commit(local, 'fix: lot un (conv-2)')
    commit(local, 'fix: hors plan (conv-8)')
    commit(local, 'fix: lot deux (conv-3)')
    git(local, 'push', 'origin', 'main')
    const commits = await commitsPublies(runGit, local, avant!, ['conv-2', 'conv-3'])
    expect(commits.map((c) => c.sujet)).toEqual(['fix: lot deux (conv-3)', 'fix: lot un (conv-2)'])
  })

  it('un commit resté local n’est pas « publié » : le bandeau mentirait', async () => {
    const { local } = depot()
    const avant = await lireAmont(runGit, local)
    commit(local, 'fix: pas poussé (conv-9)')
    expect(await commitsPublies(runGit, local, avant!, 'conv-9')).toEqual([])
  })

  // Le fil pousse depuis une copie à part, comme `scripts/publier-isole.ps1` ; le
  // dossier du fil doit le voir sans fetch, sinon le bloc du tour ne part jamais.
  it('un push fait depuis une copie à part (publier-isole.ps1) donne le rail au dossier du fil', async () => {
    const { local } = depot()
    const avant = await lireAmont(runGit, local)
    const copie = join(dirname(local), 'copie')
    git(local, 'worktree', 'add', '--quiet', '--detach', copie, 'origin/main')
    git(copie, 'config', 'user.email', 'test@example.invalid')
    commit(copie, 'fix: poussé à part (conv-9)')
    git(copie, 'push', 'origin', 'HEAD:main')
    const commits = await commitsPublies(runGit, local, avant!, 'conv-9')
    expect(commits.map((c) => c.sujet)).toEqual(['fix: poussé à part (conv-9)'])
    const bloc = blocDuTour({
      commits,
      actionsLog: [`Bash · powershell -File scripts/publier-isole.ps1 -Message 'fix (conv-9)'`],
      rapport: undefined,
      contenusDuFil: []
    })
    expect(bloc).toContain(`awp-sha">${commits[0]!.sha}</span>`)
    expect(bloc).toContain('publier-isole.ps1')
  })

  it('le push de l’enchaînement auto (sha:refs/heads/main) arrive aussi en amont', async () => {
    const { local } = depot()
    const avant = await lireAmont(runGit, local)
    commit(local, 'feat: enchaînement (conv-9)')
    const sha = git(local, 'rev-parse', 'HEAD').trim()
    git(local, 'push', 'origin', `${sha}:refs/heads/main`)
    const commits = await commitsPublies(runGit, local, avant!, 'conv-9')
    expect(commits.map((c) => c.sujet)).toEqual(['feat: enchaînement (conv-9)'])
  })

  it('une branche sans amont ne fait pas tomber la passe', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'autowin-git-apres-fil-'))
    dossiers.push(racine)
    execFileSync('git', ['init', '-b', 'main', racine], { windowsHide: true })
    git(racine, 'config', 'user.email', 'test@example.invalid')
    git(racine, 'config', 'user.name', 'Test')
    git(racine, 'commit', '--allow-empty', '-m', 'init')
    expect(await lireAmont(runGit, racine)).toBeUndefined()
  })
})

describe('depotsDesCopiesDeFil', () => {
  const dossiers: string[] = []
  afterEach(() => {
    for (const dossier of dossiers.splice(0)) rmSync(dossier, { recursive: true, force: true })
  })
  function depotGit(): string {
    const depot = mkdtempSync(join(tmpdir(), 'autowin-depots-copies-'))
    dossiers.push(depot)
    execFileSync('git', ['init', '-q', depot])
    return depot
  }

  it('rend le dépôt de l’app et chaque dépôt où un fil a sa copie, une seule fois chacun', () => {
    const app = depotGit()
    const autreDepot = depotGit()
    expect(
      depotsDesCopiesDeFil(
        [
          { copieDuFil: { depot: autreDepot } },
          { copieDuFil: { depot: autreDepot } },
          { copieDuFil: { depot: app } },
          {}
        ],
        app
      )
    ).toEqual([app, autreDepot])
  })

  it('ne rend jamais un dossier qui n’est pas un dépôt git, ni le dépôt de l’app s’il ne l’est pas', () => {
    const app = depotGit()
    const disparu = join(app, 'pas-un-depot')
    expect(depotsDesCopiesDeFil([{ copieDuFil: { depot: disparu } }], app)).toEqual([app])
    expect(depotsDesCopiesDeFil([], join(app, 'absent'))).toEqual([])
  })
})
