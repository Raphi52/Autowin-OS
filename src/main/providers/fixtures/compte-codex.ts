import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { onTestFinished } from 'vitest'
import { supprimerArbre } from '../../fichiers/fs-supprimer'
import {
  installerGardeEcritureCodex,
  installerGardeNpmCodex,
  SCRIPT_GARDE_ECRITURE
} from '../hooks-des-cli'

/** fix-ok: les chemins absolus du dépôt principal font refuser les contrôles dans une autre copie. */
export function compteCodexDeTest(): string {
  const compte = mkdtempSync(join(tmpdir(), 'codex-home-'))
  onTestFinished(() => supprimerArbre(compte))
  const fichier = join(compte, 'hooks.json')
  const scripts = resolve(__dirname, '../../../../scripts')
  installerGardeNpmCodex(fichier, join(scripts, 'garde-npm-modules.mjs'))
  installerGardeEcritureCodex(fichier, join(scripts, SCRIPT_GARDE_ECRITURE))
  return compte
}
