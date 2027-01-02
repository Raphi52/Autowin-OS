/** Posées par npm pour le script qu'il lance, ici `npm run dev` : elles ne concernent que l'app. */
const DU_SCRIPT_NPM = new Set(['npm_lifecycle_event', 'npm_lifecycle_script', 'npm_command'])

/**
 * Oublie le script npm qui a lancé l'app, à appeler avant de démarrer un autre programme.
 *
 * Sous Windows elles arrivent en majuscules, et npm ajoute les siennes en minuscules : l'enfant lit les
 * premières. Un `npm run test:cibles` lancé par l'app se croyait donc dans `dev`, et le jeu ne lui donnait
 * plus la priorité de ses contrôles d'entrée : plus d'une heure d'attente (2027-01-02).
 */
export function oublierLeScriptNpm(env: NodeJS.ProcessEnv = process.env): void {
  for (const nom of Object.keys(env)) if (DU_SCRIPT_NPM.has(nom.toLowerCase())) delete env[nom]
}
