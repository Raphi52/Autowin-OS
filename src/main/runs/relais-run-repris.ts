/**
 * UN TRAVAIL `/build` QUI SURVIT À UN REDÉMARRAGE PARLE ENCORE À SON FIL (2026-12-26).
 *
 * Vécu, lot 19 d'une super conversation : lancé à 14:33, l'agent travaillait toujours le lendemain à
 * 09:27, mais son fil s'était tu au redémarrage de 21:06. Le démarrage se rattachait à l'agent et ne
 * faisait plus qu'ATTENDRE sa fin (`waitUntilRunCanResume`, `index.ts`). `relais-appel-repris.ts`
 * avait réglé le même silence pour les tours de CHAT seulement.
 *
 * Ce relais lit la sortie de chaque agent pendant cette attente et rend ce que le run direct envoie
 * (`commands/orchestration.ts`, événement `orchestrate-delta`) : une ligne d'état toutes les 5 s et le
 * raisonnement. La ligne dit d'abord la dernière PHRASE de l'agent, puis son outil : l'outil seul est
 * une commande illisible (« O="$LOCALAPPDATA/Temp/… »).
 */
import { stat } from 'node:fs/promises'
import { lireLigneDAttente, prouveQueLeTourVit } from '../../shared/attente-du-tour'
import { estLigneDEtape } from '../../shared/etapes-du-tour'
import { dossierDesEtapes, etapesSurDisque } from '../providers/claude-etapes'
import { ModeleMuet } from '../attentes/relancer-modele'
import { suivreLAppelRepris } from '../attentes/reprise-des-attentes'
import { masquerValeurs } from '../app/coffre-cles'
import { battementDOrchestration, VERIFY_BATTEMENT_MS } from '../verify/verify-battement'
import { actionsOf, textOf } from './journal-replay'
import { LignesDuFluxAgy, LignesDuFluxClaude, type RelaisAppelRepris } from './relais-appel-repris'
import { finirLAppelRepris } from './silence-d-un-repris'
import { estFragmentDeFlux, tailJournalOnce, tailJsonLines } from './stdout-journal'

export interface AgentARelayer {
  provider?: string
  journalPath?: string
  phase?: string
  active?: boolean
}

/** Une ligne d'état OU un morceau de raisonnement — les champs de l'événement `orchestrate-delta`. */
export interface NouvelleDuRun {
  note?: string
  reasoning?: string
  reasoningPhase?: string
}

/** Assez pour retrouver la dernière phrase et l'outil en cours sans relire des dizaines de Mo. */
const AMORCE_OCTETS = 1_000_000
/** Laisse voir l'outil derrière la phrase dans les 140 caractères de `bornerLigneDeVie`. */
const LONGUEUR_PHRASE = 84
const LONGUEUR_OUTIL = 32

function rogner(texte: string, longueur: number): string {
  const propre = texte.replace(/\s+/g, ' ').trim()
  return propre.length <= longueur ? propre : `${propre.slice(0, longueur - 1)}…`
}

/** « Bash en cours - 9 min - cd D:/… » → « Bash en cours - 9 min » ; « Bash · cat x » → « Bash ». */
function outilSansCible(ligne: string): string {
  const enCours = /^(.+? en cours - [^-]+?)(?: - .*)?$/s.exec(ligne)
  return rogner(enCours?.[1] ?? ligne.split(' · ')[0], LONGUEUR_OUTIL)
}

/** Le raisonnement porté par une ligne du CLI Claude ; Codex et agy n'en écrivent pas ici. */
function raisonnementDe(ligne: string): string {
  if (!ligne.includes('"type":"thinking"')) return ''
  try {
    const contenu = (
      JSON.parse(ligne) as {
        message?: { content?: Array<{ type?: string; thinking?: string }> }
      }
    ).message?.content
    return (Array.isArray(contenu) ? contenu : [])
      .flatMap((part) => (part?.type === 'thinking' && part.thinking ? [part.thinking] : []))
      .join('\n')
      .trim()
  } catch {
    return ''
  }
}

class SuiviDAgent {
  private phrase = ''
  private outil = ''
  /** Qui l'agent attend, quand le silence dure : passe devant sa dernière phrase. */
  private attente = ''
  private readonly flux: { recevoir(ligne: string, enDirect: boolean): Array<{ text: string }> }

  constructor(private readonly agent: AgentARelayer) {
    this.flux =
      agent.provider === 'agy'
        ? new LignesDuFluxAgy()
        : agent.provider === 'claude'
          ? new LignesDuFluxClaude((session) =>
              session ? etapesSurDisque(dossierDesEtapes(session, process.env)) : []
            )
          : { recevoir: (ligne) => actionsOf(ligne).map((text) => ({ text })) }
  }

  recevoir(ligne: string, enDirect: boolean): NouvelleDuRun[] {
    if (estFragmentDeFlux(ligne)) return []
    const texte = textOf(ligne)
    if (texte) {
      this.phrase = rogner(texte, LONGUEUR_PHRASE)
      this.outil = ''
    }
    const reasoningPhase = this.agent.phase ? { reasoningPhase: this.agent.phase } : {}
    const nouvelles: NouvelleDuRun[] = []
    for (const { text } of this.flux.recevoir(ligne, enDirect))
      if (estLigneDEtape(text)) nouvelles.push({ note: text, ...reasoningPhase })
      else this.outil = text
    const reasoning = enDirect ? raisonnementDe(ligne) : ''
    if (reasoning) nouvelles.push({ reasoning, ...reasoningPhase })
    return nouvelles
  }

  attendre(ligne: string): void {
    const lue = lireLigneDAttente(masquerValeurs(ligne))
    this.attente = lue && lue.etat !== 'finie' ? lue.phrase : ''
  }

  ligneDeVie(ecouleMs: number): string {
    if (this.attente) return battementDOrchestration(this.attente, ecouleMs, this.agent.phase)
    const signe = !this.phrase
      ? this.outil
      : this.outil
        ? `${this.phrase} (${outilSansCible(this.outil)})`
        : this.phrase
    return battementDOrchestration(signe, ecouleMs, this.agent.phase)
  }
}

export interface RelaisRunRepris extends RelaisAppelRepris {
  /** Pourquoi un agent a été arrêté pendant l'attente ; absent si personne ne l'a été. */
  cause: () => string | undefined
  /**
   * Dernière fois où le surveillant a vu une attente avancer, ou l'a sue voulue. Une commande muette
   * n'écrit rien dans le journal : sans cette heure, un agent au travail serait abandonné.
   */
  vivantA: () => number | undefined
}

/**
 * Suit les agents encore actifs d'un run rattaché jusqu'à `arreter()`. Ne lève jamais.
 *
 * Un agent muet est arrêté, pas relancé : l'étape qui l'attendait est morte avec l'app, et la rejouer
 * referait ses gestes. Sans reçu de sortie, `resumeActionFor` rend alors `bloquer`, donc la main.
 */
export function relayerRunRepris(options: {
  agents: readonly AgentARelayer[]
  /** Départ du run, avant le redémarrage : le temps affiché est celui du travail, pas de l'app. */
  debutRun: number
  diffuser: (nouvelle: NouvelleDuRun) => void
  pasMs?: number
  pollMs?: number
  finir?: typeof finirLAppelRepris
}): RelaisRunRepris {
  const pollMs = options.pollMs ?? 500
  const finir = options.finir ?? finirLAppelRepris
  let fini = false
  let cause: string | undefined
  let vivantA: number | undefined
  /** Plusieurs agents en parallèle : la ligne montre le dernier qui a écrit. */
  let courant: SuiviDAgent | undefined
  const diffuser = (nouvelle: NouvelleDuRun): void => {
    if (fini) return
    try {
      options.diffuser(nouvelle)
    } catch {
      /* affichage seul : ne jamais casser l'attente de l'agent */
    }
  }

  const suivre = async (agent: AgentARelayer, suivi: SuiviDAgent): Promise<void> => {
    const chemin = agent.journalPath as string
    const taille = await stat(chemin).then(
      (etat) => etat.size,
      () => 0
    )
    // Ce qui est DÉJÀ écrit ne sert qu'à savoir où il en est, étapes comprises : son raisonnement est
    // ancien, `recevoir` ne le rend pas hors du direct.
    const { offset } = await tailJournalOnce(chemin, Math.max(0, taille - AMORCE_OCTETS), (ligne) =>
      suivi.recevoir(masquerValeurs(ligne), false).forEach(diffuser)
    )
    courant = suivi
    await tailJsonLines(
      chemin,
      (ligne) => {
        // Lue sur le disque, hors de la pompe du routeur qui masque les valeurs du coffre.
        const nouvelles = suivi.recevoir(masquerValeurs(ligne), true)
        courant = suivi
        nouvelles.forEach(diffuser)
      },
      { from: offset, pollMs, isComplete: () => fini }
    )
  }

  const suivis = options.agents
    .filter((agent) => agent.active !== false && agent.journalPath)
    .map(async (agent) => {
      const suivi = new SuiviDAgent(agent)
      const attentes = suivreLAppelRepris({
        provider: agent.provider ?? '',
        journalPath: agent.journalPath as string,
        emettre: (ligne) => {
          suivi.attendre(ligne)
          if (prouveQueLeTourVit(ligne)) vivantA = Date.now()
        },
        agir: (silence) => {
          if (fini) return
          if (silence.cause !== 'resultat-ecrit')
            cause ??= new ModeleMuet({
              provider: agent.provider ?? 'agent',
              silence,
              suite:
                'Son étape ne peut pas être reprise après un redémarrage : elle n’a pas été rejouée.'
            }).message
          void finir(agent.journalPath as string, silence).catch((erreur: unknown) =>
            console.warn('[relais-run-repris] agent muet non arrêté', erreur)
          )
        }
      })
      while (!fini) {
        try {
          await suivre(agent, suivi)
        } catch {
          // Journal tenu un instant par un autre programme (antivirus) : s'arrêter là rendrait le fil
          // muet jusqu'à la fin du run, le défaut même que ce relais répare. On repart de l'amorce.
          courant ??= suivi
          await new Promise((resolve) => setTimeout(resolve, pollMs))
        }
      }
      attentes.arreter()
    })
  if (suivis.length === 0)
    return { arreter: async () => undefined, cause: () => undefined, vivantA: () => undefined }

  const battement = setInterval(() => {
    if (courant) diffuser({ note: courant.ligneDeVie(Date.now() - options.debutRun) })
  }, options.pasMs ?? VERIFY_BATTEMENT_MS)
  battement.unref?.()

  return {
    cause: () => cause,
    vivantA: () => vivantA,
    arreter: async () => {
      fini = true
      clearInterval(battement)
      await Promise.allSettled(suivis)
    }
  }
}
