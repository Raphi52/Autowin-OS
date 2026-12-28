import { describe, expect, it } from 'vitest'
import {
  avertissementDePublication,
  COMMIT_INTERDIT,
  estUnRefusDePublication,
  PUBLICATION_INTERDITE,
  PublicationARejouer,
  phraseDeLEnvoiRegle,
  phraseDuRefus,
  refusDePublication,
  SUITE_NOUVEL_ESSAI,
  TOUR_DE_FOND,
  TOUR_SUIVANT_ARRETE
} from './echec-publication'

/** Le texte que `git push` rend quand le garde-fou de noms internes refuse (`scripts/separation-avant-push.mjs`). */
const REFUS_DU_GARDE_FOU =
  'Command failed: git push origin 1234abcd:refs/heads/main\n' +
  '  ⛔ Push refuse vers le depot public (origin) : ce qui part porte un nom ou un terme\n' +
  "  d'entreprise (profils de D:\\AutoWinOS\\entreprise/).\n" +
  '    src/x.ts (chemin) — terme\n'

describe('refusDePublication', () => {
  it('un envoi réussi, ou rien à envoyer, n’est pas un refus', () => {
    for (const rendu of [
      { status: 'pushed', branch: 'main', files: 1 },
      { status: 'committed', files: 2 },
      { status: 'skipped', reason: 'no-changes' },
      { status: 'skipped', reason: 'no-remote' },
      { status: 'skipped', reason: 'unattributed' },
      { status: 'skipped', reason: 'brain-sans-depot' },
      { status: 'skipped', reason: 'recovery-baseline-missing' },
      undefined,
      null,
      'failed'
    ]) {
      expect(refusDePublication(rendu)).toBeUndefined()
    }
  })

  it('le garde-fou de noms internes : dit la nature du refus et quoi faire, sans chemin interne', () => {
    const refus = refusDePublication({ status: 'failed', error: REFUS_DU_GARDE_FOU })
    expect(refus?.titre).toBe('Envoi refusé')
    const phrase = phraseDuRefus(refus!)
    expect(phrase).toContain("élément réservé à l'entreprise")
    expect(phrase).toContain('/git')
    expect(phrase).not.toContain('profils de')
    expect(phrase).not.toContain('D:\\')
    expect(phrase).not.toContain('Command failed')
  })

  it('ne propose jamais de réécrire l’historique : le retrait passe par un commit, la réécriture demande l’accord', () => {
    const nomInterne = refusDePublication({ status: 'failed', error: REFUS_DU_GARDE_FOU })
    const secret = refusDePublication({
      status: 'skipped',
      reason: 'secret-detected',
      detail: 'clé API'
    })
    for (const refus of [nomInterne, secret]) {
      expect(refus?.action).not.toMatch(/refais le commit/i)
      expect(refus?.action).toContain('accord')
    }
  })

  it('node introuvable : dit que le contrôle ne peut pas tourner et quoi installer', () => {
    const refus = refusDePublication({
      status: 'failed',
      error:
        'Command failed: git push origin x\n  ⛔ Push refusé vers le dépôt public (origin) : node est introuvable, la recherche des\n'
    })
    const phrase = phraseDuRefus(refus!)
    expect(phrase).toContain('node est introuvable')
    expect(phrase).toContain('Installe Node')
  })

  it('chaque motif de refus connu a sa raison et son action', () => {
    const motifs = [
      'protected-branch',
      'invalid-publication-range',
      'concurrent-commits',
      'tests-rouges',
      'typage-rouge'
    ]
    for (const reason of motifs) {
      const refus = refusDePublication({ status: 'skipped', reason })
      expect(refus?.titre).toBe('Envoi refusé')
      expect(refus?.raison.length).toBeGreaterThan(10)
      expect(refus?.action).toContain('/git')
    }
  })

  it('des tests rouges : le test est nommé, et la réparation dite seulement si elle part', () => {
    const projet = {
      status: 'skipped',
      reason: 'tests-rouges',
      obstacles: { testsEnEchec: ['src/a.test.ts'] }
    }
    const repare = phraseDuRefus(refusDePublication(projet, { reparation: true })!)
    expect(repare).toContain('src/a.test.ts')
    expect(repare).toContain('rien à faire de ton côté')
    expect(repare).not.toContain('/git')
    const aLaMain = phraseDuRefus(refusDePublication(projet, { reparation: false })!)
    expect(aLaMain).toContain('src/a.test.ts')
    expect(aLaMain).toContain('/git')
    expect(aLaMain).not.toContain('rien à faire')
  })

  it('des tests coupés avant la fin ne se disent pas rouges', () => {
    const detail =
      'Tests non vérifiés : tests coupés par le temps, aucun test en échec (vitest related)'
    const projet = { status: 'skipped', reason: 'controle-indisponible', detail }
    const phrase = phraseDuRefus(refusDePublication(projet, { reparation: true })!)
    expect(phrase).toContain('coupés par le temps')
    expect(phrase).not.toMatch(/sont rouges|Corrige les tests/u)
    expect(phrase).toContain('rien à faire de ton côté')
  })

  it('une réparation retenue par un redémarrage le dit', () => {
    const projet = { status: 'skipped', reason: 'tests-rouges' }
    const dit = (apresRedemarrage: boolean): string =>
      phraseDuRefus(refusDePublication(projet, { reparation: true, apresRedemarrage })!)
    expect(dit(true)).toContain('après son redémarrage')
    expect(dit(false)).not.toContain('redémarrage')
    expect(dit(false)).toContain('pas encore envoyé')
  })

  it('un envoi réparé ne se dit que sur preuve', () => {
    const pousse = { status: 'pushed', branch: 'main', mode: 'direct' }
    expect(phraseDeLEnvoiRegle(pousse, false)).toContain('en ligne, sur main')
    expect(phraseDeLEnvoiRegle({ status: 'committed' }, true)).toContain('entré dans main')
    expect(phraseDeLEnvoiRegle(undefined, true)).toContain('rien à envoyer')
    // Hors copie, l'absence de compte rendu ne prouve rien.
    expect(phraseDeLEnvoiRegle(undefined, false)).toBeUndefined()
    expect(phraseDeLEnvoiRegle({ status: 'skipped', reason: 'x' }, true)).toBeUndefined()
  })

  it('un typage rouge : la première erreur est nommée, le nombre des autres aussi', () => {
    const phrase = phraseDuRefus(
      refusDePublication({
        status: 'skipped',
        reason: 'typage-rouge',
        obstacles: { erreursDeTypage: ['src/a.ts: TS1: un', 'src/b.ts: TS2: deux'] }
      })!
    )
    expect(phrase).toContain('src/a.ts: TS1: un')
    expect(phrase).toContain('1 autre')
  })

  it('un secret : nomme sa nature (le motif), jamais la valeur', () => {
    const refus = refusDePublication({
      status: 'skipped',
      reason: 'secret-detected',
      detail: 'clé privée'
    })
    expect(phraseDuRefus(refus!)).toContain('clé privée')
  })

  it('une erreur inconnue est nommée par sa première ligne utile, sans la ligne de commande git', () => {
    const refus = refusDePublication({
      status: 'failed',
      error:
        'Command failed: git push origin abc:refs/heads/main\nfatal: unable to access the remote'
    })
    expect(refus?.titre).toBe('Envoi échoué')
    const phrase = phraseDuRefus(refus!)
    expect(phrase).toContain('fatal: unable to access the remote')
    expect(phrase).not.toContain('Command failed')
  })

  /*
   * Le ⛔ ne dit qu'une chose : l'app a tout essayé. Vécu le 25/12/2026 : il s'affichait aussi quand elle
   * s'en occupait, ou quand l'utilisateur avait lui-même demandé de ne rien publier.
   */
  it.each([
    [{ status: 'failed', error: 'réseau coupé' }, { reparation: true }, '🔧 Envoi en réparation'],
    [{ status: 'failed', error: 'réseau coupé' }, { renvoi: true }, '⏳ Envoi en attente'],
    [
      {
        status: 'skipped',
        reason: 'controle-indisponible',
        detail: 'npm absent' + SUITE_NOUVEL_ESSAI
      },
      {},
      '⏳ Envoi en attente : npm absent.'
    ],
    [
      { status: 'skipped', reason: 'publication-interdite', detail: TOUR_SUIVANT_ARRETE },
      {},
      '⏳ Envoi en attente'
    ],
    ...[PUBLICATION_INTERDITE, COMMIT_INTERDIT, TOUR_DE_FOND].map(
      (detail) =>
        [
          { status: 'skipped', reason: 'publication-interdite', detail },
          { reparation: true },
          'ℹ️ Rien n’est envoyé'
        ] as const
    ),
    [{ status: 'failed', error: 'réseau coupé' }, {}, '⛔ Envoi échoué']
  ] as const)('%j avec %j → « %s »', (resultat, options, debut) => {
    const phrase = phraseDuRefus(refusDePublication(resultat, options)!)
    expect(phrase.startsWith(debut)).toBe(true)
    // Une phrase qui rassure ne renvoie jamais vers un geste à faire.
    if (!debut.startsWith('⛔')) expect(phrase).not.toContain('/git')
    // Le Board ne marque « envoi refusé » que sur un vrai échec.
    expect(estUnRefusDePublication(phrase)).toBe(debut.startsWith('⛔'))
  })

  it('une raison déjà ponctuée ne double pas le point de la phrase', () => {
    const phrase = (raison: string): string =>
      phraseDuRefus({ titre: 'Envoi refusé', raison, action: 'Le travail reste en local.' })
    expect(phrase('Aucun test n’a été joué.')).toBe(
      '⛔ Envoi refusé : Aucun test n’a été joué. Le travail reste en local.'
    )
    expect(phrase('tests absents')).toBe(phrase('tests absents.'))
  })

  it('une erreur très longue est coupée : le panneau et le fil restent lisibles', () => {
    const refus = refusDePublication({ status: 'failed', error: 'x'.repeat(5000) })
    expect(refus?.raison.length).toBeLessThanOrEqual(240)
  })
})

describe('PublicationARejouer', () => {
  it('garde le compte rendu de la publication : le fil peut dire pourquoi elle a échoué', () => {
    const erreur = new PublicationARejouer({ status: 'failed', error: 'x' })
    expect(erreur).toBeInstanceOf(Error)
    expect(erreur.project).toEqual({ status: 'failed', error: 'x' })
    expect(erreur.message).toContain('Publication projet distante a rejouer')
  })
})

describe('porte d’un fil en copie (tour de chat)', () => {
  it('une porte qui refuse (conflit ou base absente) : une raison et une action avec /git', () => {
    const refus = refusDePublication({
      status: 'skipped',
      reason: 'porte-refusee',
      detail: 'Publication refusée : conflit avec la base sur a.ts.'
    })
    expect(refus?.titre).toBe('Envoi refusé')
    expect(refus?.raison).toContain('conflit avec la base')
    // L'app lance elle-même le tour qui règle la cause (`reparation-du-refus.ts`) : la phrase le dit,
    // et ne renvoie à /git qu'en dernier recours. Vécu le 2026-11-19 (conv-2032) : « relance /git »
    // lu trois fois de suite, alors que la réparation était l'affaire d'Autowin.
    expect(refus?.action).toMatch(/^Autowin lance lui-même/u)
    expect(refus?.action).toContain('/git')
    // Un fichier modifié à part dans le dossier partagé est aussi un refus de la porte : la raison le nomme.
    expect(refus?.raison).toContain('dossier partagé')
    expect(phraseDuRefus(refus!)).not.toContain('a.ts')
  })

  /*
   * Mesuré le 2026-12-16 : quatre causes possibles listées entre parenthèses, aucun fichier nommé, et
   * « Autowin lance lui-même un tour » affiché alors qu'aucun tour ne partait plus.
   */
  it('nomme le fichier qui bloque, et ne promet un tour que s’il part', () => {
    const refus = {
      status: 'skipped',
      reason: 'porte-refusee',
      obstacles: { nonCommites: ['src/main/git/git-apres-fil.ts'] }
    }
    const promis = refusDePublication(refus, { reparation: true })
    expect(promis?.raison).toBe(
      'src/main/git/git-apres-fil.ts est modifié mais pas commité dans le dossier partagé'
    )
    expect(promis?.action).toMatch(/Autowin règle la cause puis refait l’envoi/u)
    const dernier = refusDePublication(refus, { reparation: false })
    expect(dernier?.raison).toBe(promis?.raison)
    expect(dernier?.action).not.toMatch(/lance lui-même/u)
    expect(dernier?.action).toContain('dès que ce fichier sera commité')
  })

  it('conflit et fichiers non commités : les deux se lisent, une longue liste s’arrête à trois', () => {
    const refus = refusDePublication(
      {
        status: 'skipped',
        reason: 'porte-refusee',
        obstacles: { conflits: ['a.ts'], nonCommites: ['b.ts', 'c.ts', 'd.ts', 'e.ts', 'f.ts'] }
      },
      { reparation: false }
    )
    expect(refus?.raison).toBe(
      'main a changé les mêmes lignes que ce fil dans a.ts ; b.ts, c.ts, d.ts et 2 autres sont modifiés mais pas commités dans le dossier partagé'
    )
    expect(refus?.action).toContain('/git')
  })

  it('une porte qui attend (fichier non commité ailleurs) n’est pas un refus', () => {
    expect(
      refusDePublication({ status: 'skipped', reason: 'porte-en-attente', detail: 'a.ts' })
    ).toBeUndefined()
  })
})

// fix-ok: cause mesurée — un refus de rejeu ordinaire (distant qui refuse le push, PR impossible) doit garder son repli sur la branche dédiée (choix d'enchaînement générique, deux tests de run-autoclose.test.ts) : il n'a donc pas de phrase de refus ici, seul le contrôle des noms en a une.
describe('refus du contrôle des noms sur un commit de fin de run, avertissements', () => {
  it('un commit de fin de run refusé par le contrôle des noms est un refus, sans le terme ni le chemin', () => {
    const refus = refusDePublication({
      status: 'skipped',
      reason: 'separation-entreprise',
      detail: 'commit'
    })
    expect(refus?.titre).toBe('Envoi refusé')
    const phrase = phraseDuRefus(refus!)
    expect(phrase).toContain('élément réservé')
    expect(phrase).toContain('/git')
    // Le détail ne dit que le genre de refus : un terme ou un chemin injecté n'entre jamais dans la phrase.
    const fuite = refusDePublication({
      status: 'skipped',
      reason: 'separation-entreprise',
      detail: 'zorglub-fictif dans src/x.ts'
    })
    expect(phraseDuRefus(fuite!)).not.toContain('zorglub-fictif')
    expect(phraseDuRefus(fuite!)).not.toContain('src/x.ts')
  })

  it('le texte d’un refus se reconnaît à son préfixe, un avertissement non', () => {
    const refus = refusDePublication({ status: 'skipped', reason: 'tests-rouges' })!
    expect(estUnRefusDePublication(phraseDuRefus(refus))).toBe(true)
    expect(estUnRefusDePublication('Bonjour, on continue.')).toBe(false)
    const avertissement = avertissementDePublication({
      status: 'pushed',
      branch: 'travail',
      files: 1,
      rejoue: { distantAvant: 'a', sha: 'b', brancheLocaleRattachee: true, controleNonFait: true }
    })
    expect(estUnRefusDePublication(avertissement ?? '')).toBe(false)
  })

  it('un envoi parti avec un contrôle non fait ou une branche locale non rattachée est un avertissement, pas un refus', () => {
    const controleNonFait = {
      status: 'pushed',
      branch: 'travail',
      files: 1,
      rejoue: { distantAvant: 'a', sha: 'b', brancheLocaleRattachee: true, controleNonFait: true }
    }
    expect(refusDePublication(controleNonFait)).toBeUndefined()
    expect(avertissementDePublication(controleNonFait)).toContain('mal formé')

    const rattachementRefuse = {
      status: 'pushed',
      branch: 'travail',
      files: 1,
      rejoue: {
        distantAvant: 'a',
        sha: 'b',
        brancheLocaleRattachee: false,
        rattachementRefuse: true
      }
    }
    expect(refusDePublication(rattachementRefuse)).toBeUndefined()
    expect(avertissementDePublication(rattachementRefuse)).toContain('/git')
  })

  it('un envoi sans réserve n’a pas d’avertissement', () => {
    expect(
      avertissementDePublication({
        status: 'pushed',
        branch: 'travail',
        files: 1,
        rejoue: { distantAvant: 'a', sha: 'b', brancheLocaleRattachee: true }
      })
    ).toBeUndefined()
  })
})
