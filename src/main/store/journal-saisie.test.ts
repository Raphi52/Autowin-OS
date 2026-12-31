import { appendFileSync, mkdtempSync, readFileSync, rmSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  journaliserSaisie,
  journalSaisiePath,
  lireSaisies,
  rattacherSaisieAuTour,
  saisieDuTour,
  type SaisieJournalisee
} from './journal-saisie'
import { consommerReprise, poserReprise } from '../app/redemarrage-reprise'

/**
 * Le défaut reproduit ici est celui du 2026-09-01 : un texte tapé PENDANT un tour, dont
 * l'injection échoue, n'atteint jamais la conversation et disparaît sans trace. Ces tests exigent
 * qu'il reste retrouvable, et que le journal ne puisse jamais faire échouer un envoi.
 */
describe('journal des saisies utilisateur', () => {
  let racine: string
  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'autowin-saisie-'))
  })
  afterEach(() => {
    rmSync(racine, { recursive: true, force: true })
  })

  const lire = (): SaisieJournalisee[] =>
    readFileSync(journalSaisiePath(racine), 'utf8')
      .split(/\r?\n/)
      .filter(Boolean)
      .map((ligne) => JSON.parse(ligne) as SaisieJournalisee)

  // Saisie ts 1791317725882 (envoyée par le mode auto) et ts 1791317691042 (tapée)
  // étaient deux lignes identiques — impossible de dire laquelle venait de la machine.
  it('écrit l’origine « mode-auto » d’un envoi automatique, et rien pour un texte tapé', async () => {
    await journaliserSaisie(
      {
        conversationId: 'conv-113',
        texte: 'Reprends la mesure',
        voie: 'message',
        origine: 'mode-auto'
      },
      racine
    )
    await journaliserSaisie(
      { conversationId: 'conv-113', texte: 'ou t’as mis le projet ?', voie: 'message' },
      racine
    )
    const [auto, tape] = lire()
    expect(auto.origine).toBe('mode-auto')
    expect('origine' in tape).toBe(false)
    expect(lireSaisies('conv-113', racine).map((s) => s.origine)).toEqual(['mode-auto', undefined])
  })

  // L'interface envoie la consigne de `restart_app` telle quelle : sans origine, la phrase de l'agent
  // (« sans rien commiter ») passait pour une décision de l'utilisateur, pour toute la vie du fil.
  it('écrit l’origine « redemarrage » d’une consigne que ce processus vient de rendre', async () => {
    const consigne = 'Reprise après redémarrage, sans rien commiter.'
    poserReprise(racine, { conversationId: 'conv-30', consigne, poseeA: 1 })
    await journaliserSaisie({ conversationId: 'conv-30', texte: consigne, voie: 'message' }, racine)
    expect(consommerReprise(racine, 2, 3)?.consigne).toBe(consigne)
    await journaliserSaisie(
      { conversationId: 'conv-30', texte: consigne, voie: 'message', origine: 'redemarrage' },
      racine
    )
    await journaliserSaisie({ conversationId: 'conv-30', texte: consigne, voie: 'message' }, racine)
    await journaliserSaisie({ conversationId: 'conv-31', texte: consigne, voie: 'message' }, racine)
    expect(lire().map((s) => s.origine)).toEqual([undefined, 'redemarrage', undefined, undefined])
  })

  it('retrouve un texte injecté qui n’a jamais créé de tour', async () => {
    expect(
      await journaliserSaisie(
        { conversationId: 'conv-30', texte: 'mon texte perdu', voie: 'orientation' },
        racine
      )
    ).toBe(true)
    const [entree] = lire()
    expect(entree.texte).toBe('mon texte perdu')
    expect(entree.conversationId).toBe('conv-30')
    expect(entree.voie).toBe('orientation')
    expect(entree.ts).toBeGreaterThan(0)
  })

  it('conserve TOUTES les saisies successives, sans en écraser aucune', async () => {
    const ecritures = [
      journaliserSaisie(
        { conversationId: 'conv-30', texte: 'premier', voie: 'orientation' },
        racine
      ),
      journaliserSaisie(
        { conversationId: 'conv-30', texte: 'deuxieme', voie: 'orientation' },
        racine
      ),
      journaliserSaisie({ conversationId: 'conv-30', texte: 'troisieme', voie: 'message' }, racine)
    ]
    expect(await Promise.all(ecritures)).toEqual([true, true, true])
    // Le symptôme d'origine : deux messages disparus quand le troisième est écrit.
    expect(lire().map((e) => e.texte)).toEqual(['premier', 'deuxieme', 'troisieme'])
  })

  it('distingue la voie empruntée — c’est elle qui explique un texte sans tour', async () => {
    await journaliserSaisie({ conversationId: 'c', texte: 'a', voie: 'message' }, racine)
    await journaliserSaisie({ conversationId: 'c', texte: 'b', voie: 'orientation' }, racine)
    expect(lire().map((e) => e.voie)).toEqual(['message', 'orientation'])
  })

  it('ignore un texte vide — une trace sans contenu n’a rien sauvé', async () => {
    expect(
      await journaliserSaisie({ conversationId: 'c', texte: '   ', voie: 'message' }, racine)
    ).toBe(false)
    expect(existsSync(journalSaisiePath(racine))).toBe(false)
  })

  it('NE LÈVE JAMAIS quand le disque refuse — un envoi ne doit pas échouer à cause du journal', async () => {
    const introuvable = join(racine, 'dossier', 'inexistant')
    await expect(
      journaliserSaisie({ conversationId: 'c', texte: 'texte', voie: 'message' }, introuvable)
    ).resolves.toBe(false)
  })
})

/**
 * RATTACHEMENT AU TOUR — mesure : la saisie porte la conversation mais AUCUN numero de
 * tour, parce qu'elle est ecrite AVANT que le tour existe. Relire « quel texte a produit ce tour »
 * se faisait donc au rapprochement d'horodatages, approximatif par construction.
 */
describe('journal des saisies — rattachement au tour', () => {
  it('ecrit une ligne portant turnId et la relie a la saisie exacte', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'saisie-tour-'))
    try {
      await journaliserSaisie(
        { conversationId: 'c1', texte: 'repare les journaux', voie: 'message' },
        racine
      )
      expect(await rattacherSaisieAuTour('c1', 'tour-1', 'repare les journaux', racine)).toBe(true)

      const lignes = readFileSync(join(racine, 'saisies-utilisateur.jsonl'), 'utf8')
        .trim()
        .split(/\r?\n/)
        .map((l) => JSON.parse(l))
      expect(lignes).toHaveLength(2)
      expect(lignes[1].turnId).toBe('tour-1')
      expect(lignes[1].saisieTs).toBe(lignes[0].ts)

      expect(saisieDuTour('c1', 'tour-1', racine)?.texte).toBe('repare les journaux')
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })

  it('ne rattache RIEN quand aucune saisie ne correspond (pas d alibi)', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'saisie-tour-'))
    try {
      await journaliserSaisie(
        { conversationId: 'c1', texte: 'autre chose', voie: 'message' },
        racine
      )
      expect(await rattacherSaisieAuTour('c1', 'tour-1', 'repare les journaux', racine)).toBe(false)
      expect(saisieDuTour('c1', 'tour-1', racine)).toBeUndefined()
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })

  it('la ligne de rattachement ne pollue PAS la relecture des saisies', async () => {
    const racine = mkdtempSync(join(tmpdir(), 'saisie-tour-'))
    try {
      await journaliserSaisie({ conversationId: 'c1', texte: 'bonjour', voie: 'message' }, racine)
      await rattacherSaisieAuTour('c1', 'tour-1', 'bonjour', racine)
      const saisies = lireSaisies('c1', racine)
      expect(saisies).toHaveLength(1)
      expect(saisies[0]?.texte).toBe('bonjour')
    } finally {
      rmSync(racine, { recursive: true, force: true })
    }
  })

  // Le tour de chat appelle bien ce rattachement : `chat/run-pilot-chat.test.ts`.
})

/**
 * LA 1RE SAISIE D'UN FIL NEUF. L'écran l'écrit AVANT que le fil existe, sous « nouvelle-conversation »
 * (chat-view-envoi-etapes.ts). Mesure du 2026-12-25 dans `saisies-utilisateur.jsonl` : 0 saisie
 * rattachée sur 336 notées ainsi, contre 1 276 sur 1 297 pour les autres. La demande fondatrice
 * manquait donc à `lireSaisies` et à `saisieDuTour` du fil qu'elle a créé.
 */
describe('journal des saisies — 1re saisie d’un fil neuf', () => {
  let racine: string
  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'saisie-fil-neuf-'))
  })
  afterEach(() => {
    rmSync(racine, { recursive: true, force: true })
  })
  const lignes = (): Record<string, unknown>[] =>
    readFileSync(journalSaisiePath(racine), 'utf8')
      .trim()
      .split(/\r?\n/)
      .map((ligne) => JSON.parse(ligne) as Record<string, unknown>)
  const ecrireAvant = (texte: string, ilYAMs: number): void =>
    appendFileSync(
      journalSaisiePath(racine),
      JSON.stringify({
        schema: 'autowin.saisie/v1',
        ts: Date.now() - ilYAMs,
        conversationId: 'nouvelle-conversation',
        texte,
        voie: 'message'
      }) + '\n'
    )

  it('rattache la saisie tapée avant la naissance du fil, et la rend à ce fil', async () => {
    await journaliserSaisie(
      { conversationId: 'nouvelle-conversation', texte: 'scout des malfaçons', voie: 'message' },
      racine
    )
    expect(await rattacherSaisieAuTour('conv-440', 'tour-1', 'scout des malfaçons', racine)).toBe(
      true
    )
    const [saisie, lien] = lignes()
    expect(lien).toMatchObject({
      conversationId: 'conv-440',
      turnId: 'tour-1',
      saisieTs: saisie.ts,
      saisieConversationId: 'nouvelle-conversation'
    })
    expect(saisieDuTour('conv-440', 'tour-1', racine)?.texte).toBe('scout des malfaçons')
    expect(lireSaisies('conv-440', racine)).toEqual([
      expect.objectContaining({
        conversationId: 'conv-440',
        texte: 'scout des malfaçons',
        ts: saisie.ts
      })
    ])
  })

  it('une saisie de fil neuf ne sert qu’un seul fil', async () => {
    await journaliserSaisie(
      { conversationId: 'nouvelle-conversation', texte: 'continue', voie: 'message' },
      racine
    )
    expect(await rattacherSaisieAuTour('conv-440', 'tour-1', 'continue', racine)).toBe(true)
    expect(await rattacherSaisieAuTour('conv-441', 'tour-1', 'continue', racine)).toBe(false)
    expect(lireSaisies('conv-441', racine)).toEqual([])
    expect(lireSaisies('nouvelle-conversation', racine)).toEqual([])
  })

  it('relu à froid, le journal rend toujours la 1re saisie à son fil', async () => {
    ecrireAvant('bonjour', 3_000)
    const [saisie] = lignes()
    appendFileSync(
      journalSaisiePath(racine),
      JSON.stringify({
        schema: 'autowin.saisie-tour/v1',
        ts: Date.now(),
        conversationId: 'conv-440',
        turnId: 'tour-1',
        saisieTs: saisie.ts,
        saisieConversationId: 'nouvelle-conversation'
      }) + '\n'
    )
    expect(lireSaisies('conv-440', racine).map((s) => s.texte)).toEqual(['bonjour'])
    expect(saisieDuTour('conv-440', 'tour-1', racine)?.ts).toBe(saisie.ts)
  })

  // Délais mesurés entre la saisie et le 1er tour de 15 fils neufs : 2,4 s à 276 s.
  it('prend une saisie de fil neuf de 9 min, pas une de 11 min (aucun alibi)', async () => {
    ecrireAvant('ancienne demande', 11 * 60_000)
    expect(await rattacherSaisieAuTour('conv-440', 'tour-1', 'ancienne demande', racine)).toBe(
      false
    )
    ecrireAvant('demande récente', 9 * 60_000)
    expect(await rattacherSaisieAuTour('conv-441', 'tour-1', 'demande récente', racine)).toBe(true)
  })

  it('préfère la saisie écrite sous le fil lui-même', async () => {
    await journaliserSaisie(
      { conversationId: 'nouvelle-conversation', texte: 'relance', voie: 'message' },
      racine
    )
    await journaliserSaisie(
      { conversationId: 'conv-440', texte: 'relance', voie: 'message' },
      racine
    )
    expect(await rattacherSaisieAuTour('conv-440', 'tour-2', 'relance', racine)).toBe(true)
    expect(lignes().at(-1)).not.toHaveProperty('saisieConversationId')
    expect(lireSaisies('nouvelle-conversation', racine)).toHaveLength(1)
  })
})

/**
 * UN MOT DE PASSE TAPÉ DANS LE CHAT N'ARRIVE PAS EN CLAIR DANS LE JOURNAL. Mesure du 2026-12-25 :
 * une saisie du journal porte « mdp: » suivi d'une valeur de 8 caractères (lettres, chiffres,
 * symboles), écrite telle quelle — le journal n'appelait aucun masquage.
 */
describe('journal des saisies — masquage avant écriture', () => {
  let racine: string
  beforeEach(() => {
    racine = mkdtempSync(join(tmpdir(), 'saisie-masquee-'))
  })
  afterEach(() => {
    rmSync(racine, { recursive: true, force: true })
  })

  it('n’écrit jamais le mot de passe, et le tour retrouve quand même sa saisie', async () => {
    const tape = 'connecte-toi au VPN, mdp: Tr0ub4dor&3 merci'
    expect(
      await journaliserSaisie({ conversationId: 'c1', texte: tape, voie: 'message' }, racine)
    ).toBe(true)
    const brut = readFileSync(journalSaisiePath(racine), 'utf8')
    expect(brut).not.toContain('Tr0ub4dor')
    expect(brut).toContain('connecte-toi au VPN, mdp: [REDACTED] merci')
    expect(await rattacherSaisieAuTour('c1', 'tour-1', tape, racine)).toBe(true)
    expect(saisieDuTour('c1', 'tour-1', racine)?.texte).toBe(
      'connecte-toi au VPN, mdp: [REDACTED] merci'
    )
  })

  it('TÉMOIN : un texte qui parle d’un mot de passe sans en donner reste intact', async () => {
    const tape = 'mot de passe oublié, aide-moi à le changer'
    await journaliserSaisie({ conversationId: 'c1', texte: tape, voie: 'message' }, racine)
    expect(lireSaisies('c1', racine).map((s) => s.texte)).toEqual([tape])
  })
})
