/** Ce qu'Alexa entend → ce qu'elle fait et répond. */
const MAX_LU = 6000 // Alexa refuse au-delà de 8000 caractères
const NOMBRES = { un: 1, une: 1, première: 1, dernière: 1, deux: 2, trois: 3, quatre: 4, cinq: 5 }

export const AIDE =
  'Dis ta demande. Tu peux aussi dire : sur mon écran, puis ce que je dois faire. ' +
  'Ou : continue, puis la suite. Ou encore : liste les réponses, et lis la réponse deux.'

/** Redit par habitude alors que la skill est déjà ouverte : ce n'est pas la demande. */
const APPEL = /^(alexa,? )?(demande|dis) à mon pilote\b,?\s*(de |d['’]|prompt )?/i

/** Une phrase libre est triée ici : Alexa met souvent toute la phrase dans la demande. */
export function comprendre(phrase) {
  const p = phrase.trim().replace(APPEL, '')
  if (/^(stop|arrête|annule|au revoir|c'est tout|rien|non|non merci)$/i.test(p))
    return { type: 'fin' }
  if (/^(alexa )?(ouvre|lance|démarre) mon pilote$/i.test(p)) return { type: 'accueil' }
  if (!p || /^aide(-moi)?$/i.test(p)) return { type: 'aide' }
  if (/^(liste|donne|lis|quelles sont)([- ]moi)? (les|mes) (dernières )?réponses$/i.test(p))
    return { type: 'liste' }
  const lire = p.match(/^lis([- ]moi)? la (réponse )?(numéro )?(\d+|[a-zè]+)( réponse)?$/i)
  const n = lire && (Number(lire[4]) || NOMBRES[lire[4].toLowerCase()])
  if (n) return { type: 'lire', n }
  const suite = p.match(/^(continue|réponds([- ]lui)?)[ ,:]+(.+)$/i)
  if (suite) return { type: 'envoi', texte: suite[3], suite: true }
  return { type: 'envoi', texte: p }
}

const parole = (text) => ({ outputSpeech: { type: 'PlainText', text: text.slice(0, MAX_LU) } })

/** Laisse ensuite dire une phrase libre, sans mot de départ imposé. */
const ECOUTER = {
  type: 'Dialog.ElicitSlot',
  slotToElicit: 'texte',
  updatedIntent: {
    name: 'DemandeIntent',
    confirmationStatus: 'NONE',
    slots: { texte: { name: 'texte', confirmationStatus: 'NONE' } }
  }
}

const finir = (texte) => ({
  version: '1.0',
  response: { ...parole(texte), shouldEndSession: true }
})
const dire = (texte) => ({
  version: '1.0',
  response: {
    ...parole(texte),
    reprompt: parole('Autre chose ?'),
    shouldEndSession: false,
    directives: [ECOUTER]
  }
})

function actionDe(requete) {
  if (requete.type === 'LaunchRequest') return { type: 'accueil' }
  if (requete.type !== 'IntentRequest') return { type: 'silence' }
  const { name, slots = {} } = requete.intent
  const texte = slots.texte?.value ?? ''
  switch (name) {
    case 'DemandeIntent':
      return comprendre(texte)
    case 'EcranIntent':
      return texte ? { type: 'envoi', texte: `Sur mon écran : ${texte}` } : { type: 'aide' }
    case 'SuiteIntent':
      return texte ? { type: 'envoi', texte, suite: true } : { type: 'aide' }
    case 'ListeIntent':
      return { type: 'liste' }
    case 'LireIntent':
      return { type: 'lire', n: Number(slots.numero?.value) || 1 }
    case 'AMAZON.StopIntent':
    case 'AMAZON.CancelIntent':
    case 'AMAZON.NavigateHomeIntent':
      return { type: 'fin' }
    default:
      return { type: 'aide' }
  }
}

const sansPoint = (t) => t.replace(/[\s.]+$/, '')
const court = (t) =>
  t.length > 220 ? `${t.slice(0, 220).replace(/\s\S*$/, '')}, et la suite` : sansPoint(t)

export async function repondre(corps, demandes) {
  const a = actionDe(corps.request)
  switch (a.type) {
    case 'silence':
      return { version: '1.0', response: {} }
    case 'accueil':
      return dire('Oui ?')
    case 'fin':
      return finir('À plus.')
    case 'envoi':
      try {
        demandes.envoyer(a.texte, { suite: a.suite })
      } catch {
        return finir('Autowin ne répond pas. Vérifie qu’il est ouvert sur le PC.')
      }
      return dire(`C’est envoyé : ${a.texte}. Autre chose ?`)
    case 'liste': {
      const l = await demandes.dernieres()
      if (!l.length) return dire('Tu n’as encore rien demandé. Que veux-tu lancer ?')
      const lignes = l.map(
        (d, i) => `${i + 1}. ${court(d.demande)}. Réponse : ${court(d.reponse)}.`
      )
      return dire(`${lignes.join(' ')} Autre chose ?`)
    }
    case 'lire': {
      const d = (await demandes.dernieres(a.n))[a.n - 1]
      return dire(
        d
          ? `${d.demande}. ${sansPoint(d.reponse)}. Autre chose ?`
          : `Il n’y a pas de réponse ${a.n}.`
      )
    }
    default:
      return dire(AIDE)
  }
}
