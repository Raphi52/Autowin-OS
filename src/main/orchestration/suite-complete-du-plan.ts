import { existsSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import type { AppCommandBus } from '../commands/commands'
import type { MesureVerifiee } from '../commands/publication'
import {
  decideVerifyCommand,
  echecsDuRapport,
  lectureBruteDuRapport,
  verdictDifferentiel
} from '../commands/verify-command'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { ouvrirCopieDeBase, type CopieDeBase } from '../git/comparaison-a-la-base'
import { declareVitest, projetsImbriques } from '../verify/projet-de-tests'
import { sansSequencesAnsi } from '../../shared/ansi'
import type { SuiteFinale } from '../../shared/plan-de-lots-contrats'

/**
 * LA SUITE COMPLÈTE DE FIN DE PLAN : jouée une fois sur le travail réuni, avant le juge. Chaque lot n'a
 * joué que les tests de ses propres fichiers ; ce qu'aucun ne couvrait se juge ici.
 *
 * Elle tourne sur une copie propre du dernier commit : le dossier partagé porte le travail en cours
 * d'autres fils, dont un rouge serait imputé au plan.
 */

/**
 * Le plafond de CE contrôle, distinct de celui des contrôles d'envoi (`verifyTimeoutMs`), qui ne change
 * pas : une suite entière dépasse les dix minutes d'un contrôle ciblé sans être bloquée.
 */
export const PLAFOND_SUITE_COMPLETE_MS = 60 * 60_000

export type IssueDeSuiteComplete = SuiteFinale | { etat: 'rouge' | 'indisponible'; detail: string }

type Rate = Extract<IssueDeSuiteComplete, { etat: 'rouge' | 'indisponible' }>
/** Ce qu'un projet vert laisse à dire au juge. */
type Projet = { ok: true; detail: string } | { ok: false; issue: Rate }

const messageDe = (e: unknown): string => (e instanceof Error ? e.message : String(e))
const indisponible = (detail: string): Rate => ({ etat: 'indisponible', detail })

async function git(cwd: string, ...args: string[]): Promise<string> {
  const { stdout } = await execFileHorsFil('git', args, {
    cwd,
    windowsHide: true,
    timeout: 120_000
  })
  return stdout.trim()
}

/** Une suite vitest à la racine joue déjà les sous-projets ; toute autre ne connaît que le sien. */
function projetsAJouer(racine: string): string[] {
  const declare = (dossier: string): boolean => decideVerifyCommand(join(racine, dossier)).allowed
  if (declareVitest(racine)) return ['']
  return ['', ...projetsImbriques(racine)].filter(declare)
}

export async function jouerLaSuiteComplete(
  bus: AppCommandBus,
  repo: string | undefined,
  /** Départ du plan : un test déjà rouge à ce moment-là ne vient pas de lui. */
  creeLe: number
): Promise<IssueDeSuiteComplete> {
  if (!repo) return { etat: 'sans-objet', detail: 'Le plan n’est rangé dans aucun projet.' }
  if (projetsAJouer(repo).length === 0)
    return { etat: 'sans-objet', detail: 'Le projet ne déclare aucune suite de tests.' }
  const debut = Date.now()
  let copie: CopieDeBase
  try {
    copie = await ouvrirCopieDeBase(repo)
  } catch (e) {
    return indisponible(`copie propre de la branche réunie impossible : ${messageDe(e)}`)
  }
  try {
    const commit = await git(copie.chemin, 'rev-parse', 'HEAD')
    const projets = projetsAJouer(copie.chemin)
    if (projets.length === 0) return indisponible('la branche réunie ne déclare plus aucune suite')
    const details: string[] = []
    for (const projet of projets) {
      const vu = await jouerUnProjet(bus, copie.chemin, repo, projet, creeLe, commit)
      if (!vu.ok) return vu.issue
      details.push(vu.detail)
    }
    const minutes = Math.max(1, Math.round((Date.now() - debut) / 60_000))
    return { etat: 'verte', commit, detail: `${details.join(' ')} Durée : ${minutes} min environ.` }
  } catch (e) {
    return indisponible(messageDe(e))
  } finally {
    await copie.fermer()
  }
}

async function jouerUnProjet(
  bus: AppCommandBus,
  copie: string,
  repo: string,
  projet: string,
  creeLe: number,
  commit: string
): Promise<Projet> {
  const dossier = join(copie, projet)
  const mesurer = (suites: readonly string[]): Promise<MesureVerifiee> =>
    bus.mesurerAvecRapport(
      dossier,
      suites,
      join(repo, projet, 'node_modules', '.bin'),
      undefined,
      PLAFOND_SUITE_COMPLETE_MS
    )
  const rate = (etat: Rate['etat'], detail: string): Projet => ({
    ok: false,
    issue: { etat, detail: projet ? `${projet}/ — ${detail}` : detail }
  })
  const mesure = await mesurer([])
  const nom = projet ? `${mesure.command} (${projet}/)` : mesure.command
  if (!mesure.allowed) return rate('indisponible', mesure.reason ?? 'suite non lancée')
  if (mesure.exitCode === null)
    return rate('indisponible', `${nom} : coupée au plafond de temps, ou jamais partie`)
  if (!declareVitest(dossier))
    return mesure.ok
      ? { ok: true, detail: `${nom} : code 0.` }
      : rate('rouge', `${nom} : code ${mesure.exitCode}. ${finDeSortie(mesure.output)}`)

  const rapport = echecsDuRapport(mesure.rapport)
  if (mesure.ok)
    return rapport.concluant && rapport.testsJoues > 0
      ? { ok: true, detail: `${nom} : ${rapport.testsJoues} tests verts.` }
      : rate('indisponible', `${nom} : code 0 sans aucun test joué`)
  if (!mesure.rapport)
    return rate(
      'indisponible',
      `${nom} : code ${mesure.exitCode}, aucun rapport. ${finDeSortie(mesure.output)}`
    )

  const versRelatif = (f: string): string =>
    (isAbsolute(f) ? relative(dossier, f) : f).split(sep).join('/')
  const suitesRouges = (m: MesureVerifiee): string[] => [
    ...new Set((lectureBruteDuRapport(m.rapport)?.suitesEnEchec ?? []).map(versRelatif))
  ]
  const joues = lectureBruteDuRapport(mesure.rapport)?.testsJoues ?? 0
  const rouges = suitesRouges(mesure)
  if (!rouges.length) return rate('rouge', `${nom} : code ${mesure.exitCode} sans test nommé`)

  // Même règle qu'à l'envoi (`verifierLaPortee`) : rouge sous charge, vert seul, donc nommé sans bloquer.
  const seules = await mesurer(rouges)
  if (!seules.allowed || seules.exitCode === null)
    return rate('rouge', `${nom} : ${rouges.join(', ')} (rejeu isolé impossible)`)
  if (seules.ok) {
    const lu = echecsDuRapport(seules.rapport)
    return lu.concluant && lu.testsJoues > 0
      ? {
          ok: true,
          detail: `${nom} : ${joues} tests. Rouges sous charge, verts rejoués seuls : ${rouges.join(', ')}.`
        }
      : rate('rouge', `${nom} : ${rouges.join(', ')} (rejeu isolé sans test joué)`)
  }
  const encore = suitesRouges(seules)
  if (!encore.length) return rate('rouge', `${nom} : ${rouges.join(', ')}`)

  const instables = rouges.filter((s) => !encore.includes(s))
  const anciens = await dejaRougesAvant(copie, dossier, encore, seules, mesurer, creeLe, commit)
  const nouveaux = encore.filter((s) => !anciens.includes(s))
  if (nouveaux.length) return rate('rouge', `${nom} : ${nouveaux.join(', ')}`)
  return {
    ok: true,
    detail:
      `${nom} : ${joues} tests. Déjà rouges avant le plan : ${anciens.join(', ')}.` +
      (instables.length ? ` Verts rejoués seuls : ${instables.join(', ')}.` : '')
  }
}

/**
 * Les suites dont AUCUN échec n'est nouveau depuis le départ du plan. La même copie est posée sur l'ancien
 * commit puis rendue : l'identité d'un échec contient son chemin. Le moindre doute (pas de commit d'avant,
 * mesure coupée, comparaison non concluante) ne blanchit personne.
 */
async function dejaRougesAvant(
  copie: string,
  dossier: string,
  suites: readonly string[],
  apres: MesureVerifiee,
  mesurer: (suites: readonly string[]) => Promise<MesureVerifiee>,
  creeLe: number,
  commit: string
): Promise<string[]> {
  const avant = await git(
    copie,
    'rev-list',
    '-1',
    '--first-parent',
    `--before=${new Date(creeLe).toISOString()}`,
    commit
  )
  if (!avant || avant === commit) return []
  await git(copie, 'checkout', '-q', '--detach', avant)
  try {
    const communes = suites.filter((s) => existsSync(join(dossier, s)))
    if (communes.length !== suites.length) return []
    const mesure = await mesurer(communes)
    if (!mesure.allowed || mesure.exitCode === null || mesure.ok) return []
    const verdict = verdictDifferentiel(
      false,
      echecsDuRapport(apres.rapport),
      echecsDuRapport(mesure.rapport)
    )
    if (!verdict.concluant) return []
    const fichierDe = (identite: string): string => {
      const f = identite.split(' > ')[0]
      return (isAbsolute(f) ? relative(dossier, f) : f).split(sep).join('/')
    }
    const nouvelles = new Set(verdict.nouvelles.map(fichierDe))
    const connus = new Set(verdict.preexistants.map(fichierDe))
    return suites.filter((s) => connus.has(s) && !nouvelles.has(s))
  } finally {
    await git(copie, 'checkout', '-q', '--detach', commit)
  }
}

/** Les dernières lignes : c'est là qu'une suite nomme ses tests en échec. */
function finDeSortie(sortie: string): string {
  return sansSequencesAnsi(sortie)
    .split(/[\r\n]+/)
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(-12)
    .join(' | ')
    .slice(-1_000)
}
