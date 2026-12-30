/**
 * Point d'entrée des mods d'Autowin. Chargé par chaque run via `--plugin-dir` (src/main/providers/claude.ts).
 * Les décisions vivent dans ./regles.js (pures, testées) ; ce fichier ne fait que les brancher.
 *
 * L'outil shell s'appelle `PowerShell` sur ce poste, `Bash` ailleurs : les deux sont couverts.
 * `AUTOWIN_HDESK_ID` est posé par l'orchestrateur pour un run (identifiantBureauCache) ; sans lui,
 * le mod 1 ne change rien.
 */
import {
  descriptionAvecRegle,
  fermerLaSaisie,
  rappelRetire,
  redirigerLancementGraphique,
  sessionAutowin
} from './regles.js'
import { outilsCourtsDAbord } from './outils-courts.js'

/**
 * Session lancée par Autowin ? Le réglage administrateur charge aussi ce mod ailleurs (conv-1582).
 * Le nom de la variable reste écrit EN CLAIR : `claude plugin validate` (CLI 2.1.318) refuse le mod
 * quand `$.env.get` reçoit une constante — il doit pouvoir lister les variables lues.
 */
async function dansAutowin($) {
  return sessionAutowin(await $.env.get('AUTOWIN_APP_DATA_ROOT'))
}

/** Le dossier d'Autowin, déduit de celui du mod (`<racine>/mods/autowin`). */
function racineAutowin(dossierDuMod) {
  if (!dossierDuMod) return ''
  return String(dossierDuMod)
    .split('\\')
    .join('/')
    .replace(/\/mods\/[^/]+\/?$/, '')
}

export function register(on) {
  // Mod 1 — rediriger une app graphique vers le bureau caché du run.
  // Mod 4 — fermer l'entrée standard d'une commande Bash : personne n'y tapera rien.
  on('tool.call', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const idBureau = await $.env.get('AUTOWIN_HDESK_ID')
    // fix-ok: register.js edite 4 fois parce que $.plugin.root est une VALEUR et non une fonction (types generes par la validation du CLI 2.1.287), et que le shell de ce poste s appelle PowerShell, pas Bash (matcher [Bash, PowerShell], mesure en run reel)
    const racine = racineAutowin($.plugin.root)
    const lanceur = racine ? racine + '/scripts/hdesk-lancer.ps1' : ''
    const decision = redirigerLancementGraphique(e.command, { idBureau, lanceur })
    if (decision.action === 'refuser') return { deny: decision.motif }
    const reecrite = decision.action === 'reecrire'
    if (reecrite) $.ui.log('Lancement graphique redirigé vers le bureau caché ' + idBureau)
    const voulue = reecrite ? decision.commande : e.command
    const command = e.tool === 'Bash' && (await dansAutowin($)) ? fermerLaSaisie(voulue) : voulue
    return next(command === e.command ? e : { ...e, command })
  })

  // Mod 2 — retirer les rappels automatiques qui contredisent la constitution.
  on('prompt.attachment', async ($, e, next) => {
    if (rappelRetire(e.type) && (await dansAutowin($))) return { text: null }
    return next(e)
  })

  // Mod 3 — la règle du bureau caché dans la description de l'outil shell.
  on('tool.describe', { tool: ['Bash', 'PowerShell'] }, async ($, e, next) => {
    const r = await next(e)
    if (!(await dansAutowin($))) return r
    return {
      ...r,
      description: descriptionAvecRegle(r && r.description, racineAutowin($.plugin.root))
    }
  })

  // Mod 5 — un outil rapide de l'app n'attend plus la fin d'une commande du même message.
  on('turn.step', async function* ($, e, next) {
    if (!(await dansAutowin($))) return yield* next(e)
    return yield* outilsCourtsDAbord(next(e), () => $.clock.now())
  })
}
