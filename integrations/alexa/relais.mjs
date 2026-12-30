/**
 * Relais Alexa → Autowin. Écoute sur ce PC seulement ; Tailscale Funnel lui amène les requêtes
 * d'Amazon. Réglages, journal et demandes : dossier `alexa` des données d'Autowin.
 */
import { createServer } from 'node:http'
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  creerAppeleur,
  dossierDonneesParDefaut,
  lirePointEntree
} from '../../scripts/autowin-client.mjs'
import { creerDemandes } from './demandes.mjs'
import { repondre } from './dialogue.mjs'
import { verifierRequete } from './signature.mjs'

const TAILLE_MAX = 100_000
const PORT = 8791

export function creerServeur({ skillId, demandes, journal, verifier = verifierRequete }) {
  return createServer(async (req, res) => {
    const rendre = (code, corps) => {
      res.writeHead(code, { 'content-type': 'application/json;charset=UTF-8' })
      res.end(corps ? JSON.stringify(corps) : '')
    }
    if (req.method !== 'POST') return rendre(404)
    let corps
    try {
      const morceaux = []
      let taille = 0
      for await (const m of req) {
        if ((taille += m.length) > TAILLE_MAX) throw new Error('requête trop grosse')
        morceaux.push(m)
      }
      corps = await verifier(req.headers, Buffer.concat(morceaux), skillId())
    } catch (e) {
      journal(`refusé : ${e.message}`)
      return rendre(400)
    }
    try {
      journal(`reçu : ${corps.request.type} ${corps.request.intent?.name ?? ''}`)
      rendre(200, await repondre(corps, demandes))
    } catch (e) {
      journal(`erreur : ${e.stack}`)
      rendre(500)
    }
  })
}

const moi = fileURLToPath(import.meta.url)
if (process.argv[1] && resolve(process.argv[1]) === moi) {
  const donnees = dossierDonneesParDefaut(resolve(moi, '../../../scripts'))
  const dossier = join(donnees, 'alexa')
  mkdirSync(dossier, { recursive: true })
  const journal = (t) =>
    appendFileSync(join(dossier, 'relais.log'), `${new Date().toISOString()} ${t}\n`)
  const demandes = creerDemandes({
    fichier: join(dossier, 'demandes.json'),
    // Relu à chaque appel : l'adresse et le jeton changent quand Autowin redémarre.
    connecter: () => creerAppeleur(lirePointEntree(donnees)),
    journal
  })
  const skillId = () => JSON.parse(readFileSync(join(dossier, 'config.json'), 'utf8')).skillId
  const serveur = creerServeur({ skillId, demandes, journal })
  serveur.on('error', (e) => {
    journal(`arrêt : ${e.message}`)
    process.exit(1)
  })
  serveur.listen(PORT, '127.0.0.1', () => journal(`prêt sur le port ${PORT}`))
}
