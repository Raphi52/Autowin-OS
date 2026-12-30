/**
 * GARDE : UNE COMMANDE ANNONCÉE LONGUE PART EN FOND, L'AGENT FAIT LE RESTE PENDANT CE TEMPS.
 *
 * Au premier plan, l'agent ne fait rien d'autre jusqu'à la fin. Mesuré du 26 au 29/12/2026 sur
 * 210 sorties brutes : 314 attentes de plus d'une minute sur des commandes lancées avec un délai de
 * plus de 5 min, 79 h cumulées. La consigne seule ne tient pas : un essai réel sur trois, consigne
 * corrigée en main, a encore attendu sa suite de tests au premier plan.
 *
 * PORTÉE ÉTROITE : le délai demandé par l'agent lui-même dit qu'il s'attend à du long. Au-delà de
 * 10 min, 275 commandes sur 409 durent plus de 2 min et 40 moins de 30 s. En dessous, ou sans délai
 * (5 min par défaut, puis le CLI rend la main tout seul), rien ne change.
 *
 * SORTIE DE SECOURS : `attendre-fin.ps1` reste permis au premier plan, sinon un agent qui a tout fini
 * n'aurait plus aucun moyen d'attendre, et l'app fermerait la commande avec son tour.
 *
 * CONTRAINTE : fonction AUTOPORTÉE (aucun import) — sérialisée telle quelle dans le script de hook du
 * CLI (`scriptHookGardes`).
 */
export function refusCommandeLongueAuPremierPlan(
  outil: string,
  entree: unknown
): string | undefined {
  if (outil !== 'Bash' && outil !== 'PowerShell') return undefined
  const { command, timeout, run_in_background } = (entree ?? {}) as Record<string, unknown>
  if (run_in_background === true || !(Number(timeout) > 600_000)) return undefined
  if (/attendre-fin\.ps1/i.test(String(command ?? ''))) return undefined
  return (
    'Commande longue au premier plan refusée : tu lui donnes plus de 10 min, et tu ne ferais rien ' +
    'd’autre pendant ce temps. Relance la même avec `run_in_background: true` et le même `timeout`, ' +
    'puis fais tout ce qui peut l’être pendant qu’elle tourne, sur des fichiers qu’elle ne lit pas. ' +
    'Sa fin t’est signalée. S’il ne reste vraiment rien d’autre, attends-la avec attendre-fin.ps1 sur ' +
    'son fichier .output (permis au premier plan) avant de finir ton tour.'
  )
}
