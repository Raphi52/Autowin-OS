import type { ModelQuotaWindow } from '../../../shared/model-quotas'
import type { Bascule, CompteMesure } from '../bascule-auto'
import { ProviderRegistry, type RelaisDeComptes } from '../registry'
import {
  filDeLAppel,
  ProviderCallError,
  type Message,
  type SendOptions,
  type SendResult,
  type StreamChunk
} from '../types'

/** Un appel reçu par un faux moteur, avec le compte sur lequel il est RÉELLEMENT parti. */
export interface AppelRecu {
  fournisseur: string
  compte: string
  modele?: string
  session?: string
  options: SendOptions
}

/** Ce que rend le faux moteur : un texte affiché avant l'issue, puis une erreur ou un résultat. */
export interface Reponse {
  avant?: StreamChunk
  erreur?: Error
  resultat?: Partial<SendResult>
}

export interface Banc {
  registry: ProviderRegistry
  appels: AppelRecu[]
  bascules: Bascule[]
  /** Le compte actif de l'application et le choix de chaque fil : un relais ne doit jamais y toucher. */
  etat: { actifs: Record<string, string>; choisis: Record<string, string> }
  /** Les marges rendues au prochain relevé. */
  comptes: CompteMesure[]
  envoyer: (opts?: SendOptions, fournisseur?: string) => Promise<SendResult>
  /** Même envoi, dont on attend l'échec. */
  echec: (opts?: SendOptions, fournisseur?: string) => Promise<ProviderCallError>
  /** Le texte arrivé à l'appelant. */
  textes: string[]
}

export const UN_TOUR: Message[] = [{ role: 'user', content: 'travaille' }]

/** Le refus tel que `claude.ts` le lève sur l'événement `result` en erreur. */
export const refusClaude = (texte: string, usage?: SendResult['usage']): ProviderCallError =>
  new ProviderCallError(`Claude a interrompu l'appel : ${texte}`, {
    code: 'success',
    retryable: false,
    usage
  })

export const fenetre = (usedPercent: number, modelFamily?: string): ModelQuotaWindow => ({
  id: modelFamily ?? 'five-hour',
  label: modelFamily ?? 'Session',
  usedPercent,
  remainingPercent: 100 - usedPercent,
  ...(modelFamily ? { modelFamily } : {})
})

/** Un compte branché ; `pourcent` absent : connecté, mais sa marge n'a pas pu être mesurée. */
export const compte = (
  fournisseur: string,
  id: string,
  pourcent?: number,
  plus: Partial<CompteMesure> = {}
): CompteMesure => ({
  fournisseur,
  compte: id,
  nom: `${id}@exemple.fr`,
  // Mesuré avant les refus du test : seule une mesure plus récente qu'un mur le lève.
  ...(pourcent === undefined ? {} : { fenetres: [fenetre(pourcent)], mesureLe: 0 }),
  ...plus
})

/**
 * Le vrai registre, devant de faux moteurs qui disent sur quel compte ils partent. Le compte d'un appel
 * se lit comme dans les vrais adaptateurs : imposé, sinon celui du fil, sinon l'actif.
 */
export function monterBanc(entree: {
  comptes?: CompteMesure[]
  actifs?: Record<string, string>
  choisis?: Record<string, string>
  repondre?: (appel: AppelRecu, rang: number) => Reponse | undefined
  amenerLaSession?: RelaisDeComptes['amenerLaSession']
}): Banc {
  const etat = {
    actifs: entree.actifs ?? { claude: 'A', codex: 'X' },
    choisis: entree.choisis ?? {}
  }
  const appels: AppelRecu[] = []
  const bascules: Bascule[] = []
  const textes: string[] = []
  const banc = { comptes: entree.comptes ?? [] }
  const registry = new ProviderRegistry(
    undefined,
    undefined,
    (fournisseur) => etat.actifs[fournisseur],
    (fournisseur, fil) => {
      const id = fournisseur === 'claude' && fil ? etat.choisis[fil] : undefined
      return id ? { id, nom: `${id}@exemple.fr` } : undefined
    },
    (_fournisseur, id) => `${id}@exemple.fr`,
    {
      relever: async () => banc.comptes,
      amenerLaSession: entree.amenerLaSession ?? (async () => 'suivie')
    }
  )
  for (const id of ['claude', 'codex', 'agy', 'grok']) {
    registry.register({
      id,
      supportsExecution: true,
      auth: async () => true,
      async *send(_messages, options = {}) {
        const fil = id === 'claude' ? etat.choisis[filDeLAppel(options) ?? ''] : undefined
        const appel: AppelRecu = {
          fournisseur: id,
          compte: options.compteImpose ?? fil ?? etat.actifs[id] ?? id,
          modele: options.model,
          session: options.resumeSessionId,
          options
        }
        appels.push(appel)
        const { avant, erreur, resultat } = entree.repondre?.(appel, appels.length - 1) ?? {}
        if (avant) yield avant
        if (erreur) throw erreur
        return { text: 'ok', provider: id, systemInjected: false, ...resultat }
      }
    })
  }
  const envoyer: Banc['envoyer'] = (opts = {}, fournisseur = 'claude') =>
    registry.send(
      fournisseur,
      UN_TOUR,
      { onBascule: (bascule) => bascules.push(bascule), ...opts },
      (morceau) => textes.push(morceau.delta)
    )
  return Object.assign(banc, {
    registry,
    appels,
    bascules,
    textes,
    etat,
    envoyer,
    echec: (opts?: SendOptions, fournisseur?: string) =>
      envoyer(opts, fournisseur).then(
        () => Promise.reject(new Error('l’appel aurait dû échouer')),
        (erreur: ProviderCallError) => erreur
      )
  })
}

/** Les appels reçus, en « fournisseur/compte/modèle », pour lire un parcours d'un coup d'œil. */
export const parcours = ({ appels }: Banc): string[] =>
  appels.map(({ fournisseur, compte: id, modele }) =>
    [fournisseur, id, modele].filter(Boolean).join('/')
  )
