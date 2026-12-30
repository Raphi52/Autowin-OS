import { chmodSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { supprimerArbre } from '../fichiers/fs-supprimer'

/**
 * UN `node` QUI EST L'EXÉCUTABLE DE L'APP EN MODE NODE, pour les commandes qui cherchent `node` dans le
 * PATH : `vitest.cmd` (via `npm run` ou `vitest related`), `node lanceur.mjs`.
 *
 * Le `node` du poste peut être plus ancien que celui de l'app : en v20, il n'a pas `node:sqlite`, que l'app
 * (Electron, Node 24) utilise. Les tests qui s'en servent y tombent rouges, et la suite de fin de plan les
 * rangeait en « déjà rouges avant le plan » sans les avoir vraiment joués. Ce dossier temporaire porte un
 * `node.cmd` (un script `node` hors Windows) qui relance l'exécutable de l'app avec `ELECTRON_RUN_AS_NODE` ;
 * mis en tête du PATH, il passe avant le `node` du poste. `npm` lui-même garde son propre `node.exe`.
 * `ELECTRON_NO_ASAR` : sans lui, un test qui parcourt un dossier `.asar` reçoit un faux ENOTDIR.
 */
export interface NodeDeLApp {
  /** Dossier à mettre en tête du PATH. */
  dossier: string
  /** Ce que lit le juge : quel Node a joué les tests. */
  libelle: string
  fermer: () => void
}

/** Hors d'Electron (tests, scripts), il n'y a pas d'app à relancer : `undefined`, le `node` du poste reste. */
export function ouvrirNodeDeLApp(
  executable: string = process.execPath,
  versions: NodeJS.ProcessVersions = process.versions,
  plateforme: NodeJS.Platform = process.platform
): NodeDeLApp | undefined {
  if (!versions.electron) return undefined
  const dossier = mkdtempSync(join(tmpdir(), 'autowin-node-de-l-app-'))
  if (plateforme === 'win32') {
    writeFileSync(join(dossier, 'node.cmd'), scriptWindows(executable), 'utf8')
  } else {
    const script = join(dossier, 'node')
    writeFileSync(script, scriptPosix(executable), 'utf8')
    chmodSync(script, 0o755)
  }
  return {
    dossier,
    libelle: `Node ${versions.node} de l’app (Electron ${versions.electron})`,
    fermer: () => {
      try {
        supprimerArbre(dossier)
      } catch {
        /* Un dossier temporaire de deux lignes qui traîne ne change aucun verdict. */
      }
    }
  }
}

/** `%` doublé : `cmd` lirait sinon une variable dans le chemin. `exit /b` rend le code des tests. */
function scriptWindows(executable: string): string {
  return [
    '@echo off',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "ELECTRON_NO_ASAR=1"',
    `"${executable.replace(/%/g, '%%')}" %*`,
    'exit /b %ERRORLEVEL%',
    ''
  ].join('\r\n')
}

function scriptPosix(executable: string): string {
  return [
    '#!/bin/sh',
    'export ELECTRON_RUN_AS_NODE=1 ELECTRON_NO_ASAR=1',
    `exec '${executable.replace(/'/g, `'\\''`)}' "$@"`,
    ''
  ].join('\n')
}
