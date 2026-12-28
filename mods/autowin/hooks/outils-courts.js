/**
 * UN OUTIL RAPIDE DE L'APP PASSE AVANT LES COMMANDES DU TERMINAL DU MÊME MESSAGE.
 *
 * Mesuré sur le CLI installé, 2.1.358 (essai rejouable : src/main/providers/appels-voisins.vrai-cli.test.ts) :
 * le CLI joue les appels d'un message dans l'ordre, et une commande qu'il ne reconnaît pas comme une
 * simple lecture (un test, un `node`…) tourne SEULE. Tout ce qui la suit attend sa fin, outils annotés
 * `readOnlyHint` et `Read` compris : corriger les annotations n'y change donc rien. Un `remember` a
 * ainsi attendu 20 min derrière une suite de tests.
 *
 * Le remède est l'ordre : ces outils sont écrits avant la commande dans la réponse du modèle, là où le
 * CLI la lit. La commande reste au premier plan, donc son résultat ne peut pas se perdre à la fin du
 * tour, ce que l'arrière-plan ne garantit pas.
 *
 * Changer l'ordre n'est sûr que pour un outil dont le résultat ne dépend pas de ce que fait la
 * commande. D'où une liste de noms : un outil absent garde sa place et attend. N'y entre pas un outil
 * qui lit le dépôt, git, une base ou l'écran (`proprietaire_fichier`, `sql_query`, `verify`…), ni un
 * outil qui annonce un résultat à d'autres (`plan_de_lots`, `ecrire_a_un_fil`).
 */
const SANS_LIEN_AVEC_LE_TERMINAL = [
  'brain_query',
  'brain_read',
  'conversation_read',
  'conversation_search',
  'grow_bilan',
  'profil_ajouter',
  'remember',
  'signaler_gene'
]
export const OUTILS_COURTS = Object.freeze(
  SANS_LIEN_AVEC_LE_TERMINAL.map((nom) => `mcp__autowin__${nom}`)
)

const TERMINAL = new Set(['Bash', 'PowerShell'])

/**
 * Une commande n'attend jamais la fin du message plus longtemps que cela : si le modèle écrit ensuite
 * un gros fichier, elle part, et ce qui suit garde sa place. Mesuré sur 230 messages du 2026-12-27 :
 * la suite d'un message arrive 1,7 s après la commande en médiane, 4,4 s au 90e centile.
 */
export const RETENUE_MAX_MS = 10_000

/**
 * Relaie les morceaux d'une réponse (`turn.step`) en rendant les outils courts avant la première
 * commande. Tout le reste garde son ordre. Rend la valeur finale du flux telle quelle.
 *
 * Un numéro de bloc qui recule veut dire que le CLI recommence la réponse : ce qui était retenu part
 * dans l'ordre reçu et plus rien n'est retenu, sinon deux essais se mélangeraient.
 */
export async function* outilsCourtsDAbord(flux, maintenant) {
  let retenus = null
  let depuis = 0
  let bloc = -1
  let court = false
  let libre = false

  const rendre = (ordonner) => {
    const tout = retenus ?? []
    retenus = null
    return (
      ordonner ? [...tout.filter((m) => m.court), ...tout.filter((m) => !m.court)] : tout
    ).map((m) => m.morceau)
  }

  for (;;) {
    const { done, value: morceau } = await flux.next()
    if (done) {
      yield* rendre(false)
      return morceau
    }
    if (typeof morceau.index === 'number') {
      if (morceau.index < bloc) {
        yield* rendre(false)
        libre = true
      }
      if (morceau.index !== bloc) {
        court = morceau.kind === 'tool' && OUTILS_COURTS.includes(morceau.name)
      }
      bloc = morceau.index
    }
    if (!retenus && !libre && morceau.kind === 'tool' && TERMINAL.has(morceau.name)) {
      retenus = []
      depuis = await maintenant()
    }
    if (!retenus) {
      yield morceau
    } else if (morceau.kind === 'stop') {
      yield* rendre(true)
      yield morceau
    } else {
      retenus.push({ morceau, court })
      if ((await maintenant()) - depuis > RETENUE_MAX_MS) {
        yield* rendre(false)
        libre = true
      }
    }
  }
}
