import { useState } from 'react'
import { Glyphe } from '../apparence/icones'
import { useLangue } from '../langue'
import {
  adresseAgent,
  cleAgents,
  filAgent,
  lireAgents,
  services,
  type AgentDistant
} from './agents-distants'
import { NavigateurIntegre } from './NavigateurIntegre'
import { apiNavigateur } from './navigateur-integre-outils'
import './AgentsDistantsView.css'

export function AgentsDistantsView({ active }: { active: boolean }): React.JSX.Element {
  const en = useLangue() === 'en'
  const [personnels, setPersonnels] = useState(lireAgents)
  const [ouvert, setOuvert] = useState<AgentDistant | null>(null)
  const [edition, setEdition] = useState<AgentDistant | null>(null)
  const [attente, setAttente] = useState(false)
  const [erreur, setErreur] = useState('')

  function modifier(agent: AgentDistant | null): void {
    setErreur('')
    setEdition(agent)
  }

  async function ouvrir(agent: AgentDistant, nouvelOnglet = false): Promise<void> {
    setAttente(true)
    setErreur('')
    try {
      const api = apiNavigateur()
      if (!api) throw new Error('Navigateur indisponible')
      const fil = filAgent(agent)
      if (nouvelOnglet || !(await api.etat(fil)).onglets.length) await api.ouvrir(fil, agent.url)
      setOuvert(agent)
      setEdition(null)
    } catch {
      setErreur(
        en ? 'Unable to open the agent. Try again.' : 'Impossible d’ouvrir l’agent. Réessaie.'
      )
    } finally {
      setAttente(false)
    }
  }

  async function enregistrer(retirer = false): Promise<void> {
    if (!edition || !personnels) return
    const nom = edition.nom.trim()
    const url = adresseAgent(edition.url.trim())
    const autres = personnels.filter((a) => a.id !== edition.id)
    if (!retirer && (!nom || !url)) {
      setErreur(
        en
          ? 'Enter a name and an HTTPS URL without credentials, query or fragment.'
          : 'Indique un nom et une adresse HTTPS sans identifiants, paramètres ni fragment.'
      )
      return
    }
    if (
      !retirer &&
      [...services, ...autres].some(
        (a) => a.nom.toLowerCase() === nom.toLowerCase() || a.url === url
      )
    ) {
      setErreur(
        en ? 'That name or address is already in use.' : 'Ce nom ou cette adresse existe déjà.'
      )
      return
    }
    const avant = personnels.find((a) => a.id === edition.id)
    // Changer de site crée une session distincte, même si un ancien onglet refuse de se fermer.
    const garderSession = avant && !retirer && avant.url === url
    const nouveau = {
      id: garderSession ? avant.id : crypto.randomUUID(),
      nom,
      url: url ?? edition.url
    }
    const liste = retirer
      ? autres
      : avant
        ? personnels.map((a) => (a.id === avant.id ? nouveau : a))
        : [...autres, nouveau]
    setAttente(true)
    try {
      localStorage.setItem(cleAgents, JSON.stringify(liste))
    } catch {
      setErreur(en ? 'Unable to update the list.' : 'Impossible de mettre la liste à jour.')
      setAttente(false)
      return
    }
    setPersonnels(liste)
    if (avant && ouvert?.id === avant.id) setOuvert(garderSession ? nouveau : null)
    modifier(null)
    try {
      if (!avant || garderSession) return
      const api = apiNavigateur()
      if (!api) throw new Error('Navigateur indisponible')
      const etat = await api.etat(filAgent(avant))
      await Promise.all(etat.onglets.map((o) => api.fermerOnglet(o.id)))
    } catch {
      setErreur(
        en
          ? 'List saved. Some previous tabs may still be open.'
          : 'Liste enregistrée. Certains anciens onglets sont peut-être encore ouverts.'
      )
    } finally {
      setAttente(false)
    }
  }

  function ligne(agent: AgentDistant, personnel: boolean): React.JSX.Element {
    return (
      <li key={agent.id} className={ouvert?.id === agent.id && !edition ? 'ad-selection' : ''}>
        <button
          type="button"
          className="ad-lien"
          disabled={attente}
          onClick={() => void ouvrir(agent)}
          aria-label={(en ? 'Open ' : 'Ouvrir ') + agent.nom}
          aria-current={ouvert?.id === agent.id && !edition ? 'page' : undefined}
        >
          <span className="ad-initiale" aria-hidden="true">
            {agent.nom.slice(0, 1).toUpperCase()}
          </span>
          <span>
            <b>{agent.nom}</b>
            <small>{new URL(agent.url).host}</small>
          </span>
          <span aria-hidden="true">
            <Glyphe>›</Glyphe>
          </span>
        </button>
        {personnel && (
          <button
            type="button"
            className="ad-editer"
            disabled={attente}
            onClick={() => modifier(agent)}
            aria-label={(en ? 'Edit ' : 'Modifier ') + agent.nom}
          >
            <Glyphe>✎</Glyphe>
          </button>
        )}
      </li>
    )
  }

  return (
    <section className="ad-vue">
      <div className="ad-liste">
        <h1>{en ? 'Remote agents' : 'Agents distants'}</h1>
        <h2>OpenAI</h2>
        <ul>{services.map((a) => ligne(a, false))}</ul>
        <h2>{en ? 'My agents' : 'Mes agents'}</h2>
        {personnels ? (
          <>
            <ul>{personnels.map((a) => ligne(a, true))}</ul>
            <button
              type="button"
              className="ad-ajout"
              aria-label={en ? 'Add agent' : 'Ajouter un agent'}
              disabled={attente}
              onClick={() => modifier({ id: '', nom: '', url: '' })}
            >
              <span aria-hidden="true">
                <Glyphe>＋</Glyphe>
              </span>{' '}
              <span>{en ? 'Add agent' : 'Ajouter un agent'}</span>
            </button>
          </>
        ) : (
          <p role="alert">{en ? 'Saved list unreadable.' : 'Liste enregistrée illisible.'}</p>
        )}
        {erreur && <p role="alert">{erreur}</p>}
        {ouvert && !edition && (
          <button
            type="button"
            className="ad-ajout"
            disabled={attente}
            onClick={() => void ouvrir(ouvert, true)}
          >
            {en ? 'Open home in a new tab' : 'Ouvrir l’accueil dans un nouvel onglet'}
          </button>
        )}
        <button
          type="button"
          className="ad-aide"
          disabled={attente}
          onClick={() => {
            setOuvert(null)
            modifier(null)
          }}
        >
          {en ? 'Account and usage help' : 'Aide sur les forfaits'}
        </button>
      </div>
      <div className="ad-espace">
        {edition ? (
          <form
            className="ad-contenu"
            onSubmit={(event) => {
              event.preventDefault()
              void enregistrer()
            }}
          >
            <h2>
              {edition.id
                ? en
                  ? 'Edit agent'
                  : 'Modifier l’agent'
                : en
                  ? 'New agent'
                  : 'Nouvel agent'}
            </h2>
            <label>
              {en ? 'Name' : 'Nom'}
              <input
                name="nom"
                maxLength={64}
                value={edition.nom}
                onChange={(e) => modifier({ ...edition, nom: e.target.value })}
              />
            </label>
            <label>
              {en ? 'Agent dashboard' : 'Adresse de gestion de l’agent'}
              <input
                name="url"
                type="text"
                inputMode="url"
                autoComplete="off"
                placeholder="https://"
                value={edition.url}
                onChange={(e) => modifier({ ...edition, url: e.target.value })}
              />
            </label>
            <p>
              {en
                ? 'Use a permanent HTTPS address. Removing the entry or changing its address closes its tabs in Autowin only.'
                : 'Utilise une adresse HTTPS permanente. Retirer un agent ou changer son adresse ferme ses onglets dans Autowin. L’agent distant reste intact.'}
            </p>
            <div className="ad-actions">
              <button type="submit" className="ad-principal" disabled={attente}>
                {en ? 'Save' : 'Enregistrer'}
              </button>
              <button type="button" disabled={attente} onClick={() => modifier(null)}>
                {en ? 'Cancel' : 'Annuler'}
              </button>
              {edition.id && (
                <button type="button" disabled={attente} onClick={() => void enregistrer(true)}>
                  {en ? 'Remove from list' : 'Retirer de la liste'}
                </button>
              )}
            </div>
          </form>
        ) : ouvert ? (
          active && (
            <NavigateurIntegre
              key={ouvert.id}
              conversationId={filAgent(ouvert)}
              visible
              onFermer={() => setOuvert(null)}
            />
          )
        ) : (
          <div className="ad-contenu">
            <h2>{en ? 'Work with Dot' : 'Travailler avec Dot'}</h2>
            <p>
              {en
                ? 'Open Dot to give it a task. Select its avatar to see Activity, change instructions under Customize or pause it in the profile menu.'
                : 'Ouvre Dot pour lui confier une tâche. Clique sur son avatar pour suivre l’activité, modifier ses instructions dans « Personnaliser » ou le mettre en pause dans le menu du profil.'}
            </p>
            <div className="ad-actions">
              <button
                type="button"
                className="ad-principal"
                disabled={attente}
                onClick={() => void ouvrir(services[0])}
              >
                {en ? 'Go to Dot' : 'Accéder à Dot'} <Glyphe>→</Glyphe>
              </button>
            </div>
            {/* https://help.openai.com/en/articles/20001625-understanding-chatgpt-and-codex-shared-usage-limits */}
            <h3>{en ? 'Usage limits' : 'Ce qui compte dans ton forfait'}</h3>
            <p>
              {en
                ? 'Dot has its own limits. Separate tasks in Work or Codex use your usual allowance. Check Usage in ChatGPT. Asking for a model does not guarantee it will be used.'
                : 'Dot a sa propre limite. Les tâches séparées dans Work ou Codex consomment ton forfait habituel. Tu peux le vérifier dans « Utilisation » sur ChatGPT. Le modèle demandé à Dot n’est pas garanti.'}
            </p>
            <h3>{en ? 'Switch accounts' : 'Changer de compte'}</h3>
            <p>
              {en
                ? 'Use the profile menu on the website. Tabs share the built-in browser session. Your Codex profile in Autowin stays unchanged.'
                : 'Utilise le menu du profil sur le site. Les onglets partagent la session du navigateur intégré. Ton profil Codex dans Autowin reste inchangé.'}
            </p>
          </div>
        )}
      </div>
    </section>
  )
}
