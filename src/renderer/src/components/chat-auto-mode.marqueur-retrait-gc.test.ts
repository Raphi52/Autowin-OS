import { describe, expect, it } from 'vitest'
import { MARQUEUR_RETRAIT_GC, marquerRetraitGc } from '../../../shared/marqueur-retrait-gc'
import { deciderRelanceAuto, suiteAttendUneDonneeUtilisateur } from './chat-auto-mode'
import type { Msg } from './chat-view-types'

/*
 * LE MODE AUTO LIT LE MARQUEUR QUE LE `/gc` POSE SUR SES RETRAITS (src/shared/marqueur-retrait-gc.ts).
 *
 * Cinq relectures de suite ont chacune trouvé un mot que le `/gc` écrit lui-même et que la liste de
 * mots de la règle ignorait ; la cinquième (note 86) : « dort » (rubrique « ## Dort »), `docker rm`,
 * « listés ». Le `/gc` pose désormais `[gc:retrait]` sur toute suite qui supprime, vide ou met à la
 * corbeille (skills/gc/SKILL.md, « Le marqueur de retrait »), et toute suite qui le porte attend
 * l'utilisateur, quels que soient ses mots.
 */
const M = MARQUEUR_RETRAIT_GC
const humain = { role: 'user', content: '/gc passe quotidienne' } as Msg
const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}
const reponse = (texte: string): Msg =>
  ({ role: 'assistant', content: texte, parts: [{ kind: 'text', text: texte }] }) as unknown as Msg
const decider = (texte: string): ReturnType<typeof deciderRelanceAuto> =>
  deciderRelanceAuto({ ...base, fil: [humain, reponse(texte)] })
const parLaLigneDeSuite = (suite: string): ReturnType<typeof deciderRelanceAuto> =>
  decider(`Bilan.\n\nAUTOWIN_PROMPT_V1: [85] ${suite}`)
const parLaRecommandation = (suite: string): ReturnType<typeof deciderRelanceAuto> =>
  decider(`Bilan.\n\n👉 Recommandé : ${suite}`)

describe('mode auto — une suite marquée par le /gc attend toujours l’utilisateur', () => {
  it.each([
    // Les cinq phrases de la cinquième relecture, telles que le /gc les marque :
    `${M} Retire tout ce qui dort (3 conteneurs, 12 Go)`,
    `${M} Supprime les conteneurs Docker qui dorment`,
    `${M} Supprime les volumes Docker endormis`,
    `${M} Lance docker rm sur les conteneurs inutiles`,
    `${M} Supprime les 15 éléments listés`,
    // Des retraits dont aucun mot ne dit l'objet : seul le marqueur les reconnaît.
    `${M} Vire les 15`,
    `${M} Supprime-les`,
    `${M} Désinstalle Rust et Playwright`,
    // La commande d'un dormant, recopiée telle que scripts/gc-caches-outils.mjs la rend :
    `Lance ${marquerRetraitGc('docker rm banc-grafana')}`,
    marquerRetraitGc('rustup self uninstall'),
    // Le marqueur en fin de phrase, en code, en gras, échappé, en capitales :
    `Vire les 15 ${M}`,
    `\`${M}\` Vire les 15`,
    `**${M}** Vire les 15`,
    `\\[gc:retrait\\] Vire les 15`,
    '[GC:RETRAIT] Vire les 15'
  ])('%s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(true)
    expect(parLaLigneDeSuite(suite)).not.toMatchObject({ action: 'envoyer' })
    expect(parLaRecommandation(suite)).not.toMatchObject({ action: 'envoyer' })
  })

  // Sixième relecture (note 84) : le mode auto choisit seul l'option d'une question à choix ; une option
  // marquée y partait, recommandée comme cochée en choix multiple.
  const avecQuestion = (
    options: unknown[],
    choixMultiple = false,
    question = 'Que fais-tu des dormants ?'
  ): Msg =>
    ({
      role: 'assistant',
      content: 'Bilan.',
      parts: [
        { kind: 'text', text: 'Bilan.' },
        {
          kind: 'action',
          name: 'ask',
          ok: true,
          data: {
            question,
            options,
            ...(choixMultiple && { choixMultiple })
          }
        }
      ]
    }) as unknown as Msg
  const parLaQuestion = (
    options: unknown[],
    choixMultiple = false,
    question?: string
  ): ReturnType<typeof deciderRelanceAuto> =>
    deciderRelanceAuto({ ...base, fil: [humain, avecQuestion(options, choixMultiple, question)] })

  it.each([`${M} Désinstalle Rust (2 Go)`, `${M} Retire tout ce qui dort (3 conteneurs, 12 Go)`])(
    'une option recommandée marquée ne part pas seule : %s',
    (libelle) => {
      expect(
        parLaQuestion([{ libelle, recommande: true }, { libelle: 'Garde tout' }])
      ).not.toMatchObject({ action: 'envoyer' })
    }
  )

  it('en choix multiple, une option marquée n’est jamais cochée seule', () => {
    const decision = parLaQuestion(
      [{ libelle: `${M} Désinstalle Rust (2 Go)` }, { libelle: 'Relis le bilan du /gc' }],
      true
    )
    expect(decision.action === 'envoyer' ? decision.texte : '').not.toContain('Désinstalle Rust')
  })

  // Septième relecture (note 86) : une option affiche son libellé et envoie son texte d'envoi quand elle
  // en a un (`promptDeLOption`). Le marqueur posé sur le bouton, ou sur la question, n'était pas lu.
  it.each([
    'Lance rustup self uninstall',
    'Oui, désinstalle Rust',
    'Retire les 3 conteneurs qui dorment'
  ])('un libellé marqué ne part pas seul par son texte d’envoi : %s', (envoi) => {
    expect(
      parLaQuestion([
        { libelle: `${M} Désinstalle Rust (2 Go)`, envoi, recommande: true },
        { libelle: 'Garde tout' }
      ])
    ).not.toMatchObject({ action: 'envoyer' })
  })

  it('en choix multiple, un libellé marqué n’est pas coché par son texte d’envoi', () => {
    const decision = parLaQuestion(
      [
        { libelle: `${M} Rust (2 Go)`, envoi: 'rustup self uninstall' },
        { libelle: `${M} banc-grafana (4 Go)`, envoi: 'docker rm banc-grafana' },
        { libelle: 'Relis le bilan du /gc' }
      ],
      true
    )
    expect(decision).toMatchObject({ action: 'envoyer' })
    const texte = decision.action === 'envoyer' ? decision.texte : ''
    expect(texte).toContain('Relis le bilan du /gc')
    expect(texte).not.toContain('rustup')
    expect(texte).not.toContain('docker rm')
  })

  it.each([
    [{ libelle: 'Oui', consequence: `${M} retire les 3 scripts`, recommande: true }],
    [{ libelle: 'Oui', detail: { fait: `${M} retire les 3 scripts` }, recommande: true }]
  ])('une option dont la conséquence ou le détail est marqué ne part pas seule', (option) => {
    expect(parLaQuestion([option, { libelle: 'Non' }])).not.toMatchObject({ action: 'envoyer' })
  })

  it.each(['Oui', 'Oui, retire-les'])(
    'une question marquée ne se répond pas seule, même par une option sans marqueur : %s',
    (libelle) => {
      expect(
        parLaQuestion(
          [{ libelle, recommande: true }, { libelle: 'Non' }],
          false,
          `${M} Retirer les 3 scripts inutilisés ?`
        )
      ).not.toMatchObject({ action: 'envoyer' })
    }
  )

  it('jumeau : une option ordinaire avec un texte d’envoi part toujours seule', () => {
    expect(
      parLaQuestion([
        {
          libelle: 'Relis le bilan',
          envoi: 'Relis le bilan du /gc et résume-le',
          recommande: true
        },
        { libelle: 'Garde tout' }
      ])
    ).toMatchObject({
      action: 'envoyer',
      texte: expect.stringMatching(/^Relis le bilan du \/gc et résume-le/)
    })
  })

  it('jumeau : une option ordinaire recommandée part toujours seule', () => {
    expect(
      parLaQuestion([
        { libelle: 'Relis le bilan du /gc', recommande: true },
        { libelle: 'Garde tout' }
      ])
    ).toMatchObject({ action: 'envoyer' })
  })

  it('une suite marquée ne part pas avec la première, en suite secondaire', () => {
    const decision = decider(
      `Bilan.\n\nAUTOWIN_PROMPT_V1: [90] Relis le bilan du /gc\nAUTOWIN_PROMPT_V1: [70] ${M} Vire les 15`
    )
    expect(decision).toMatchObject({ action: 'envoyer' })
    expect(decision.action === 'envoyer' ? decision.texte : '').not.toContain('Vire les 15')
  })
})

describe('mode auto — une suite ordinaire, sans marqueur, part toujours seule', () => {
  it.each([
    'Lance les tests de scripts/gc-caches-outils.mjs',
    'Relis le bilan du /gc et dis-moi ce qui dort',
    'Corrige la rubrique « Dort » du bilan du /gc',
    // Suite réelle de l'historique (mesure du 10/12/2026), arrêtée à tort tant que « dort » et
    // `docker rm` étaient des mots de la règle : elle parle de la règle, elle ne retire rien.
    'Dans le fil conv-2433, ajoute « dort » et docker rm à la protection du mode auto (objections de la 5e relecture), puis fais relire et publie.'
  ])('%s', (suite) => {
    expect(suiteAttendUneDonneeUtilisateur(suite)).toBe(false)
    expect(parLaLigneDeSuite(suite)).toMatchObject({ action: 'envoyer' })
  })
})
