import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { onTestFinished } from 'vitest'
import { AUTOWIN_WORKSPACE_ENV, AUTOWIN_WORKSPACE_ORIGIN_ENV } from '../../shared/app-identity'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreFichier } from '../gel/ecriture-hors-fil'
import { configureAutowinAppDataBase } from './app-data'
import { AutowinOS } from './os'

/**
 * LE VRAI NOYAU, pour contrôler un branchement d'`os.ts` par son effet et non par son texte.
 *
 * Données et dossier de travail neufs, rendus à la fin du test. `depot: true` y met un dépôt git vide :
 * sans lui, le noyau n'ouvre aucun gestionnaire de copies. `preparer` écrit dans les données avant la
 * construction, comme les laisserait une session précédente.
 */
export function noyauReel(
  reglages: { depot?: boolean; preparer?: (donnees: string) => void } = {}
): { os: AutowinOS; donnees: string; travail: string } {
  const racine = mkdtempSync(join(tmpdir(), 'aos-noyau-'))
  const travail = join(racine, 'travail')
  const donnees = join(racine, 'autowin-os')
  mkdirSync(travail)
  mkdirSync(donnees)
  if (reglages.depot)
    execFileSync('git', ['init', '-q', '-b', 'main'], { cwd: travail, windowsHide: true })
  const avant = [AUTOWIN_WORKSPACE_ENV, AUTOWIN_WORKSPACE_ORIGIN_ENV].map(
    (nom) => [nom, process.env[nom]] as const
  )
  const monte: { os?: AutowinOS } = {}
  onTestFinished(async () => {
    monte.os?.worktrees?.arreterLeBalayageAutomatique()
    monte.os?.worktrees?.arreterLaSurveillanceDesReferences()
    await attendreFichier()
    for (const [nom, valeur] of avant)
      if (valeur === undefined) delete process.env[nom]
      else process.env[nom] = valeur
    configureAutowinAppDataBase(undefined)
    supprimerArbre(racine)
  })
  process.env[AUTOWIN_WORKSPACE_ENV] = travail
  configureAutowinAppDataBase(racine)
  reglages.preparer?.(donnees)
  const os = (monte.os = new AutowinOS())
  return { os, donnees, travail }
}

/** Les dépendances que le noyau remet à l'orchestrateur de chaque run. */
export function dependancesDuRun(os: AutowinOS): AutowinOS['orchestrator']['deps'] {
  return (os as unknown as { orchestratorDeps: AutowinOS['orchestrator']['deps'] }).orchestratorDeps
}
