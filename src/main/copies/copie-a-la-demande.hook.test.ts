import * as cp from 'node:child_process'
import { spawn, spawnSync } from 'node:child_process'
import * as fs from 'node:fs'
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as path from 'node:path'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { attendreQue } from '../fichiers/attendre-que.test-helpers'
import {
  NOM_CONF_COPIE_A_LA_DEMANDE,
  NOM_REPONSE_DE_COPIE,
  cibleDEcritureDansLeDepot,
  copieAvantLEcriture,
  copieAvantLEcritureSurDisque
} from '../../shared/copie-a-la-demande'
import { scriptHookGardes } from '../../shared/garde-git-destructeur'
import { NOM_DOSSIER_GROW, nomDuFichierGrow } from '../../shared/garde-grow-avant-travail'
import { decouperHeredocs } from '../../shared/heredocs'
import { refusReglageProd } from '../prod/prod-run-guard'
import { ensureAutowinAppData } from '../app/app-data'
import { armerCopieALaDemande, inscrireCopieALaDemande } from './copie-a-la-demande-app'

/*
 * LE VRAI SCRIPT DU CONTRÔLE, LE VRAI GUET DE L'APP. Rapport de défaut : la copie s'ouvrait au
 * début du tour, même pour « resume cette video ». Ici, le tour part sans copie ; la copie s'ouvre
 * à la première écriture dans le code du dépôt, une seule fois, et l'agent est renvoyé dedans.
 */
const nettoyer: Array<() => void> = []
afterEach(() => {
  for (const f of nettoyer.splice(0)) f()
})

function banc(conversationId: string, salesAuDebut?: string[]) {
  const racine = realpathSync.native(mkdtempSync(join(tmpdir(), 'copie-demande-hook-')))
  nettoyer.push(() => supprimerArbre(racine))
  const depot = join(racine, 'depot')
  mkdirSync(join(depot, 'src'), { recursive: true })
  writeFileSync(join(depot, '.gitignore'), '.autowin-data/\n', 'utf8')
  writeFileSync(join(depot, 'src', 'a.ts'), 'export const a = 1\n', 'utf8')
  spawnSync('git', ['init', '-q'], { cwd: depot })
  const lancement = join(racine, 'reglages')
  mkdirSync(lancement)
  const script = join(lancement, 'garde.mjs')
  writeFileSync(script, scriptHookGardes(refusReglageProd), 'utf8')
  const copie = join(depot, '.autowin-data', 'copies-de-taches', conversationId)
  let ouvertures = 0
  const retirer = inscrireCopieALaDemande(conversationId, {
    depot,
    salesAuDebut,
    ouvrir: async () => {
      ouvertures++
      mkdirSync(join(copie, 'src'), { recursive: true })
      return { ok: true, chemin: copie }
    }
  })
  nettoyer.push(retirer)
  const controle = (entree: Record<string, unknown>): Promise<string> =>
    new Promise((resolve) => {
      const enfant = spawn(process.execPath, [script])
      let sortie = ''
      enfant.stdout.on('data', (b) => (sortie += b))
      enfant.on('close', () => resolve(sortie))
      enfant.stdin.end(JSON.stringify({ cwd: depot, ...entree }))
    })
  const fiche = (): boolean =>
    existsSync(join(ensureAutowinAppData(), 'copies-a-la-demande', `${conversationId}.json`))
  return { depot, copie, lancement, controle, fiche, ouvertures: () => ouvertures }
}

describe('l’app redémarre pendant le tour, le CLI continue', () => {
  /** Arme un lancement, puis fait mourir l'app : son guet s'arrête et sa mémoire part, le disque reste. */
  async function armerPuisRedemarrer(conversationId: string) {
    const b = banc(conversationId, ['deja.ts'])
    const guets = vi.spyOn(globalThis, 'setInterval')
    await armerCopieALaDemande({
      dossier: b.lancement,
      conversationId,
      cwd: b.depot,
      intervalleMs: 20
    })
    for (const { value } of guets.mock.results) clearInterval(value)
    guets.mockRestore()
    // Une attente courte : sans réponse, le contrôle tient sinon 150 s avant de refuser.
    const conf = join(b.lancement, NOM_CONF_COPIE_A_LA_DEMANDE)
    writeFileSync(
      conf,
      JSON.stringify({ ...JSON.parse(fs.readFileSync(conf, 'utf8')), attenteMs: 5_000 })
    )
    vi.resetModules()
    const app = await import('./copie-a-la-demande-app')
    const ouvrir = vi.fn(async () => ({ ok: true as const, chemin: b.copie }))
    const ecrire = async (): Promise<string | undefined> =>
      refus(
        await b.controle({
          tool_name: 'Edit',
          tool_input: { file_path: join(b.depot, 'src', 'a.ts') }
        })
      )
    return { ...b, app, ouvrir, ecrire }
  }

  it('sans reprise, chaque écriture est refusée ; avec elle, l’agent reçoit sa copie', async () => {
    const b = await armerPuisRedemarrer('conv-redemarre')
    expect(await b.ecrire()).toContain("est en train de s'ouvrir")

    const arreter = await b.app.reprendreCopieALaDemande({
      conversationId: 'conv-redemarre',
      ouvrir: b.ouvrir,
      intervalleMs: 20
    })
    nettoyer.push(arreter)
    // La demande faite pendant la coupure est servie, et l'écriture suivante connaît la copie.
    await attendreQue(() => existsSync(join(b.lancement, NOM_REPONSE_DE_COPIE)))
    expect(await b.ecrire()).toContain(join(b.copie, 'src', 'a.ts'))
    expect(b.ouvrir).toHaveBeenCalledExactlyOnceWith(b.depot, ['deja.ts'])
    expect(b.ouvertures()).toBe(0)

    // Le CLI fini, plus rien à reprendre : un autre démarrage ne rouvre rien.
    arreter()
    await attendreQue(() => !b.fiche())
    expect(b.app.copieALaDemandeInscrite('conv-redemarre')).toBe(false)
  })

  it('un tour plus récent du même fil garde la main', async () => {
    const b = await armerPuisRedemarrer('conv-recent')
    nettoyer.push(
      b.app.inscrireCopieALaDemande('conv-recent', { depot: b.depot, ouvrir: b.ouvrir })
    )
    const arreter = await b.app.reprendreCopieALaDemande({
      conversationId: 'conv-recent',
      ouvrir: b.ouvrir
    })
    arreter()
    expect(b.app.copieALaDemandeInscrite('conv-recent')).toBe(true)
  })

  it('le dossier du lancement est parti : rien n’est repris, la fiche s’efface', async () => {
    const b = await armerPuisRedemarrer('conv-parti')
    supprimerArbre(b.lancement)
    await b.app.reprendreCopieALaDemande({ conversationId: 'conv-parti', ouvrir: b.ouvrir })
    expect(b.app.copieALaDemandeInscrite('conv-parti')).toBe(false)
    expect(b.fiche()).toBe(false)
  })
})

/** `src/a.ts`, `src/b.ts` et `src/propre.ts` commités : ce qui change ensuite est du travail en attente. */
function commiterLaBase(depot: string): void {
  writeFileSync(join(depot, 'src', 'b.ts'), 'export const b = 1\n', 'utf8')
  writeFileSync(join(depot, 'src', 'propre.ts'), 'export const p = 1\n', 'utf8')
  for (const args of [
    ['add', '.'],
    ['commit', '-qm', 'base']
  ]) {
    const r = spawnSync('git', ['-c', 'user.email=banc@local', '-c', 'user.name=banc', ...args], {
      cwd: depot,
      encoding: 'utf8'
    })
    if (r.status !== 0) throw new Error(`git ${args[0]} : ${r.stderr}`)
  }
}

const refus = (sortie: string): string | undefined =>
  sortie ? JSON.parse(sortie).hookSpecificOutput?.permissionDecisionReason : undefined

describe('le contrôle ouvre la copie juste avant la première écriture', () => {
  it('sans guet armé (le comportement d’avant), l’écriture dans le dossier partagé passait', async () => {
    const { depot, controle } = banc('conv-avant')
    const sortie = await controle({
      tool_name: 'Edit',
      tool_input: { file_path: join(depot, 'src', 'a.ts') }
    })
    expect(refus(sortie)).toBeUndefined()
  })

  it('une lecture n’ouvre rien ; la première écriture ouvre la copie une fois et renvoie l’agent dedans', async () => {
    const b = banc('conv-T')
    const arreter = await armerCopieALaDemande({
      dossier: b.lancement,
      conversationId: 'conv-T',
      cwd: b.depot,
      intervalleMs: 20
    })
    nettoyer.push(arreter)
    expect(
      refus(await b.controle({ tool_name: 'Bash', tool_input: { command: 'git status' } }))
    ).toBeUndefined()
    expect(
      refus(
        await b.controle({
          tool_name: 'Read',
          tool_input: { file_path: join(b.depot, 'src', 'a.ts') }
        })
      )
    ).toBeUndefined()
    expect(b.ouvertures()).toBe(0)

    const motif = refus(
      await b.controle({
        tool_name: 'Edit',
        tool_input: { file_path: join(b.depot, 'src', 'a.ts') }
      })
    )
    expect(motif).toContain('ouverte juste avant cette première modification')
    expect(motif).toContain(join(b.copie, 'src', 'a.ts'))
    expect(b.ouvertures()).toBe(1)

    // Le geste refait dans la copie passe ; une autre écriture dans le partagé est renvoyée, sans rouvrir.
    expect(
      refus(
        await b.controle({
          tool_name: 'Edit',
          tool_input: { file_path: join(b.copie, 'src', 'a.ts') }
        })
      )
    ).toBeUndefined()
    expect(
      refus(await b.controle({ tool_name: 'Bash', tool_input: { command: 'echo x > src/b.ts' } }))
    ).toContain(`cd "${b.copie}"`)
    expect(b.ouvertures()).toBe(1)
  })

  describe('un fichier neuf part dans la copie sans être retapé', () => {
    /** La clé d'un fichier dans le registre des réservations. */
    const cle = (chemin: string): string => {
      const barres = chemin.replace(/\\/g, '/')
      return process.platform === 'win32' ? barres.toLowerCase() : barres
    }
    const armer = async (fil: string) => {
      const b = banc(fil)
      nettoyer.push(
        await armerCopieALaDemande({
          dossier: b.lancement,
          conversationId: fil,
          cwd: b.depot,
          intervalleMs: 20
        })
      )
      const registre = join(b.lancement, 'reservations.json')
      writeFileSync(join(b.lancement, 'reservation.json'), JSON.stringify({ fil, registre }))
      const ecrire = async () => {
        const sortie = await b.controle({
          tool_name: 'Write',
          tool_input: { file_path: join(b.depot, 'src', 'neuf.ts'), content: 'x' }
        })
        return sortie ? JSON.parse(sortie).hookSpecificOutput : undefined
      }
      return { ...b, registre, ecrire, voulu: join(b.copie, 'src', 'neuf.ts') }
    }

    it('l’appel garde son contenu, change d’adresse, et ne reçoit aucune autorisation de plus', async () => {
      const b = await armer('conv-neuf')
      const rendu = await b.ecrire()
      expect(rendu.updatedInput).toEqual({ file_path: b.voulu, content: 'x' })
      expect(rendu.permissionDecision).toBeUndefined()
      expect(rendu.additionalContext).toContain(b.voulu)
      // La réservation entre fils porte sur le fichier écrit, pas sur celui du dossier partagé.
      const reserves = Object.keys(JSON.parse(fs.readFileSync(b.registre, 'utf8')))
      expect(reserves).toEqual([cle(b.voulu)])
    })

    it('les fichiers changés sans auteur sûr sont nommés à l’agent, comme dans un refus', async () => {
      const b = await armer('conv-sans-auteur')
      writeFileSync(
        join(b.lancement, NOM_REPONSE_DE_COPIE),
        JSON.stringify({ ok: true, chemin: b.copie, sansAuteur: ['src/douteux.ts'] })
      )
      const rendu = await b.ecrire()
      expect(rendu.updatedInput.file_path).toBe(b.voulu)
      expect(rendu.additionalContext).toContain('src/douteux.ts')
    })

    it('une garde qui refuse d’abord l’emporte, sans ouvrir de copie', async () => {
      const b = await armer('conv-grow')
      const attente = join(b.lancement, NOM_DOSSIER_GROW)
      mkdirSync(attente)
      writeFileSync(join(attente, nomDuFichierGrow('conv-grow')), '')
      const rendu = await b.ecrire()
      expect(rendu.permissionDecision).toBe('deny')
      expect(rendu.updatedInput).toBeUndefined()
      expect(b.ouvertures()).toBe(0)
    })

    it('un CLI qui n’a pas annoncé suivre une redirection est refusé, comme avant', async () => {
      const b = await armer('conv-ancien')
      const fichier = join(b.lancement, NOM_CONF_COPIE_A_LA_DEMANDE)
      const conf = JSON.parse(fs.readFileSync(fichier, 'utf8'))
      delete conf.redirige
      writeFileSync(fichier, JSON.stringify(conf))
      const rendu = await b.ecrire()
      expect(rendu.permissionDecision).toBe('deny')
      expect(rendu.updatedInput).toBeUndefined()
    })
  })

  // Rejeu du refus reçu par un fil à qui l'on demandait de commiter ses fichiers finis : même forme de
  // commande, vrai dépôt git. Le contrôle doit la laisser passer, sans ouvrir de copie.
  it('commiter des fichiers nommés, modifiés avant le tour, passe sans ouvrir de copie', async () => {
    const b = banc('conv-W')
    commiterLaBase(b.depot)
    writeFileSync(join(b.depot, 'src', 'a.ts'), 'export const a = 2\n', 'utf8')
    writeFileSync(join(b.depot, 'src', 'b.ts'), 'export const b = 2\n', 'utf8')
    nettoyer.push(
      await armerCopieALaDemande({
        dossier: b.lancement,
        conversationId: 'conv-W',
        cwd: b.depot,
        intervalleMs: 20
      })
    )
    const juger = async (command: string): Promise<string | undefined> =>
      refus(await b.controle({ tool_name: 'Bash', tool_input: { command } }))
    expect(
      await juger(
        'cat > "$TEMP/msg.txt" <<\'E\'\nfix: l\'espace "de trop" (essai)\n\n- rien -a\nE\n' +
          'F="src/a.ts src/b.ts"\ngit commit -F "$(cygpath -m "$TEMP/msg.txt")" -- $F; echo "exit $?"'
      )
    ).toBeUndefined()
    expect(b.ouvertures()).toBe(0)
    expect(await juger('git commit -am x')).toContain(b.copie)
    expect(b.ouvertures()).toBe(1)
  })

  it('un second lancement du même tour connaît déjà la copie : aucune nouvelle ouverture', async () => {
    const b = banc('conv-U')
    nettoyer.push(
      await armerCopieALaDemande({
        dossier: b.lancement,
        conversationId: 'conv-U',
        cwd: b.depot,
        intervalleMs: 20
      })
    )
    await b.controle({
      tool_name: 'Write',
      tool_input: { file_path: join(b.depot, 'src', 'n.ts') }
    })
    const second = join(b.depot, '..', 'reglages-2')
    mkdirSync(second)
    writeFileSync(join(second, 'garde.mjs'), scriptHookGardes(refusReglageProd), 'utf8')
    nettoyer.push(
      await armerCopieALaDemande({ dossier: second, conversationId: 'conv-U', cwd: b.depot })
    )
    expect(existsSync(join(second, 'copie-ouverte.json'))).toBe(true)
    expect(b.ouvertures()).toBe(1)
  })

  it('un lancement qui travaille déjà ailleurs que dans le dépôt partagé n’est pas armé', async () => {
    const b = banc('conv-V')
    nettoyer.push(
      await armerCopieALaDemande({ dossier: b.lancement, conversationId: 'conv-V', cwd: b.copie })
    )
    expect(existsSync(join(b.lancement, 'copie-a-la-demande.json'))).toBe(false)
  })
})

/*
 * CE QUE GIT DIT D'UN FICHIER NOMMÉ. Le même contrôle, sans processus à lancer : la copie est déjà
 * ouverte, seul le vrai git répond.
 */
describe('ranger un fichier déjà modifié : la réponse vient du vrai git', () => {
  it('un fichier modifié, neuf ou supprimé se range ; un fichier propre ou un dossier, non', () => {
    const { depot, copie, lancement } = banc('conv-X')
    commiterLaBase(depot)
    writeFileSync(join(depot, 'src', 'a.ts'), 'export const a = 2\n', 'utf8')
    writeFileSync(join(depot, 'src', 'né ici.ts'), 'export const n = 1\n', 'utf8')
    mkdirSync(join(depot, 'neuf'))
    writeFileSync(join(depot, 'neuf', 'c.ts'), 'export const c = 1\n', 'utf8')
    rmSync(join(depot, 'src', 'b.ts'))
    const reponse = join(lancement, 'copie-ouverte.json')
    writeFileSync(reponse, JSON.stringify({ ok: true, chemin: copie }), 'utf8')
    const juger = (shell: string): string | undefined =>
      copieAvantLEcritureSurDisque(
        [{ outil: 'Bash', chemin: '', shell, cwd: depot }],
        { depot, demande: join(lancement, 'copie-demandee.json'), reponse },
        { fs, path, cp, decoupeHeredocs: decouperHeredocs },
        cibleDEcritureDansLeDepot,
        copieAvantLEcriture
      )
    for (const passe of [
      'git commit -m x -- src/a.ts src/b.ts',
      'git add "src/né ici.ts" && git commit -m x -- "src/né ici.ts"',
      'cd neuf && git add c.ts'
    ])
      expect(juger(passe), passe).toBeUndefined()
    for (const renvoye of [
      'git commit -m x -- src/propre.ts',
      'git commit -m x -- src/a.ts src/propre.ts',
      'git commit -m x -- src/absent.ts',
      // Un dossier, même s'il ne contient qu'une seule modification.
      'git commit -m x -- src',
      'git add neuf',
      'git add neuf/'
    ])
      expect(juger(renvoye), renvoye).toContain(copie)
  })
})
