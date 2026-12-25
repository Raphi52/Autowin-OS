import { readFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { autowinAppDataRoot } from '../app/app-data'
import { cheminJournalArrets } from '../app/journal-arrets'
import { PEREMPTION_REPRISE_MS } from '../app/redemarrage-reprise'
import type { Msg } from '../store/conversations'
import { saisieDuTour, texteJournalise, type SaisieJournalisee } from '../store/journal-saisie'

export type MessageDuFil = { role: string; content: string } & Partial<
  Pick<
    Msg,
    | 'messageId'
    | 'parentMessageId'
    | 'turnId'
    | 'status'
    | 'parts'
    | 'reponsesRemplacees'
    | 'orientation'
    | 'attachments'
    | 'runtime'
  >
>

// Une demande mise en file peut avoir été annulée. Seule la fermeture effective du processus
// confirme la reprise. Ne lire ce journal qu'une fois, et seulement pour une saisie ancienne.
let arrets: { chemin: string; parFil: Map<string, number[]> } | undefined
function arretsDuFil(fil: string): number[] {
  const chemin = cheminJournalArrets(dirname(autowinAppDataRoot()))
  if (arrets?.chemin !== chemin) {
    const parFil = new Map<string, number[]>()
    const motif =
      /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d) fermeture demandee-par=restart_app \(([\w-]+)\)/gmu
    try {
      for (const [, date, id] of readFileSync(chemin, 'utf8').matchAll(motif)) {
        const dates = parFil.get(id) ?? []
        dates.push(Date.parse(date))
        parFil.set(id, dates)
      }
    } catch (erreur) {
      if ((erreur as NodeJS.ErrnoException).code !== 'ENOENT')
        console.warn('[publication] Reprise non vérifiable, restriction conservée', erreur)
    }
    arrets = { chemin, parFil }
  }
  return arrets.parFil.get(fil) ?? []
}

/**
 * Avant le marquage des reprises, le journal enregistrait aussi les consignes de restart_app
 * comme des frappes. Exiger le résultat de la commande dans ce fil, la filiation des messages
 * et le lien du tour avec sa saisie précise. Une autre occurrence du même texte reste intacte.
 */
export function anciennesReprises(
  fil: string,
  messages: readonly MessageDuFil[]
): Map<MessageDuFil, SaisieJournalisee> {
  const reprises = new Map<MessageDuFil, SaisieJournalisee>()
  for (let i = 1; i < messages.length - 1; i++) {
    const message = messages[i]
    if (message.role !== 'user' || message.orientation || message.attachments?.length) continue
    const avant = messages[i - 1]
    const suite = messages[i + 1]
    if (
      avant.role !== 'assistant' ||
      !avant.messageId ||
      avant.messageId !== message.parentMessageId ||
      suite.role !== 'assistant' ||
      !suite.turnId ||
      !message.messageId ||
      suite.parentMessageId !== message.messageId
    )
      continue
    const action = avant.parts?.findLast((p) => p.kind === 'action' && p.name === 'restart_app')
    if (action?.kind !== 'action' || action.ok !== true || !action.at) continue
    const retour = action.data as
      | { conversationId?: unknown; consigne?: unknown; enFile?: unknown; redemarre?: unknown }
      | undefined
    if (
      retour?.conversationId !== fil ||
      retour.consigne !== message.content ||
      (retour.redemarre !== true && retour.enFile !== true)
    )
      continue
    const saisie = saisieDuTour(fil, suite.turnId)
    if (
      saisie?.voie !== 'message' ||
      saisie.origine ||
      texteJournalise(saisie.texte) !== texteJournalise(message.content)
    )
      continue
    // Le journal des arrêts est précis à la seconde, la saisie à la milliseconde.
    const commande = Math.floor(action.at / 1000) * 1000
    if (
      arretsDuFil(fil).some(
        (at) => commande <= at && at <= saisie.ts && saisie.ts - at <= PEREMPTION_REPRISE_MS
      )
    )
      reprises.set(message, saisie)
  }
  return reprises
}
