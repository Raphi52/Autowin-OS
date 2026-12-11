import { app, ipcMain } from 'electron'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { userInfo } from 'node:os'
import { basename, join } from 'node:path'
import { promisify } from 'node:util'
import { gunzip, gzip } from 'node:zlib'
import type { PlanDeLots } from '../../shared/plan-de-lots'
import type {
  EtatDuCodeImporte,
  ResultatDEnvoiDeFil,
  ResultatExportDeFil,
  ResultatImportDeFil
} from '../../shared/export-de-fil'
import {
  EXTENSION_DU_PAQUET,
  construirePaquet,
  lirePaquet,
  lotsNonPublies,
  membresDuPaquet,
  preparerImport,
  type DepotDuPaquet,
  type PaquetDeFil
} from '../conversations/paquet-de-fil'
import { dossierDuFilOuvertPar } from '../conversations/bascule-dossier-conversation'
import type { DossierDuBoard } from '../board/board-dossier'
import { creerFilsEnvoyesEntrePostes, type FilRecu } from '../board/fils-envoyes-entre-postes'
import { ensureAutowinAppData } from '../app/app-data'
import { execFileHorsFil } from '../gel/execution-hors-fil'
import { isConversation } from '../store/conversations-disk'
import type { Conversation, ConversationStore } from '../store/conversations'
import type { CoordinateurDesPlans } from '../orchestration/plans-de-lots-app'
import { assertTrustedRendererSender } from './ipc-senders'
import { guardString } from './ipc-guards'
import type { SuiviDesPlans } from './chat-boites'
import type { ContexteIpcChat } from '../index'

/**
 * EXPORTER UN FIL AVEC SON PLAN DE LOTS, L'IMPORTER SUR UN AUTRE POSTE (demande du 2026-12-04 :
 * passer un plan en cours à un collègue, qui reprend de son côté sans friction).
 *
 * L'export écrit UN fichier `.autowin-fil` (JSON compressé) : le fil, et s'il mène un plan ou en
 * fait partie, le plan entier avec chaque fil de lot. L'import recrée ces fils sous des ids neufs,
 * pose le plan interrompu, et vérifie que le dossier choisi a le code où le plan en était (sinon un
 * `git fetch` le ramène, ou l'écran dit d'où le tirer). La transformation elle-même est pure :
 * `src/main/conversations/paquet-de-fil.ts`.
 */

const lireGzip = promisify(gunzip)
const ecrireGzip = promisify(gzip)

/** Lance git dans `dossier` hors du fil principal ; rend stdout, rejette sur code non nul. */
export type GitDuPoste = (
  dossier: string,
  args: readonly string[],
  delaiMs: number
) => Promise<string>

const gitDuPoste: GitDuPoste = async (dossier, args, delaiMs) =>
  (
    await execFileHorsFil('git', ['-C', dossier, ...args], {
      timeout: delaiMs,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024
    })
  ).stdout

const essayer = async (
  git: GitDuPoste,
  dossier: string,
  args: readonly string[],
  delaiMs = 15_000
): Promise<string | undefined> => {
  try {
    return (await git(dossier, args, delaiMs)).trim()
  } catch {
    return undefined
  }
}

/** Le dossier git du fil : son commit, sa branche, ses distants, et si ce commit est déjà poussé. */
export async function depotDuDossier(
  dossier: string,
  git: GitDuPoste
): Promise<{ depot: DepotDuPaquet; pousse: boolean | undefined }> {
  const commit = await essayer(git, dossier, ['rev-parse', 'HEAD'])
  const branche = await essayer(git, dossier, ['rev-parse', '--abbrev-ref', 'HEAD'])
  const lignes = (await essayer(git, dossier, ['remote', '-v'])) ?? ''
  const distants = [
    ...new Map(
      lignes
        .split(/\r?\n/)
        .map((l) => /^(\S+)\s+(.+?)\s+\(fetch\)$/.exec(l.trim()))
        .filter((m): m is RegExpExecArray => Boolean(m))
        .map((m) => [m[1], { nom: m[1], url: m[2] }] as const)
    ).values()
  ]
  const valide = commit && /^[0-9a-f]{40}$/i.test(commit) ? commit : undefined
  const contient = valide
    ? await essayer(git, dossier, ['branch', '-r', '--contains', valide])
    : undefined
  return {
    depot: {
      chemin: dossier,
      ...(valide ? { commit: valide } : {}),
      ...(branche && branche !== 'HEAD' ? { branche } : {}),
      distants
    },
    pousse: valide ? Boolean(contient) : undefined
  }
}

export interface DepsExport {
  fil: (id: string) => Conversation | undefined
  plans: () => readonly PlanDeLots[]
  depenseDuFil: (fil: string) => number | undefined
  dossierDuFil: (fil: Conversation) => string | undefined
  git: GitDuPoste
  poste: string
  maintenant: () => number
}

/** Le paquet du fil `id`, prêt à écrire ; ou pourquoi il ne peut pas l'être. */
export async function preparerExport(
  deps: DepsExport,
  id: string
): Promise<
  | { ok: true; paquet: PaquetDeFil; plan?: PlanDeLots; pousse: boolean | undefined }
  | { ok: false; raison: string }
> {
  if (!deps.fil(id)) return { ok: false, raison: `fil ${id} inconnu.` }
  const { plan, fils } = membresDuPaquet(id, deps.plans())
  const conversations = fils.map((f) => deps.fil(f)).filter((c): c is Conversation => Boolean(c))
  const chef = deps.fil(plan?.chef ?? id)
  if (!chef) return { ok: false, raison: `fil chef ${plan?.chef} introuvable : rien à exporter.` }
  const dossier = deps.dossierDuFil(chef)
  const lu = dossier ? await depotDuDossier(dossier, deps.git) : undefined
  const depenses: Record<string, number> = {}
  for (const c of conversations) {
    const usd = deps.depenseDuFil(c.id)
    if (typeof usd === 'number' && Number.isFinite(usd) && usd > 0) depenses[c.id] = usd
  }
  return {
    ok: true,
    plan,
    pousse: lu?.pousse,
    paquet: construirePaquet({
      depart: id,
      conversations,
      ...(plan ? { plan } : {}),
      ...(lu ? { dossier: lu.depot } : {}),
      depenses,
      poste: deps.poste,
      maintenant: deps.maintenant()
    })
  }
}

export const encoderPaquet = (paquet: PaquetDeFil): Promise<Buffer> =>
  ecrireGzip(Buffer.from(JSON.stringify(paquet), 'utf8'))

/** Relit un fichier exporté : gzip, ou JSON en clair (paquet décompressé à la main). */
export async function decoderPaquet(contenu: Buffer): Promise<unknown> {
  const brut = contenu[0] === 0x1f && contenu[1] === 0x8b ? await lireGzip(contenu) : contenu
  // Le BOM est retiré : sous Windows, presque tout ce qui réécrit un JSON à la main en pose un.
  return JSON.parse(brut.toString('utf8').replace(/^\uFEFF/, ''))
}

/**
 * Où en est le code du plan dans `dossier` : la branche courante contient-elle le commit noté, et
 * sinon le dépôt l'a-t-il (au besoin après un `git fetch`, qui ne touche ni l'arbre ni les branches
 * locales : seules les références des distants avancent) ?
 */
export async function etatDuCode(
  dossier: string | undefined,
  commit: string | undefined,
  git: GitDuPoste
): Promise<EtatDuCodeImporte> {
  if (!dossier || !commit) return 'inconnu'
  if ((await essayer(git, dossier, ['rev-parse', '--git-dir'])) === undefined) return 'inconnu'
  const ok = async (args: readonly string[]): Promise<boolean> =>
    (await essayer(git, dossier, args)) !== undefined
  if (await ok(['merge-base', '--is-ancestor', commit, 'HEAD'])) return 'a-jour'
  const connu = ['cat-file', '-e', `${commit}^{commit}`]
  if (await ok(connu)) return 'a-tirer'
  await essayer(git, dossier, ['fetch', '--all', '--quiet'], 120_000)
  return (await ok(connu)) ? 'a-tirer' : 'manquant'
}

export interface DepsImport {
  store: Pick<ConversationStore, 'importerFils' | 'remove'>
  coordinateur?: Pick<CoordinateurDesPlans, 'importer' | 'idDePlanLibre'>
  git: GitDuPoste
  maintenant: () => number
}

const resumeDuPlan = (plan: PlanDeLots): { titre: string; lots: number; faits: number } => ({
  titre: plan.titre,
  lots: plan.lots.length,
  faits: plan.lots.filter((l) => l.etat === 'fait').length
})

/** Fait entrer le paquet dans CE poste. `dossierLocal` : le dossier du dépôt ici. */
export async function importerPaquet(
  deps: DepsImport,
  paquet: PaquetDeFil,
  dossierLocal: string | undefined
): Promise<ResultatImportDeFil> {
  const coordinateur = deps.coordinateur
  if (paquet.plans.length && !coordinateur)
    return {
      ok: false,
      raison: 'les plans de lots ne sont pas encore démarrés : réessaie dans un instant.'
    }
  const code = await etatDuCode(dossierLocal, paquet.dossier?.commit, deps.git)
  let plans: PlanDeLots[] = []
  let ids: ReadonlyMap<string, string> = new Map()
  let fils: Conversation[]
  try {
    fils = deps.store.importerFils(
      paquet.conversations,
      (reserves) => {
        ids = reserves
        const prepare = preparerImport(paquet, {
          ids: reserves,
          ...(dossierLocal ? { dossierLocal } : {}),
          maintenant: deps.maintenant(),
          planIdLibre: (id) => coordinateur?.idDePlanLibre(id) ?? id
        })
        plans = prepare.plans
        return prepare.conversations
      },
      isConversation
    )
  } catch (erreur) {
    return { ok: false, raison: erreur instanceof Error ? erreur.message : String(erreur) }
  }
  try {
    for (const plan of plans) coordinateur?.importer(plan)
  } catch (erreur) {
    for (const fil of fils) deps.store.remove(fil.id)
    return { ok: false, raison: erreur instanceof Error ? erreur.message : String(erreur) }
  }
  const depart = ids.get(paquet.depart)
  if (!depart) return { ok: false, raison: 'fil de départ non importé.' }
  const distant = paquet.dossier?.distants[0]?.url
  return {
    ok: true,
    depart,
    fils: fils.length,
    poste: paquet.poste,
    ...(plans[0] ? { plan: resumeDuPlan(plans[0]) } : {}),
    ...(dossierLocal ? { dossier: dossierLocal } : {}),
    code,
    ...(distant ? { distant } : {})
  }
}

/**
 * Le dossier d'un collègue ICI quand personne n'est là pour le désigner (fil reçu, fil copié par
 * « Importer chez moi ») : le même chemin s'il existe, sinon un dossier de projet déjà connu de ce
 * poste qui porte le même nom ; sinon aucun, et le fil garde le chemin d'origine.
 */
export function dossierLocalSansDemander(
  chemin: string | undefined,
  dossiersConnus: readonly string[],
  existe: (chemin: string) => boolean
): string | undefined {
  if (!chemin) return undefined
  if (existe(chemin)) return chemin
  const nom = (c: string): string => basename(c.replace(/[\\/]+$/, '')).toLowerCase()
  const voulu = nom(chemin)
  return dossiersConnus.find((d) => nom(d) === voulu && existe(d))
}

/** `dossierLocalSansDemander` sur le disque de ce poste, parmi les dossiers de mes fils. */
export function dossierIciSansDemander(
  chemin: string | undefined,
  conversations: Pick<ConversationStore, 'listResumes'>
): string | undefined {
  const dossiersConnus = [
    ...new Set(conversations.listResumes().flatMap((r) => (r.projectPath ? [r.projectPath] : [])))
  ]
  return dossierLocalSansDemander(chemin, dossiersConnus, existsSync)
}

/** Ce que l'avis dit à l'arrivée d'un fil envoyé par un collègue. */
export function texteDuFilRecu(fil: FilRecu): string {
  return fil.resultat.ok
    ? `Fil « ${fil.titre} » reçu de ${fil.compte} : il est dans ta liste.`
    : `Fil « ${fil.titre} » envoyé par ${fil.compte}, non importé : ${fil.resultat.raison}`
}

/** Nom de fichier proposé : le titre du fil, sans ce que Windows refuse. */
export function nomDuFichier(titre: string): string {
  // Les caractères de contrôle (codes < 32) d'abord, puis ceux que Windows refuse dans un nom.
  const propre = Array.from(titre, (c) => (c.charCodeAt(0) < 32 ? ' ' : c))
    .join('')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .trim()
  return `${propre || 'fil'}.${EXTENSION_DU_PAQUET}`
}

export function registerExportDeFilIpc(
  ctx: ContexteIpcChat,
  deps: {
    suiviDesPlans: SuiviDesPlans
    /** Le dossier du Board : c'est par lui qu'un fil part chez un collègue choisi. */
    dossierDuBoard: Pick<DossierDuBoard, 'etat'>
  }
): void {
  const { appDataRoot, broadcast, os, pickPath, pickSavePath } = ctx
  const plans = (): readonly PlanDeLots[] => deps.suiviDesPlans.coordinateur?.plans() ?? []
  const depsImport = (): DepsImport => ({
    store: os.conversations,
    ...(deps.suiviDesPlans.coordinateur ? { coordinateur: deps.suiviDesPlans.coordinateur } : {}),
    git: gitDuPoste,
    maintenant: () => Date.now()
  })
  const choisirUnFichierExporte = (sender: Electron.WebContents): Promise<string | null> =>
    pickPath(sender, 'openFile', [
      { name: 'Fil exporté par Autowin', extensions: [EXTENSION_DU_PAQUET, 'json'] }
    ])
  const lire = async (
    contenu: Buffer
  ): Promise<{ ok: true; paquet: PaquetDeFil } | { ok: false; erreur: string }> => {
    try {
      return lirePaquet(await decoderPaquet(contenu))
    } catch {
      return { ok: false, erreur: 'ce fichier n’est pas un fil exporté par Autowin.' }
    }
  }

  // Les fils envoyés par un collègue entrent ici sans rien demander ; les miens partent chez lui.
  const filsEnvoyes = creerFilsEnvoyesEntrePostes({
    // Même dossier et même sous-dossier que `board.json` : c'est là que les collègues me lisent.
    ou: () => {
      const { dossier, cible } = deps.dossierDuBoard.etat()
      return dossier && cible ? { dossier, poste: basename(cible) } : null
    },
    donnees: ensureAutowinAppData(appDataRoot),
    lire,
    importer: (paquet) =>
      importerPaquet(
        depsImport(),
        paquet,
        dossierIciSansDemander(paquet.dossier?.chemin, os.conversations)
      ),
    // Un plan reçu avant que les plans de lots soient démarrés attend la relève suivante.
    pret: () => Boolean(deps.suiviDesPlans.coordinateur),
    recu: (fil) => {
      if (fil.resultat.ok) {
        broadcast({ type: 'refresh', scope: 'conversations' })
        broadcast({ type: 'refresh', scope: 'plans-de-lots' })
      }
      broadcast({ type: 'toast', text: texteDuFilRecu(fil) })
    }
  })
  void os.conversations.archivesChargees.catch(() => undefined).then(() => filsEnvoyes.demarrer())

  ipcMain.handle(
    'os:fils:envoyer-a-un-collegue',
    async (event, compte: unknown): Promise<ResultatDEnvoiDeFil> => {
      assertTrustedRendererSender(event, 'Envoi de fil à un collègue')
      const choisi = await choisirUnFichierExporte(event.sender)
      if (!choisi) return { ok: false, raison: 'annulé' }
      let contenu: Buffer
      try {
        contenu = await readFile(choisi)
      } catch {
        return { ok: false, raison: `fichier illisible : ${basename(choisi)}.` }
      }
      // Le compte est revalidé sur sa forme : aucun chemin ne sort de mon sous-dossier.
      return filsEnvoyes.envoyer(compte, contenu)
    }
  )

  ipcMain.handle(
    'os:fils:exporter',
    async (event, rawId: unknown): Promise<ResultatExportDeFil> => {
      assertTrustedRendererSender(event, 'Export de fil')
      const id = guardString(rawId, 'conversationId')
      const pret = await preparerExport(
        {
          fil: (f) => os.conversations.get(f),
          plans,
          depenseDuFil: (f) => os.cost.depenseDuFil(f),
          dossierDuFil: (f) => dossierDuFilOuvertPar(f),
          git: gitDuPoste,
          poste: userInfo().username,
          maintenant: () => Date.now()
        },
        id
      )
      if (!pret.ok) return pret
      const dossierParDefaut = join(app.getPath('documents'), 'Autowin')
      await mkdir(dossierParDefaut, { recursive: true }).catch(() => undefined)
      const titre = os.conversations.get(pret.paquet.plans[0]?.chef ?? id)?.title ?? id
      const cible = await pickSavePath(event.sender, join(dossierParDefaut, nomDuFichier(titre)))
      if (!cible) return { ok: false, raison: 'annulé' }
      await writeFile(cible, await encoderPaquet(pret.paquet))
      return {
        ok: true,
        chemin: cible,
        fils: pret.paquet.conversations.length,
        ...(pret.plan ? { plan: resumeDuPlan(pret.plan) } : {}),
        nonPublies: lotsNonPublies(pret.plan).map((l) => ({ rang: l.rang, titre: l.titre })),
        ...(pret.paquet.dossier?.commit ? { commit: pret.paquet.dossier.commit.slice(0, 8) } : {}),
        ...(pret.pousse === false ? { nonPousse: true } : {})
      }
    }
  )

  ipcMain.handle('os:fils:importer', async (event): Promise<ResultatImportDeFil> => {
    assertTrustedRendererSender(event, 'Import de fil')
    const choisi = await choisirUnFichierExporte(event.sender)
    if (!choisi) return { ok: false, raison: 'annulé' }
    let lecture: ReturnType<typeof lirePaquet>
    try {
      lecture = lirePaquet(await decoderPaquet(await readFile(choisi)))
    } catch {
      return { ok: false, raison: `fichier illisible : ${basename(choisi)}.` }
    }
    if (!lecture.ok) return { ok: false, raison: lecture.erreur }
    const paquet = lecture.paquet
    let dossierLocal: string | undefined
    if (paquet.dossier) {
      // Même chemin ici : c'est lui. Sinon le collègue dit où est SON dossier.
      if (existsSync(paquet.dossier.chemin)) dossierLocal = paquet.dossier.chemin
      else {
        const nom = basename(paquet.dossier.chemin)
        const distant = paquet.dossier.distants[0]?.url
        dossierLocal =
          (await pickPath(
            event.sender,
            'openDirectory',
            undefined,
            `Où est le dossier « ${nom} » sur ce poste ?`
          )) ?? undefined
        if (!dossierLocal)
          return {
            ok: false,
            raison: `import annulé : il faut le dossier « ${nom} » sur ce poste${distant ? ` (clone-le depuis ${distant})` : ''}.`
          }
      }
    }
    const resultat = await importerPaquet(depsImport(), paquet, dossierLocal)
    if (resultat.ok) {
      broadcast({ type: 'refresh', scope: 'conversations' })
      broadcast({ type: 'refresh', scope: 'plans-de-lots' })
    }
    return resultat
  })
}
