// État d'UNE itération de la boucle de AgentPilot.chat(), partagé entre l'envoi au modèle, la
// lecture de la réponse, l'exécution des `<cmd>` et les relances. Sorti tel quel de chat()
// (lot 4) : ces modules le lisent et l'écrivent sous `iter.<nom>`.
import type { EtatDuTour } from './etat-du-tour'
import type { PilotEventVariant, RecoveredPilotProviderCall } from './evenements'

export interface IterationDuTour {
  i: number
  /** Appel déjà payé, repris à cette itération après un redémarrage. */
  recoveredHere: RecoveredPilotProviderCall | undefined
  successfulStreamedPrefix: string
  successfulAttempt: number
  /**
   * LES FLUX DE TEXTE QUE CETTE ITERATION A AFFICHES — pour pouvoir REMPLACER sa reponse (D2).
   *
   * Mesure du 2026-10-11 (tours reels) : une relance qui fait REFAIRE la reponse
   * (« conclusion absente », « chiffre non verifie ») laissait l'ancienne affichee et la nouvelle
   * s'y ajoutait — la premiere phrase deux fois, puis deux blocs « ✅ Fait ». Le moteur ne rendait
   * pourtant qu'UNE reponse : le doublon naissait dans le fil, qui assemble les flux diffuses.
   * Le fil efface un flux par son identifiant EXACT (`reduceChatTurn`, `stream-reset`), et une
   * iteration ecrit sous plusieurs : le direct, `:remainder`, `:sans-bloc`, `:ordered:N`, le
   * repli `fallback:<i>`. On les note donc a l'emission, au lieu d'en deviner la liste.
   */
  fluxAffichesCetteIteration: Set<string>
  /** Ce qui est affiche hors du flux direct, dans l'ordre (`afficher`). */
  texteHorsDirect: string
  /** Affiche un texte que le direct n'a pas montre, sous son propre flux. */
  afficher: (suffixe: string, texte: string) => void
  /** Retire le flux direct ENTIER : son texte va etre republie autrement. */
  retirerLeDirect: () => void
  /** La reponse affichee : le direct depuis le dernier geste de l'appel, puis le reste. */
  reponseAffichee: () => string
  /**
   * Reecrit la reponse affichee sans rappeler le modele. Le recit d'avant le dernier geste ne bouge
   * pas, et rien ne se replie dans le fil : c'est la meme reponse, reparee.
   */
  corrigerSurPlace: (corriger: (texte: string) => string) => void
  /**
   * Retire du fil la reponse de CETTE iteration : la reponse relancee la remplacera.
   *
   * Le direct d'un appel qui a AGI (outil direct, image) porte le RECIT du travail, entrecoupe
   * de ses gestes : seul son dernier passage — la conclusion que la relance fait refaire — part.
   * Avant (tour 79a873fa, 2026-10-31) : le flux ENTIER partait, 3 h de recit et
   * 8 384 caracteres, pour une conclusion de quelques lignes.
   */
  effacerReponseRelancee: () => void
}

export function iterationDuTour(entree: {
  i: number
  recoveredHere: RecoveredPilotProviderCall | undefined
  etat: EtatDuTour
  emit: (e: PilotEventVariant) => void
}): IterationDuTour {
  const { i, recoveredHere, etat, emit } = entree
  const direct = (): string => `${i}:${iter.successfulAttempt}`
  /** Le direct encore affiche que cette iteration a le droit de reecrire. */
  const finDuDirect = (): string =>
    etat.gesteDansLAppel ? etat.texteDepuisLeDernierGeste : iter.successfulStreamedPrefix
  const retirerLaReponse = (remplacee: boolean): void => {
    for (const streamId of iter.fluxAffichesCetteIteration) {
      const recitAGarder = streamId === direct() && etat.gesteDansLAppel
      if (recitAGarder && !etat.texteDepuisLeDernierGeste) continue
      emit({
        kind: 'stream-reset',
        streamId,
        iteration: i,
        ...(recitAGarder ? { conclusionSeule: true as const } : {}),
        ...(remplacee ? { remplacee: true as const } : {})
      })
    }
    iter.fluxAffichesCetteIteration.clear()
    iter.successfulStreamedPrefix = ''
    iter.texteHorsDirect = ''
    etat.texteDepuisLeDernierGeste = ''
  }
  const iter: IterationDuTour = {
    i,
    recoveredHere,
    successfulStreamedPrefix: recoveredHere?.streamedPrefix ?? '',
    successfulAttempt: recoveredHere?.attempt ?? 0,
    fluxAffichesCetteIteration: new Set<string>(),
    texteHorsDirect: '',
    afficher: (suffixe, texte) => {
      if (!texte) return
      const streamId = `${direct()}:${suffixe}`
      iter.fluxAffichesCetteIteration.add(streamId)
      iter.texteHorsDirect += texte
      emit({ kind: 'delta', streamId, text: texte, iteration: i })
    },
    retirerLeDirect: () => {
      emit({ kind: 'stream-reset', streamId: direct(), iteration: i })
      iter.fluxAffichesCetteIteration.delete(direct())
      iter.successfulStreamedPrefix = ''
      etat.texteDepuisLeDernierGeste = ''
    },
    reponseAffichee: () => finDuDirect() + iter.texteHorsDirect,
    corrigerSurPlace: (corriger) => {
      const affichee = iter.reponseAffichee()
      const corrigee = corriger(affichee)
      if (corrigee === affichee) return
      retirerLaReponse(false)
      iter.afficher('corrigee', corrigee)
    },
    effacerReponseRelancee: () => retirerLaReponse(true)
  }
  return iter
}
