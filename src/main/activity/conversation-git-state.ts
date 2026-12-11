import type { GitReadResult, GitDiffResult } from '../../shared/git-read'
import { execFile } from 'node:child_process'
import { resolve } from 'node:path'
import { promisify } from 'node:util'
import { readGitDiff, readGitState } from '../git/git-read-main'
import {
  captureWorkspaceMutationSnapshot,
  captureWorkspacePathGenerationMarker
} from '../providers/workspace-mutation-evidence'
import {
  readCurrentConversationPathOwnership,
  workspaceTracePathKey
} from './conversation-file-trace-spool'

/**
 * Diff du DERNIER commit qui a touché `path` (lecture seule : `git log`). Sert au fichier de la
 * conversation déjà commité, que `git status` ne montre plus. Vide = fichier jamais commité.
 */
async function readLastCommitDiff(cwd: string, path: string): Promise<string> {
  try {
    const r = await promisify(execFile)(
      'git',
      ['log', '-1', '-p', '--no-color', '--format=', '--', path],
      { cwd, windowsHide: true }
    )
    return r.stdout
  } catch {
    return ''
  }
}

function workspaceRootKey(path: string): string {
  const normalized = resolve(path).replaceAll('\\', '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized
}

export async function readConversationGitState(
  conversationId: string,
  baseWorkspace: string,
  spoolBase?: string
): Promise<GitReadResult> {
  const baseGit = await readGitState(baseWorkspace)
  const ownership = readCurrentConversationPathOwnership(conversationId, spoolBase)
  const byWorkspace = new Map<string, typeof ownership>()
  for (const item of ownership) {
    const entries = byWorkspace.get(item.workspaceRoot) ?? []
    entries.push(item)
    byWorkspace.set(item.workspaceRoot, entries)
  }
  const changes = (
    await Promise.all(
      [...byWorkspace.entries()].map(async ([workspaceRoot, entries]) => {
        const [git, snapshot] = await Promise.all([
          readGitState(workspaceRoot, 0),
          captureWorkspaceMutationSnapshot(workspaceRoot)
        ])
        if (!git.available || !git.state) return []
        const currentFingerprints = new Map(
          [...snapshot].map(([path, fingerprint]) => [
            workspaceTracePathKey(path),
            fingerprint
          ])
        )
        const expected = new Map(
          entries.map((item) => [
            workspaceTracePathKey(item.path),
            { fingerprint: item.fingerprint, generationMarker: item.generationMarker, path: item.path }
          ])
        )
        const currentGenerationMarkers = new Map(
          await Promise.all(
            entries.map(async (item) => [
              workspaceTracePathKey(item.path),
              await captureWorkspacePathGenerationMarker(workspaceRoot, item.path)
            ] as const)
          )
        )
        const stillOwned = (key: string, committed = false): boolean => {
          const attribution = expected.get(key)
          return (
            Boolean(attribution?.fingerprint) &&
            Boolean(attribution?.generationMarker) &&
            // fix-ok: l'empreinte hache le diff contre HEAD, un commit la change par construction ;
            // pour un fichier commité (absent de git status), le marqueur physique seul fait foi.
            (committed || currentFingerprints.get(key) === attribution?.fingerprint) &&
            currentGenerationMarkers.get(key) === attribution?.generationMarker
          )
        }
        const pending = git.state.changes
          .filter((change) => stillOwned(workspaceTracePathKey(change.path)))
          .map((change) => ({ ...change, workspaceRoot }))
        // Cause du « Fichiers » vide : la liste ne venait QUE de git status, donc un fichier de la
        // conversation disparaissait dès son commit. Même contrôle d'attribution, source élargie.
        const inStatus = new Set(git.state.changes.map((change) => workspaceTracePathKey(change.path)))
        const committed = (
          await Promise.all(
            [...expected.entries()]
              .filter(([key]) => !inStatus.has(key) && stillOwned(key, true))
              .map(async ([, item]) =>
                (await readLastCommitDiff(workspaceRoot, item.path)).trim()
                  ? [{ path: item.path, status: 'committed' as const, staged: false, workspaceRoot }]
                  : []
              )
          )
        ).flat()
        // Mesure 2026-09-23 : sur le journal réel, un fil possède 21 fichiers dont 14
        // avec empreinte, et la liste en montrait 0 — tous retouchés depuis par un autre tour.
        // L'utilisateur veut la liste de CE QUE la conversation a modifié : un fichier retouché
        // depuis reste listé ; seul son diff reste refusé (il ne serait plus celui de la conversation).
        const shown = new Set([...pending, ...committed].map((change) => workspaceTracePathKey(change.path)))
        const retouched = [...expected.entries()]
          .filter(([key]) => !shown.has(key))
          .map(([, item]) => ({ path: item.path, status: 'retouched' as const, staged: false, workspaceRoot }))
        return [...pending, ...committed, ...retouched]
      })
    )
  ).flat()
  return {
    ...baseGit,
    available: baseGit.available || changes.length > 0,
    state: {
      branch: baseGit.state?.branch ?? '',
      ahead: baseGit.state?.ahead ?? 0,
      behind: baseGit.state?.behind ?? 0,
      changes,
      ...(baseGit.state?.remoteUrl ? { remoteUrl: baseGit.state.remoteUrl } : {})
    }
  }
}

export async function readConversationGitDiff(
  conversationId: string,
  path: string,
  workspaceRoot: string,
  spoolBase?: string
): Promise<GitDiffResult> {
  const ownership = readCurrentConversationPathOwnership(conversationId, spoolBase).find(
    (item) =>
      workspaceRootKey(item.workspaceRoot) === workspaceRootKey(workspaceRoot) &&
      workspaceTracePathKey(item.path) === workspaceTracePathKey(path)
  )
  if (!ownership) {
    return { available: false, error: 'Fichier non attribué à cette conversation.' }
  }
  // Fichier modifié par la conversation puis retouché ailleurs (ou trace sans empreinte) : on
  // montre quand même son diff actuel, en le DISANT — il n'est plus exclusivement celui de la
  // conversation. Refuser tout diff laissait l'utilisateur devant « Diff indisponible ».
  const retouchedDiff = async (currentPath?: string): Promise<GitDiffResult> => {
    const note = 'Fichier retouché depuis cette conversation : le diff inclut aussi ces changements.'
    if (currentPath) {
      const current = await readGitDiff(ownership.workspaceRoot, currentPath)
      return current.available ? { ...current, note } : current
    }
    const diff = await readLastCommitDiff(ownership.workspaceRoot, ownership.path)
    return diff.trim()
      ? { available: true, diff, note: 'Fichier retouché depuis cette conversation : diff de son dernier commit.' }
      : { available: false, error: 'Aucun changement git pour ce fichier.' }
  }
  if (!ownership.fingerprint || !ownership.generationMarker) {
    const git = await readGitState(ownership.workspaceRoot, 0)
    return retouchedDiff(
      git.state?.changes.find((c) => workspaceTracePathKey(c.path) === workspaceTracePathKey(path))?.path
    )
  }
  const [git, snapshot, currentGenerationMarker] = await Promise.all([
    readGitState(ownership.workspaceRoot, 0),
    captureWorkspaceMutationSnapshot(ownership.workspaceRoot),
    captureWorkspacePathGenerationMarker(ownership.workspaceRoot, ownership.path)
  ])
  const currentPath = git.state?.changes.find(
    (change) => workspaceTracePathKey(change.path) === workspaceTracePathKey(path)
  )?.path
  const currentFingerprint = [...snapshot].find(
    ([candidate]) => workspaceTracePathKey(candidate) === workspaceTracePathKey(path)
  )?.[1]
  if (
    (currentPath !== undefined && currentFingerprint !== ownership.fingerprint) ||
    currentGenerationMarker !== ownership.generationMarker
  ) {
    return retouchedDiff(currentPath)
  }
  if (!currentPath) {
    const diff = await readLastCommitDiff(ownership.workspaceRoot, ownership.path)
    return diff.trim()
      ? { available: true, diff }
      : { available: false, error: 'Aucun changement git pour ce fichier.' }
  }
  return readGitDiff(ownership.workspaceRoot, currentPath)
}
