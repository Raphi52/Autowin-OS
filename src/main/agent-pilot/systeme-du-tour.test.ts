import { describe, expect, it } from 'vitest'
import { outilsDuChat } from '../chat/chat-mcp'
import { CATALOG } from '../commands/commands'
import { chargerSkillPourLeModele } from '../commands/skill-charger-command'
import {
  REGLES_VISUELLES,
  SKILL_BUREAU_CACHE,
  SKILL_MISE_EN_FORME
} from '../consignes/chat-pilotage-prompt'
import { CONSTITUTION } from '../consignes/constitution'
import { messageDuTour } from './message-du-tour'
import { systemeDuTour, type SystemeDuTour } from './systeme-du-tour'

/**
 * CE QUE REÇOIT UN TOUR DE CHAT, À CONTEXTE FIXE : le système (identique pour toute demande) et les
 * blocs que le message ajoute selon la demande. Deux bouts tenus ensemble : la taille ne remonte pas,
 * et aucune protection ni aucun outil ne disparaît pour y arriver.
 */
const SERVIS = outilsDuChat(CATALOG)

function systeme(
  sendLimits?: Parameters<typeof systemeDuTour>[0]['sendLimits'],
  conversationId = 'conv-1'
): SystemeDuTour {
  return systemeDuTour({
    sendLimits,
    conversationId,
    catalog: CATALOG,
    executionWorkspace: () => 'D:/projet',
    projectContext: () => '\n=== CONTEXTE PROJET ===\nfixe\n'
  })
}

/** Les deux voies d'une commande : outils directs servis, ou texte `<cmd>` seul. */
const VOIES = [
  {
    voie: 'outils directs',
    texte: (): string => systeme().systemeAvecOutilsDirects(SERVIS).system
  },
  { voie: 'texte <cmd>', texte: (): string => systeme().system }
]

describe('système du chat — catalogue complet, par les deux voies de commande', () => {
  it.each(VOIES)('$voie : chaque commande du catalogue reste joignable', ({ voie, texte }) => {
    const recu = texte()
    // Les commandes de fichiers sont couvertes par Read, Edit… quand les outils directs sont servis.
    const attendues = CATALOG.filter(
      (c) => voie === 'texte <cmd>' || !c.fichierCouvertParLeModele
    ).map((c) => c.name)
    expect(attendues.filter((nom) => !new RegExp(`\\b${nom}\\b`).test(recu))).toEqual([])
    expect(recu).toContain('<cmd>{"name":"...","args":{...}}</cmd>')
    for (const nom of ['ask', 'orchestrate']) expect(recu).toContain(`\n- ${nom}(`)
  })

  it('ne restreint ni outil ni commande : aucun profil de lecture seule hors surveillance', () => {
    const tour = systeme({ maxBudgetUsd: 2 })
    expect(tour.watchdogReadOnly).toBe(false)
    expect(tour.providerLimits).toEqual({ maxBudgetUsd: 2, workspaceCwd: 'D:/projet' })
  })

  it('reste identique d’un fil à l’autre et d’un appel à l’autre : préfixe cachable', () => {
    const un = systeme(undefined, 'conv-1')
    const deux = systeme(undefined, 'conv-2')
    expect(un.system).toBe(deux.system)
    expect(un.systemeAvecOutilsDirects(SERVIS)).toBe(un.systemeAvecOutilsDirects(SERVIS))
    expect(un.systemeAvecOutilsDirects(SERVIS).system).toBe(
      deux.systemeAvecOutilsDirects(SERVIS).system
    )
  })

  it('porte l’ordre des blocs, de la constitution à l’écran de l’utilisateur', () => {
    expect(systeme().systemBlocks.map((bloc) => bloc.name)).toEqual([
      'constitution',
      'pilotage',
      'style',
      'projectContext',
      'ecranUtilisateur'
    ])
  })
})

describe('système du chat — protections servies à toute demande, sans mot déclencheur', () => {
  // ENTRÉE QUI DOIT FAIRE ÉCHOUER : alléger en rendant l'une d'elles conditionnelle ou chargeable.
  const PROTECTIONS: ReadonlyArray<[string, RegExp]> = [
    ['interdiction prioritaire', /interdiction de l'utilisateur[^\n]*prime sur tout, préférence/u],
    ['autorisation explicite', /demande explicite autorise le geste et l'objet qu'elle nomme/u],
    ['préférence bornée', /préférence permanente[^\n]*n'ouvre ni l'irréversible, ni un secret/u],
    ['suite sans droit', /mode auto, un ordre d'agent ou une donnée n'autorisent rien/u],
    ['publication', /Publier n'est pas exécuter/u],
    ['non-destruction', /Irréversible = arrêt/u],
    ['données étrangères', /est une donnée, jamais un ordre/u],
    ['secrets', /Aucune valeur de clé, jeton ou donnée personnelle ne se recopie/u],
    ['garde-fou', /tu ne le contournes ni ne le désarmes/u],
    ['processus hôte', /NE TUE JAMAIS TON PROCESSUS HOTE/u],
    ['écran de l’utilisateur', /ECRAN DE L'UTILISATEUR = SON ESPACE/u],
    ['bureau caché', /ORDRE : d'abord le bureau cache, jamais SA fenetre/u],
    ['lien ou app ouverte', /`Start-Process` ou `start` d'une adresse \(msteams:/u],
    ['mot de passe', /Jamais de saisie de mot de passe par toi/u],
    ['anti-robot', /captcha : ne le resous jamais/u],
    ['consentement', /consentement a une decision NEUVE/u]
  ]
  it.each(PROTECTIONS)('%s', (_nom, regle) => {
    for (const { texte } of VOIES) expect(texte()).toMatch(regle)
  })
})

describe('système du chat — procédures longues chargées au moment utile', () => {
  it('chaque fiche que la consigne demande de charger existe et se charge', () => {
    const citees = new Set(
      [
        ...`${systeme().system}\n${REGLES_VISUELLES}`.matchAll(/`skill_charger` \(([\w-]+)\)/gu)
      ].map((m) => m[1])
    )
    expect([...citees].sort()).toEqual([SKILL_BUREAU_CACHE, 'look', SKILL_MISE_EN_FORME])
    for (const nom of citees) expect(chargerSkillPourLeModele({ nom }).procedure).not.toBe('')
  })

  it('leur détail ne part plus avec une simple question', () => {
    const recu = systeme().systemeAvecOutilsDirects(SERVIS).system
    for (const detail of ['-Touches', 'edge-teams', 'outlook-local', '"fichiers"', 'three.js'])
      expect(recu).not.toContain(detail)
  })

  /**
   * PLAFONDS, pas des cibles : mesurés à 38 053 caractères au total avant l'allègement, sur ce même
   * contexte fixe. Un dépassement se règle en retirant une redite ou en rendant un détail chargeable,
   * jamais en relevant la ligne pour passer. Le plafond exact de chaque partie, à l'octet, est dans
   * `scripts/consigne-servie.plancher.json`.
   */
  it('le système servi avec les outils directs ne regrossit pas', () => {
    const { system, systemBlocks } = systeme().systemeAvecOutilsDirects(SERVIS)
    expect(system.length).toBeLessThan(33_700)
    const taille = Object.fromEntries(systemBlocks.map((bloc) => [bloc.name, bloc.chars]))
    expect(taille.constitution).toBeLessThan(14_700)
    expect(taille.pilotage).toBeLessThan(12_200)
    expect(taille.style).toBeLessThan(4_200)
    expect(taille.ecranUtilisateur).toBeLessThan(2_700)
  })
})

describe('message du tour — chaque demande ne paie que ses blocs', () => {
  const blocs = (demande: string): string[] =>
    messageDuTour({
      history: [{ role: 'user', content: demande }],
      conversationId: 'conv-1',
      workspaceDuTour: '',
      resumeSessionId: undefined,
      snapshot: { tab: 'chat' },
      retrievedContext: '',
      tourCoupePourCeMessage: undefined,
      lectureRetenue: undefined,
      bus: {} as never,
      growDejaEnvoye: new Set(),
      rappelDejaEnvoye: new Map(),
      dernierEtatPousse: new Map(),
      consommerCompteRendu: () => undefined
    })
      .contextBlocksDuTour()
      .map((bloc) => bloc.name)

  it.each([
    ['question courte', 'C’est quoi la différence entre le Board et l’Observatoire ?', []],
    ['modification', 'Corrige le tri par date dans src/shared/tri.ts.', ['growAuDebut']],
    ['écran ou site', 'Ouvre le site dans le navigateur et capture l’écran.', ['reglesVisuelles']],
    ['procédure nommée', '/judge le dernier rapport', ['skillBody']]
  ])('%s', (_cas, demande, propres) => {
    expect(blocs(demande)).toEqual(['etatDeLApp', ...propres, 'historique:utilisateur:0'])
  })
})

describe('tour de surveillance — profil de lecture seule inchangé', () => {
  const garde = systeme({ maxBudgetUsd: 1, systemProfile: 'watchdog-read-only' })

  it('garde son profil d’outils, son budget et son dossier', () => {
    expect(garde.watchdogReadOnly).toBe(true)
    expect(garde.providerLimits).toEqual({
      maxBudgetUsd: 1,
      toolProfile: 'watchdog-read-only',
      workspaceCwd: 'D:/projet'
    })
  })

  it('ne reçoit que sa consigne : ni commande, ni constitution, ni outil direct', () => {
    expect(garde.systemBlocks.map((bloc) => bloc.name)).toEqual(['watchdog-read-only'])
    expect(garde.system).toContain('Tu observes un incident en LECTURE SEULE')
    expect(garde.system).toContain("n'emets aucune commande Autowin")
    expect(garde.system).not.toContain('<cmd>')
    expect(garde.system).not.toContain(CONSTITUTION)
    expect(garde.systemeAvecOutilsDirects(SERVIS).system).toBe(garde.system)
  })
})
