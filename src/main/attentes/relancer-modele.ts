import {
  attacherEvidenceALErreur,
  evidenceDeLErreur
} from '../providers/evidence-portee-par-erreur'
import { masquerSortie } from '../providers/sortie-masquee'
import {
  ProviderCallError,
  type ExecutionEvidence,
  type Message,
  type SendOptions,
  type SendResult,
  type StreamChunk,
  type Usage
} from '../providers/types'
import { nomDuModele } from './phrase-attente'
import { sonde } from './sonde-processus'

/**
 * UN MODÈLE QUI NE RÉPOND PLUS NE RETIENT PLUS LE TOUR.
 *
 * Muet depuis 4 min sans aucun outil ouvert : UNE relance, dans la MÊME session, qui porte déjà tout ce
 * qu'il a fait. Second silence, session inconnue ou geste extérieur sans réponse : le tour rend la main
 * avec la cause. Il ne repart jamais d'une session neuve, qui referait les gestes déjà faits.
 *
 * Le suivi (`suivi-des-attentes.ts`) décide du silence ; chaque adaptateur arrête son programme et lève
 * `ModeleMuet` ; le registre appelle `avecUneRelance`.
 */

/**
 * ÉTEINT PAR DÉFAUT. À n'allumer (`1`) que lorsque `scripts/rejeu-des-attentes.mjs` finit en code 0 :
 * tant qu'il compte une coupure à tort, une vraie attente pourrait être prise pour un silence.
 */
export const VARIABLE_RELANCE_MODELE = 'AUTOWIN_ATTENTE_RELANCE_MODELE'
export const relanceDuModeleActive = (env: NodeJS.ProcessEnv = process.env): boolean =>
  env[VARIABLE_RELANCE_MODELE] === '1'

export type CauseDuSilence = 'modele-muet' | 'processus-mort' | 'resultat-ecrit'

export interface SilenceDuModele {
  cause: CauseDuSilence
  silenceMs: number
  /** Envois, écritures en base ou publications dont on ignore l'issue. */
  gestes: string[]
  /** L'appel qui se tait est déjà la relance d'un premier silence. */
  dejaRelance?: boolean
}

const minutes = (ms: number): string => `${Math.max(1, Math.round(ms / 60_000))} min`
const APRES_ARRET = 'Ce qui est déjà écrit et fait est gardé.'

function phrase(provider: string, { cause, silenceMs, gestes }: SilenceDuModele): string {
  const nom = nomDuModele(provider)
  const quoi =
    cause === 'processus-mort'
      ? `Le programme de ${nom} s’est arrêté sans rendre de résultat.`
      : `${nom} n’écrit plus rien depuis ${minutes(silenceMs)}, sans aucun outil en cours.`
  if (!gestes.length) return quoi
  return `${quoi} Geste vers l’extérieur sans réponse confirmée, à vérifier avant de le refaire : ${gestes
    .map((geste) => `« ${geste} »`)
    .join(', ')}.`
}

/** Jamais rejouable par l'appelant : un rejeu repartirait de la demande et referait les gestes. */
export class ModeleMuet extends ProviderCallError {
  readonly silence: SilenceDuModele
  readonly fournisseur: string
  /** La session à reprendre ; absente quand ce modèle ne sait pas la reprendre. */
  readonly session?: string
  /** Tout ce que l'appel avait écrit, affiché ou non. */
  readonly texte: string
  readonly pid?: number

  constructor(appel: {
    provider: string
    silence: SilenceDuModele
    session?: string
    texte?: string
    usage?: Usage
    modele?: string
    preuves?: ExecutionEvidence[]
    pid?: number
    suite?: string
  }) {
    const { provider, silence, session, texte = '', usage, modele, preuves = [], pid } = appel
    super(
      [phrase(provider, silence), appel.suite, APRES_ARRET, 'Écris « continue » pour reprendre.']
        .filter(Boolean)
        .join(' '),
      { code: silence.cause, retryable: false, usage, resolvedModel: modele }
    )
    this.name = 'ModeleMuet'
    this.fournisseur = provider
    this.silence = silence
    this.session = session
    this.texte = texte
    this.pid = pid
    attacherEvidenceALErreur(this, preuves)
  }
}

const CONSIGNE_DE_RELANCE =
  'SYSTÈME : ta réponse s’est interrompue, sans aucun outil en cours. Reprends exactement où tu en étais, ' +
  'dans cette même session. Ne refais aucun geste déjà fait : ils figurent plus haut avec leur résultat. ' +
  'N’écris que la suite de ta réponse, sans répéter ce qui précède.'

const ATTENTE_DE_L_ARRET_MS = 15_000

/** Deux programmes dans la même session l'abîmeraient : l'ancien doit être parti. */
async function ancienArrete(pid: number | undefined, signal?: AbortSignal): Promise<boolean> {
  if (!pid) return true
  const debut = performance.now()
  while (sonde.cliVivant?.(pid) === true) {
    if (signal?.aborted || performance.now() - debut > ATTENTE_DE_L_ARRET_MS) return false
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  return true
}

const DEJA_RELANCE = 'C’était après une relance dans la même session : il n’y en aura pas d’autre.'

function pourquoiPas({ silence, session, fournisseur }: ModeleMuet): string | undefined {
  if (silence.cause !== 'modele-muet') return 'Il n’a pas été relancé.'
  if (silence.dejaRelance) return DEJA_RELANCE
  if (silence.gestes.length) return 'Il n’a pas été relancé, pour ne pas refaire ce geste.'
  if (!session)
    return `Il n’a pas été relancé : la session de ${nomDuModele(fournisseur)} ne peut pas être reprise.`
  return undefined
}

const joindre = (avant: string, apres: string): string =>
  avant.trim() && apres.trim() ? `${avant.trimEnd()}\n\n${apres.trimStart()}` : avant || apres

/** Ce que le fil n'a pas encore vu : certains moteurs ne rendent leur texte qu'à la fin. */
const resteADire = (texte: string, affiche: string): string =>
  texte.startsWith(affiche) ? texte.slice(affiche.length) : ''

export interface EssaiDuModele {
  envoyer: (
    messages: Message[],
    opts: SendOptions,
    onChunk?: (morceau: StreamChunk) => void
  ) => Promise<SendResult>
  messages: Message[]
  opts: SendOptions
  onChunk?: (morceau: StreamChunk) => void
  /** Ce premier silence a eu lieu avant un redémarrage : seule la relance reste à jouer. */
  dejaMuet?: { erreur: ModeleMuet; affiche: string }
  /** Garde le coût et les preuves du premier essai, juste avant la relance. */
  avantLaRelance: (premier: ModeleMuet) => void
  /** Un refus qui a déjà sa propre suite (quota : un autre compte prend le relais). */
  aSaPropreSuite: (erreur: unknown) => boolean
}

export async function avecUneRelance(essai: EssaiDuModele): Promise<SendResult> {
  const { envoyer, messages, opts, onChunk, dejaMuet, avantLaRelance, aSaPropreSuite } = essai
  let affiche = dejaMuet?.affiche ?? ''
  const suivre =
    onChunk &&
    ((morceau: StreamChunk): void => {
      affiche += morceau.delta
      onChunk(morceau)
    })
  const direLeReste = (texte: string): void => {
    const reste = resteADire(texte, affiche)
    if (reste) suivre?.({ delta: reste })
  }

  let premier = dejaMuet?.erreur
  if (!premier) {
    try {
      return await envoyer(messages, opts, suivre)
    } catch (erreur) {
      if (!(erreur instanceof ModeleMuet)) throw erreur
      premier = erreur
    }
  }
  const texte = masquerSortie(premier.texte)
  direLeReste(texte)
  opts.signal?.throwIfAborted()

  const { fournisseur: provider, session, silence } = premier
  /** La main rendue, avec tout ce qui a été reçu. `preuves` et `usage` : ceux du dernier essai seul. */
  const rendreLaMain = (suite: string, dernier?: ModeleMuet): ModeleMuet =>
    new ModeleMuet({
      provider,
      silence: dernier?.silence ?? silence,
      session: dernier?.session ?? session,
      texte: dernier ? joindre(texte, masquerSortie(dernier.texte)) : texte,
      suite
    })
  const reprendreLeCout = (vers: ModeleMuet, depuis: unknown): ModeleMuet => {
    if (depuis instanceof ProviderCallError) vers.usage = depuis.usage
    attacherEvidenceALErreur(vers, evidenceDeLErreur(depuis) ?? [])
    return vers
  }

  const refus =
    pourquoiPas(premier) ??
    ((await ancienArrete(premier.pid, opts.signal))
      ? undefined
      : 'Il n’a pas été relancé : son ancien programme ne s’arrête pas.')
  opts.signal?.throwIfAborted()
  if (refus) throw reprendreLeCout(rendreLaMain(refus), premier)

  avantLaRelance(premier)
  onChunk?.({
    delta: '',
    status: `${nomDuModele(provider)} ne répondait plus depuis ${minutes(silence.silenceMs)} : relancé une fois dans la même session`
  })
  const dejaEcrit = affiche.trim() !== ''
  const debut = affiche.length
  let separe = !dejaEcrit
  try {
    const resultat = await envoyer(
      [{ role: 'user', content: CONSIGNE_DE_RELANCE }],
      { ...opts, appelCoupe: undefined, resumeSessionId: session, relanceDuMuet: true },
      suivre &&
        ((morceau) => {
          if (separe || !morceau.delta) return suivre(morceau)
          separe = true
          suivre({ ...morceau, delta: `\n\n${morceau.delta.trimStart()}` })
        })
    )
    return { ...resultat, text: joindre(texte, resultat.text) }
  } catch (erreur) {
    if (opts.signal?.aborted || aSaPropreSuite(erreur)) throw erreur
    if (erreur instanceof ModeleMuet) {
      const second = rendreLaMain(DEJA_RELANCE, erreur)
      if (affiche.length === debut) direLeReste(second.texte)
      throw reprendreLeCout(second, erreur)
    }
    const detail = erreur instanceof Error ? erreur.message : String(erreur)
    throw reprendreLeCout(
      rendreLaMain(`Sa relance dans la même session a échoué : ${detail}`),
      erreur
    )
  }
}
