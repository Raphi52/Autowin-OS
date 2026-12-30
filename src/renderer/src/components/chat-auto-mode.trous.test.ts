import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Msg } from './chat-view-types'
import {
  DUREE_MAX_SONDAGE_FICHIER,
  MAX_RELANCES_DIFFEREES,
  PROMPT_NOUVELLE_CIBLE,
  SEUILS_CHAINE_DEFAUT,
  ancrerSurLaDemande,
  attenteFichierAReprendre,
  deciderRelanceAuto,
  derniereDemandeHumaine,
  echeanceSuiteDifferee,
  fichierAttenduSuiteDifferee,
  filAttenduSuiteDifferee,
  lectureDeLaDemande,
  lignesDeRubrique,
  lireCiblesScout,
  lireSeuilsChaine,
  toursAutoDAffilee
} from './chat-auto-mode'

const agent = (t: string): Msg =>
  ({ role: 'assistant', content: t, parts: [{ kind: 'text', text: t }] }) as unknown as Msg
const humain = (t: string, ts?: number): Msg =>
  ({ role: 'user', content: t, ...(ts === undefined ? {} : { ts }) }) as Msg
const question = (...options: string[]): Msg =>
  ({
    role: 'assistant',
    content: 'Lequel ?',
    parts: [
      {
        kind: 'action',
        name: 'ask',
        ok: true,
        data: { kind: 'choices', question: 'Lequel ?', options }
      }
    ]
  }) as unknown as Msg

const base = {
  actif: true,
  occupe: false,
  dernierTourTraite: null,
  dernierPromptEnvoye: null,
  brouillonPresent: false
}
const MIN = 60_000

describe('la demande qui ancre la chaîne', () => {
  it('garde 240 caractères entiers et coupe le 241e, sauf longueur demandée', () => {
    expect(derniereDemandeHumaine([humain('x'.repeat(240))])).toBe('x'.repeat(240))
    expect(derniereDemandeHumaine([humain('x'.repeat(241))])).toBe(`${'x'.repeat(240)}…`)
    expect(lectureDeLaDemande([humain('x'.repeat(300))], 0, 300)).toEqual({
      genre: 'demande',
      texte: 'x'.repeat(300)
    })
  })

  it('résout un choix par numéro même quand la question est le tout premier message', () => {
    const fil = [question('Garder le bleu', 'Passer au vert'), humain('2')]
    expect(derniereDemandeHumaine(fil)).toBe('Passer au vert')
    expect(lectureDeLaDemande(fil, 1)).toEqual({ genre: 'demande', texte: 'Passer au vert' })
  })

  it('un numéro sans question, ou hors des options, ne vaut pas une demande', () => {
    expect(derniereDemandeHumaine([humain('2')])).toBeNull()
    expect(
      derniereDemandeHumaine([humain('Répare le menu'), question('Bleu', 'Vert'), humain('3')])
    ).toBe('Répare le menu')
  })

  it('un message sans texte est ignoré, la demande précédente reste l’ancre', () => {
    const vide = { role: 'user' } as unknown as Msg
    expect(derniereDemandeHumaine([humain('Répare le menu'), vide])).toBe('Répare le menu')
    expect(lectureDeLaDemande([vide], 0)).toBeNull()
  })

  it('compte les tours automatiques jusqu’au tout premier message du fil', () => {
    const auto = humain(ancrerSurLaDemande('Étape', 'Répare le menu'))
    expect(toursAutoDAffilee([auto, agent('fait'), auto])).toBe(2)
    expect(toursAutoDAffilee([auto, humain('stop'), auto])).toBe(1)
    expect(toursAutoDAffilee([{ role: 'user' } as unknown as Msg, auto])).toBe(1)
  })
})

describe('réglages et rubriques', () => {
  it('un réglage abîmé rend les seuils habituels', () => {
    expect(lireSeuilsChaine('{abîmé')).toEqual(SEUILS_CHAINE_DEFAUT)
    expect(lireSeuilsChaine('"texte"')).toEqual(SEUILS_CHAINE_DEFAUT)
  })

  it('sans précision, « Recommandé » reste dans « Reste à faire » ; en lecture exacte il la ferme', () => {
    const texte = '⏳ Reste à faire : rien\n👉 Recommandé : relire'
    expect(lignesDeRubrique(texte, 'Reste à faire')).toEqual(['rien', '👉 Recommandé : relire'])
    expect(lignesDeRubrique(texte, 'Reste à faire', 'exacte')).toEqual(['rien'])
  })

  it('une ligne CIBLES faite de séparateurs ne donne aucune cible', () => {
    expect(lireCiblesScout('CIBLES: , ;')).toEqual({ statut: 'aucune-cible' })
    expect(lireCiblesScout('CIBLES: menu, , bouton')).toEqual({
      statut: 'cibles',
      cibles: ['menu', 'bouton']
    })
    expect(lireCiblesScout(undefined as unknown as string)).toEqual({ statut: 'absente' })
  })
})

describe('l’heure d’une suite différée', () => {
  const a = (h: number, m = 0): number => new Date(2026, 9, 5, h, m).getTime()
  const demain = (h: number): number => new Date(2026, 9, 6, h).getTime()

  it('une heure égale à maintenant vise demain, la minute d’après vise aujourd’hui', () => {
    expect(echeanceSuiteDifferee('relance à 14:00', null, a(14))).toBe(demain(14))
    expect(echeanceSuiteDifferee('relance à 14:05', null, a(14))).toBe(a(14, 5))
  })

  it('« ce soir » vise 19 h, et revient voir au quart d’heure s’il est déjà 19 h', () => {
    expect(echeanceSuiteDifferee('relance ce soir', null, a(18))).toBe(a(19))
    expect(echeanceSuiteDifferee('relance ce soir', null, a(19))).toBe(a(19, 15))
  })

  it('« demain » vise 8 h ; les durées écrites se comptent en minutes ou en heures', () => {
    expect(echeanceSuiteDifferee('relance demain', null, a(10))).toBe(demain(8))
    expect(echeanceSuiteDifferee('dans 20 min', null, a(10))).toBe(a(10, 20))
    expect(echeanceSuiteDifferee('dans quelques minutes', null, a(10))).toBe(a(10, 10))
    expect(echeanceSuiteDifferee('dans quelques heures', null, a(10))).toBe(a(12))
  })

  it('la recommandation complète la suite, et son absence n’ajoute aucune condition', () => {
    expect(echeanceSuiteDifferee('relance', 'dans 2 h', a(10))).toBe(a(12))
    expect(fichierAttenduSuiteDifferee('relis', 'quand fin.txt existe')).toBe('fin.txt')
    expect(fichierAttenduSuiteDifferee('quand fin.txt', null)).toBeNull()
    expect(filAttenduSuiteDifferee('relis', 'quand conv-12 est terminé')).toBe('conv-12')
    expect(filAttenduSuiteDifferee('quand conv-12 est', null)).toBeNull()
  })
})

describe('décider la relance', () => {
  const ATTENTE = 'Quand D:/nuit/fin.txt existe, compare les notes'
  const suite = (prompt: string): Msg =>
    agent(
      `✅ Fait\n- étape faite\n⏳ Reste à faire\n- comparer\n👉 Recommandé\n- comparer\n\nAUTOWIN_PROMPT_V1: ${prompt}`
    )
  const maintenant = new Date(2026, 9, 5, 12).getTime()

  it('une attente de fichier de 48 h pile est reprise, une milliseconde de plus ne l’est pas', () => {
    const reprendre = (ts: number): unknown =>
      attenteFichierAReprendre({
        actif: true,
        occupe: false,
        brouillonPresent: false,
        maintenant,
        fil: [humain('Lance la nuit', ts), suite(ATTENTE)]
      })
    expect(reprendre(maintenant - DUREE_MAX_SONDAGE_FICHIER)).toMatchObject({
      action: 'programmer',
      fichier: 'D:/nuit/fin.txt'
    })
    expect(reprendre(maintenant - DUREE_MAX_SONDAGE_FICHIER - 1)).toBeNull()
  })

  describe('à l’horloge du poste', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      vi.setSystemTime(maintenant)
    })
    afterEach(() => vi.useRealTimers())

    it('sans heure fournie, l’âge et l’échéance se mesurent maintenant', () => {
      const fil = [humain('Lance la nuit', maintenant - MIN), suite(ATTENTE)]
      expect(
        attenteFichierAReprendre({ actif: true, occupe: false, brouillonPresent: false, fil })
      ).toMatchObject({ echeance: maintenant + 5 * MIN })
    })
  })

  it('une attente se répète jusqu’à son plafond, puis s’arrête', () => {
    const decider = (relancesDifferees?: number): unknown =>
      deciderRelanceAuto({
        ...base,
        maintenant,
        fil: [humain('Lance la nuit'), suite(ATTENTE)],
        ...(relancesDifferees === undefined ? {} : { relancesDifferees })
      })
    expect(decider()).toMatchObject({ action: 'programmer' })
    expect(decider(MAX_RELANCES_DIFFEREES - 1)).toMatchObject({ action: 'programmer' })
    expect(decider(MAX_RELANCES_DIFFEREES)).toMatchObject({
      action: 'arreter',
      raison: 'suite-differee'
    })
  })

  it('le nombre de tours connu de la vue compte, et son absence vaut zéro', () => {
    const fil = [humain('Répare le menu'), suite('Lance le test suivant sur src/main')]
    const seuilsChaine = { quotaHebdoPct: 100, toursAutoMax: 1 }
    expect(deciderRelanceAuto({ ...base, fil, seuilsChaine })).toMatchObject({ action: 'envoyer' })
    expect(deciderRelanceAuto({ ...base, fil, seuilsChaine, toursAutoDAffilee: 1 })).toMatchObject({
      action: 'arreter'
    })
  })

  it('une recherche de cibles n’envoie qu’un relevé, puis attend', () => {
    const fini = '✅ Fait : rien\n⏳ Reste à faire : rien'
    const decider = (fil: Msg[], dernierPromptEnvoye: string | null = null): unknown =>
      deciderRelanceAuto({ ...base, fil, dernierPromptEnvoye, proposerNouvelleCible: true })
    const demande = humain('Répare le menu')
    expect(decider([demande, agent(fini)])).toMatchObject({
      action: 'envoyer',
      texte: PROMPT_NOUVELLE_CIBLE
    })
    const chaine = [demande, agent(fini), humain(PROMPT_NOUVELLE_CIBLE), agent(`${fini} `)]
    expect(decider(chaine)).toEqual({ action: 'attendre', raison: 'chaine-finie' })
    expect(decider([demande, agent(fini)], PROMPT_NOUVELLE_CIBLE)).toEqual({
      action: 'attendre',
      raison: 'chaine-finie'
    })
  })

  it('une question restée ouverte au premier message arrête la chaîne', () => {
    const fil = [question('Bleu', 'Vert'), humain('go'), suite('Lance le test suivant')]
    expect(deciderRelanceAuto({ ...base, fil })).toMatchObject({
      action: 'arreter',
      raison: 'suite-attend-utilisateur'
    })
  })
})
