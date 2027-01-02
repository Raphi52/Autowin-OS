/** Envoie les demandes dictées à Autowin et relit leurs réponses, par la porte locale de l'app. */
import { readFileSync, renameSync, writeFileSync } from 'node:fs'

const GARDEES = 20
const DELAI_LECTURE_MS = 5000 // Alexa abandonne après 8 s

// Ne jamais écrire ici le mot « écran » : Autowin n'agit sur l'écran réel que si l'utilisateur l'a dit.
export const CONSIGNE =
  '(Demande dictée à Alexa : des mots ont pu être mal compris. Ajoute à ta réponse une ligne ' +
  'commençant par « À voix haute : » suivie de deux ou trois phrases simples qui donnent le ' +
  'résultat, sans code, chemin ni symbole : Alexa la lira.)'

/** La ligne prévue pour la voix, sinon le texte débarrassé de ce qui ne se lit pas. */
export function texteALire(texte = '') {
  const voix = [...texte.matchAll(/^[\s>*_-]*À voix haute\s*[*_]*\s*:\s*[*_]*\s*(.+)$/gim)].at(-1)
  return (
    voix ? voix[1] : texte.replace(/```[\s\S]*?```/g, ' ').replace(/^AUTOWIN_\w+:?.*$/gm, ' ')
  )
    .replace(/<[^>]*>/g, ' ')
    .replace(/https?:\/\/\S+/g, 'un lien')
    .replace(/[*_`#|>[\]{}]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const auPlus = (promesse, ms) => {
  let t
  const limite = new Promise((_, non) => (t = setTimeout(() => non(new Error('trop long')), ms)))
  return Promise.race([promesse, limite]).finally(() => clearTimeout(t))
}

/** `connecter()` rend l'appeleur de l'app, ou lève si Autowin est fermé. */
export function creerDemandes({ fichier, connecter, journal = () => {} }) {
  let liste = []
  try {
    liste = JSON.parse(readFileSync(fichier, 'utf8'))
  } catch (e) {
    if (e.code !== 'ENOENT') throw e
  }
  const enregistrer = () => {
    writeFileSync(`${fichier}.tmp`, JSON.stringify(liste, null, 2))
    renameSync(`${fichier}.tmp`, fichier)
  }

  async function transmettre(appeler, d) {
    try {
      if (!d.fil) {
        const title = `Alexa : ${d.texte}`.slice(0, 60)
        d.fil = (await appeler('create_conversation', { title })).id
      }
      const lu = await appeler('conversation_read', { id: d.fil, derniers: '1' })
      if (lu.tourEnCours) throw new Error('la conversation précédente travaille encore')
      d.avant = Number(lu.messageCount) || 0
      await appeler('chat_send', {
        conversationId: d.fil,
        message: `${d.texte}\n\n${CONSIGNE}`,
        // Sans quoi la demande attendrait un redémarrage d'Autowin en file, comme celle d'un agent.
        parUnePersonne: true
      })
      d.envoyee = true
      journal(`envoyé dans ${d.fil}`)
    } catch (e) {
      d.erreur = e.message
      journal(`échec d'envoi : ${e.message}`)
    }
    enregistrer()
  }

  async function reponseDe(d) {
    if (d.erreur) return `pas envoyée, ${d.erreur}`
    if (!d.envoyee) return 'en cours'
    try {
      const lu = await auPlus(
        connecter()('conversation_read', { id: d.fil, derniers: '1' }),
        DELAI_LECTURE_MS
      )
      const m = lu.messages?.at(-1)
      if (lu.tourEnCours || m?.role !== 'assistant' || !(Number(lu.messageCount) > d.avant))
        return 'en cours'
      if (m.erreur || (m.statut && m.statut !== 'completed')) return 'arrêtée avant la fin'
      const q = m.questionPosee
      const question = q ? ` Il te demande : ${q.question} ${(q.options ?? []).join(', ou ')}` : ''
      return (texteALire(m.text) + question).trim() || 'terminée, sans texte'
    } catch (e) {
      journal(`lecture de ${d.fil} : ${e.message}`)
      return 'illisible pour le moment'
    }
  }

  return {
    /** Rend la main aussitôt ; l'envoi continue seul. */
    envoyer(texte, { suite = false } = {}) {
      const appeler = connecter()
      const fil = suite ? liste.find((d) => d.fil)?.fil : undefined
      const d = { texte, date: new Date().toISOString(), ...(fil ? { fil } : {}) }
      liste = [d, ...liste].slice(0, GARDEES)
      enregistrer()
      void transmettre(appeler, d)
    },
    dernieres: (n = 5) =>
      Promise.all(
        liste.slice(0, n).map(async (d) => ({ demande: d.texte, reponse: await reponseDe(d) }))
      )
  }
}
