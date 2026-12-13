import type { FastModeTransport, SendOptions } from './types'

// Le catalogue et les adaptateurs partagent cette preuve volatile. Le cache disque ne contient
// ni compte ni autorisation. Une nouvelle observation remplace aussi les modèles disparus.
interface Releve {
  compte: string
  modeles: Set<string>
}

const droits = new Map<FastModeTransport, Releve>()

export interface DroitFast {
  refuser(opts: SendOptions, reason: string, portee?: 'compte' | 'modele'): void
}

/** Un refus générique du palier ne condamne pas les autres modèles du compte. */
export function porteeRefusFast(message: string): 'compte' | 'modele' {
  return /\b(?:account|organi[sz]ation|workspace|plan)\b/i.test(message.replaceAll('_', ' '))
    ? 'compte'
    : 'modele'
}

/** Une réponse qui annonce explicitement son palier prouve ce modèle et cette voie seulement. */
export function confirmerFastResponses(compte: string, model: string): void {
  const releve = droits.get('codex-responses')
  if (releve?.compte === compte) releve.modeles.add(model)
  else releverDroitsFast('codex-responses', compte, [model])
}

/** Une perte de capacité au catalogue vaut aussi pour les anciennes preuves HTTP. */
export function restreindreFastResponses(compatibles: readonly string[]): void {
  const releve = droits.get('codex-responses')
  if (!releve) return
  for (const modele of releve.modeles) {
    if (!compatibles.includes(modele)) releve.modeles.delete(modele)
  }
}

export function releverDroitsFast(
  transport: FastModeTransport,
  compte: string | undefined,
  modeles: readonly string[]
): void {
  if (!compte || !modeles.length) droits.delete(transport)
  else droits.set(transport, { compte, modeles: new Set(modeles) })
}

/** L'appel conserve le compte de départ. Un refus tardif ne doit jamais pénaliser un autre compte. */
export function droitFast(
  transport: FastModeTransport,
  compte: string | undefined,
  model: string | undefined
): DroitFast | undefined {
  const releve = droits.get(transport)
  if (!compte || !model || releve?.compte !== compte || !releve.modeles.has(model)) return
  let signale = false
  return {
    refuser(opts, reason, portee = 'modele') {
      const actif = droits.get(transport)
      if (actif?.compte === compte) {
        if (portee === 'compte') actif.modeles.clear()
        else actif.modeles.delete(model)
      }
      if (signale) return
      signale = true
      opts.onFastModeDenied?.({ transport, model, reason })
    }
  }
}
