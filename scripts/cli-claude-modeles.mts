#!/usr/bin/env -S npx tsx
/**
 * cli-claude-modeles — quels modèles Claude Autowin peut-il proposer, et un nouveau attend-il une mise à jour de Claude Code ?
 *
 *   npx tsx scripts/cli-claude-modeles.mts          versions installée et publiée, modèles connus
 *   npx tsx scripts/cli-claude-modeles.mts --maj    met Claude Code à jour si une version plus neuve
 *                                                   est publiée, puis dit les modèles gagnés
 *   … --json                                        même résultat, en JSON
 *
 * POURQUOI : la liste de modèles d'Autowin se lit dans le BINAIRE de Claude Code installé
 * (`src/main/providers/claude-cli-catalog.ts`), et Claude Code ne se met à jour qu'au démarrage de
 * l'app (`src/main/index.ts`, `tenterMiseAJourCli`, choix de l'utilisateur : aucune minuterie). Un
 * modèle publié pendant que l'app tourne n'apparaît donc pas. Vécu le 2026-12-21 :
 * « ajoute opus 5.6 » — `claude-opus-5-6` n'existait que dans Claude Code 2.1.354, publié à 19 h 16
 * ce jour-là, quand le poste avait encore la 2.1.353. Rien à coder pour un nouveau modèle.
 *
 * CLAUDE.EXE EN COURS : `claude update` refuse alors de remplacer le binaire. Vécu le 2026-12-25 :
 * six claude.exe tournaient en permanence et Claude Code était resté en 2.1.314 depuis le 30/10.
 * Le script passe alors par `basculerClaudeCli` (installation à côté puis échange des dossiers,
 * `src/main/providers/claude-cli-update.ts`), comme le démarrage de l'app.
 *
 * L'APP OUVERTE NE RELIT PAS SA LISTE TOUTE SEULE : `ModelCatalogRefresher` (`model-refresh.ts`)
 * n'a aucune minuterie, ses « 60 s » ne sont qu'une durée de fraîcheur, et seule SA propre mise à
 * jour du CLI la relit (`index.ts`, `outcome === 'updated'`). Mesuré le 2026-12-21 : 2.1.354
 * installée hors de l'app, la liste servie restait sans Opus 5.6. Après `--maj`, le script lui
 * demande donc de relire (`window.api.models(true)`, ce que fait le bouton « Tester » de Claude
 * dans les réglages), par le port de débogage de CE dépôt (`cdp-port.mjs`), et dit ce qu'elle montre.
 *
 * Le script réutilise le code de l'app (recherche du binaire, versions, scan) : il dit exactement ce
 * que l'app verra. Code de sortie : 0 = à jour ou mis à jour, 1 = mise à jour échouée ou
 * sans effet, ou modèle que l'app ouverte ne montre toujours pas (son code date d'avant : la redémarrer).
 */
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { scanClaudeCliModelIds } from '../src/main/providers/claude-cli-catalog'
import {
  basculerClaudeCli,
  claudeExeEnCours,
  emplacementNpm,
  versionInstallee,
  versionPubliee
} from '../src/main/providers/claude-cli-update'
import { findClaudeExecutable } from '../src/main/providers/claude'
import { compareClaudeVersions, parseClaudeVersion } from '../src/main/modeles/model-aliases'
import { portCdp } from './cdp-port.mjs'

export interface EtatCli {
  bin?: string
  installee?: string
  publiee?: string
  modeles: string[]
}

export interface Dependances {
  trouverBin: () => string | undefined
  lireInstallee: (bin: string) => string | undefined
  lirePubliee: () => Promise<string | undefined>
  scanner: (bin: string) => string[]
  /**
   * Met Claude Code à jour vers `publiee` (inconnue : sa dernière version) ; rend la dernière ligne
   * utile de sa sortie, jette sur un échec.
   */
  mettreAJour: (bin: string, publiee: string | undefined) => string | Promise<string>
  /**
   * Identifiants servis par l'app ouverte (`forcer` = elle relit d'abord sa liste) ; `undefined`
   * quand aucune app n'est jointe.
   */
  listeApp: (forcer: boolean) => Promise<string[] | undefined>
}

/** La fenêtre principale d'Autowin sur son port de débogage (même tri que `arreter-fil.mjs`). */
async function listeDeLApp(forcer: boolean): Promise<string[] | undefined> {
  let port: number
  try {
    port = portCdp(process.argv)
  } catch {
    return undefined
  }
  try {
    const pages = (await (
      await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(5_000) })
    ).json()) as Array<{ type: string; url: string; webSocketDebuggerUrl?: string }>
    const page = pages.find((p) => {
      if (p.type !== 'page' || !p.webSocketDebuggerUrl) return false
      const chemin = new URL(p.url).pathname
      return chemin === '/' || chemin.endsWith('/index.html')
    })
    if (!page?.webSocketDebuggerUrl) return undefined
    const ws = new WebSocket(page.webSocketDebuggerUrl)
    try {
      await new Promise((ok, ko) => {
        ws.addEventListener('open', ok, { once: true })
        ws.addEventListener('error', ko, { once: true })
      })
      const expression = `window.api.models(${forcer}).then((m) => m.map((x) => x.model))`
      const valeur = await new Promise<unknown>((ok, ko) => {
        const minuterie = setTimeout(() => ko(new Error('app muette 60 s')), 60_000)
        ws.addEventListener('message', (e) => {
          const message = JSON.parse(String(e.data)) as {
            id?: number
            result?: { result?: { value?: unknown } }
          }
          if (message.id !== 1) return
          clearTimeout(minuterie)
          ok(message.result?.result?.value)
        })
        ws.send(
          JSON.stringify({
            id: 1,
            method: 'Runtime.evaluate',
            params: { expression, awaitPromise: true, returnByValue: true }
          })
        )
      })
      return Array.isArray(valeur)
        ? valeur.filter((v): v is string => typeof v === 'string')
        : undefined
    } finally {
      ws.close()
    }
  } catch {
    return undefined
  }
}

const vraies: Dependances = {
  // Même ordre que `resolveClaudeBin` de l'app, sans son repli nu `claude` qu'on ne saurait scanner.
  trouverBin: () => process.env.CLAUDE_BIN || findClaudeExecutable(),
  lireInstallee: versionInstallee,
  lirePubliee: () => versionPubliee(),
  scanner: scanClaudeCliModelIds,
  mettreAJour: async (bin, publiee) => {
    if (publiee && emplacementNpm(bin) && (await claudeExeEnCours(bin))) {
      const bascule = await basculerClaudeCli(bin, publiee)
      if (bascule.outcome !== 'updated') throw new Error(bascule.detail ?? 'bascule échouée')
      return bascule.detail ?? ''
    }
    try {
      const sortie = execFileSync(bin, ['update'], {
        encoding: 'utf8',
        windowsHide: true,
        timeout: 180_000,
        stdio: ['ignore', 'pipe', 'pipe']
      })
      return derniereLigne(sortie)
    } catch (erreur) {
      const e = erreur as { stdout?: string; stderr?: string; message?: string }
      throw new Error(derniereLigne(`${e.stdout ?? ''}\n${e.stderr ?? ''}`) || e.message)
    }
  },
  listeApp: listeDeLApp
}

export function derniereLigne(sortie: string): string {
  return (
    sortie
      .split(/[\r\n]+/)
      .map((ligne) => ligne.trim())
      .filter(Boolean)
      .pop() ?? ''
  )
}

/** Identifiants présents après et absents avant, triés. */
export function modelesGagnes(avant: string[], apres: string[]): string[] {
  const connus = new Set(avant)
  return apres.filter((id) => !connus.has(id)).sort()
}

export async function lireEtat(deps: Dependances = vraies): Promise<EtatCli> {
  const bin = deps.trouverBin()
  const publiee = await deps.lirePubliee()
  if (!bin) return { publiee, modeles: [] }
  return { bin, installee: deps.lireInstallee(bin), publiee, modeles: deps.scanner(bin) }
}

export interface ResultatMaj {
  avant: EtatCli
  apres: EtatCli
  issue: 'a-jour' | 'mis-a-jour' | 'echec' | 'sans-effet'
  detail?: string
  gagnes: string[]
  /**
   * L'app ouverte : ce que la relecture y a fait apparaître, et ce qu'elle ne montre toujours pas.
   * Absent = aucune app jointe.
   */
  app?: { apparus: string[]; manquants: string[] }
}

/** Même nom à l'écran (`claude-opus-4` et `claude-opus-4-0`) : l'app n'en montre qu'un. */
function memeNom(a: string, b: string): boolean {
  const [va, vb] = [parseClaudeVersion(a), parseClaudeVersion(b)]
  return va !== null && vb !== null && va.family === vb.family && !compareClaudeVersions(va, vb)
}

/**
 * Fait relire sa liste à l'app seulement si le binaire porte des modèles qu'elle ne montre pas, puis
 * dit lesquels sont apparus et lesquels manquent encore.
 */
export async function synchroniserApp(
  deps: Dependances,
  modeles: string[]
): Promise<ResultatMaj['app']> {
  const servis = await deps.listeApp(false)
  if (!servis) return undefined
  const nonMontres = (liste: string[]): string[] =>
    modeles.filter((id) => !liste.some((servi) => servi === id || memeNom(servi, id)))
  const absents = nonMontres(servis)
  if (absents.length === 0) return { apparus: [], manquants: [] }
  const relus = await deps.listeApp(true)
  if (!relus) return undefined
  return { apparus: absents.filter((id) => relus.includes(id)), manquants: nonMontres(relus) }
}

export async function mettreAJourSiPublie(deps: Dependances = vraies): Promise<ResultatMaj> {
  const avant = await lireEtat(deps)
  if (!avant.bin) {
    return { avant, apres: avant, issue: 'echec', detail: 'Claude Code introuvable', gagnes: [] }
  }
  if (avant.installee && avant.publiee && avant.installee === avant.publiee) {
    // À jour, mais peut-être installé hors de l'app pendant qu'elle tournait : elle se relit.
    const app = await synchroniserApp(deps, avant.modeles)
    return { avant, apres: avant, issue: 'a-jour', gagnes: [], ...(app ? { app } : {}) }
  }
  let detail: string
  try {
    detail = await deps.mettreAJour(avant.bin, avant.publiee)
  } catch (erreur) {
    const message = erreur instanceof Error ? erreur.message : String(erreur)
    return { avant, apres: avant, issue: 'echec', detail: message, gagnes: [] }
  }
  const apres = await lireEtat(deps)
  const gagnes = modelesGagnes(avant.modeles, apres.modeles)
  const bouge = apres.installee !== avant.installee || gagnes.length > 0
  const app = bouge ? await synchroniserApp(deps, apres.modeles) : undefined
  return {
    avant,
    apres,
    issue: bouge ? 'mis-a-jour' : 'sans-effet',
    detail,
    gagnes,
    ...(app ? { app } : {})
  }
}

function afficherEtat(etat: EtatCli): string {
  const familles = ['opus', 'sonnet', 'fable', 'haiku']
    .map((famille) => {
      const ids = etat.modeles.filter((id) => id.startsWith(`claude-${famille}-`))
      return ids.length ? `  ${famille} : ${ids.slice(-4).join(', ')}` : ''
    })
    .filter(Boolean)
  return [
    `Claude Code installé : ${etat.installee ?? 'version illisible'}${etat.bin ? ` (${etat.bin})` : ' — introuvable'}`,
    `Claude Code publié   : ${etat.publiee ?? 'illisible (hors ligne ?)'}`,
    `Modèles connus (${etat.modeles.length}, les 4 plus récents par famille) :`,
    ...familles
  ].join('\n')
}

function messageApp(app: ResultatMaj['app']): string {
  if (!app) return 'Aucune fenêtre Autowin jointe : la liste se relira à son prochain démarrage.'
  const phrases = [
    app.apparus.length ? `liste relue, apparus : ${app.apparus.join(', ')}` : '',
    app.manquants.length
      ? `MANQUENT encore : ${app.manquants.join(', ')} (app lancée sur un code plus ancien : la redémarrer)`
      : ''
  ].filter(Boolean)
  return `Autowin ouvert : ${phrases.join(' ; ') || 'sa liste a déjà tout'}.`
}

async function principal(argv: string[]): Promise<number> {
  const json = argv.includes('--json')
  if (!argv.includes('--maj')) {
    const etat = await lireEtat()
    console.log(json ? JSON.stringify(etat, null, 2) : afficherEtat(etat))
    return 0
  }
  const resultat = await mettreAJourSiPublie()
  if (json) {
    console.log(JSON.stringify(resultat, null, 2))
  } else {
    console.log(afficherEtat(resultat.apres))
    const lignes: Record<ResultatMaj['issue'], string> = {
      'a-jour': 'Claude Code déjà à jour : rien lancé.',
      'mis-a-jour': `Mis à jour ${resultat.avant.installee ?? '?'} → ${resultat.apres.installee ?? '?'}. Modèles gagnés : ${resultat.gagnes.join(', ') || 'aucun'}.`,
      echec: `Échec de la mise à jour : ${resultat.detail ?? 'sans détail'}`,
      'sans-effet': `\`claude update\` n'a rien changé : ${resultat.detail ?? 'sans détail'}`
    }
    console.log(lignes[resultat.issue])
    if (resultat.issue === 'a-jour' || resultat.issue === 'mis-a-jour') {
      console.log(messageApp(resultat.app))
    }
  }
  const echoue = resultat.issue === 'echec' || resultat.issue === 'sans-effet'
  return echoue || resultat.app?.manquants.length ? 1 : 0
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  principal(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (erreur) => {
      console.error(erreur)
      process.exit(1)
    }
  )
}
