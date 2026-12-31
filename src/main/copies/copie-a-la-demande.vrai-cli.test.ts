import { spawnSync } from 'node:child_process'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../fichiers/fs-supprimer'
import { scriptHookGardes } from '../../shared/garde-git-destructeur'
import { refusReglageProd } from '../prod/prod-run-guard'
import {
  avecGardeEcriture,
  gardeEcritureDuLancement,
  reglagesCliAutowin
} from '../providers/claude'
import { FluxClaude } from '../providers/claude-evenements'
import {
  cliAuMoins,
  jouerLeVraiCli,
  VERSION,
  type AppelDuModele
} from '../providers/vrai-cli.harness'
import { recoverDetachedProviderResult } from '../runs/run-reattach'
import { writeSurvivableExit } from '../runs/stdout-journal'
import { armerCopieALaDemande, inscrireCopieALaDemande } from './copie-a-la-demande-app'

/**
 * LA PREMIÈRE ÉCRITURE D'UN FIL NE SE RETAPE PLUS, prouvé sur le VRAI CLI : c'est lui qui suit, ou non, le
 * chemin rendu par le contrôle. S'il cessait de le suivre, le fichier tomberait sans un mot dans le dossier
 * partagé : ce test est ce qui le dirait après une mise à jour du CLI.
 */
const nettoyer: Array<() => void> = []
afterEach(() => {
  for (const f of nettoyer.splice(0).reverse()) f()
})

const MOD = resolve(__dirname, '..', '..', '..', 'mods', 'autowin')

/** Un tour parti sans copie dans le dossier partagé ; sa copie s'ouvre sur une photo de ce dossier. */
async function tour(
  appels: (chemins: { depot: string; copie: string }) => AppelDuModele[],
  options: { autreGarde?: string; pendantLOuverture?: (copie: string) => void } = {}
) {
  // Préfixe des réglages d'agent : le nettoyeur de fin de suite l'épargne pendant qu'une autre suite tourne.
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'autowin-os-settings-')))
  nettoyer.push(() => supprimerArbre(dir))
  const depot = join(dir, 'depot')
  mkdirSync(join(depot, 'src'), { recursive: true })
  writeFileSync(join(depot, '.gitignore'), '.autowin-data/\n')
  writeFileSync(join(depot, 'src', 'a.ts'), 'export const a = 1\n')
  spawnSync('git', ['init', '-q'], { cwd: depot })
  const copie = join(depot, '.autowin-data', 'autowin-os', 'copies-de-taches', 'conv-cli')
  let ouvertures = 0
  nettoyer.push(
    inscrireCopieALaDemande('conv-cli', {
      depot,
      ouvrir: async () => {
        ouvertures++
        mkdirSync(copie, { recursive: true })
        cpSync(join(depot, 'src'), join(copie, 'src'), { recursive: true })
        options.pendantLOuverture?.(copie)
        return { ok: true, chemin: copie }
      }
    })
  )
  const garde = join(dir, 'garde.mjs')
  writeFileSync(garde, scriptHookGardes(refusReglageProd))
  let autre: string | undefined
  if (options.autreGarde) {
    autre = join(dir, 'autre-garde.mjs')
    writeFileSync(autre, options.autreGarde)
  }
  const settings = join(dir, 'settings.json')
  const reglages = avecGardeEcriture(
    reglagesCliAutowin(garde, autre),
    await gardeEcritureDuLancement(dir, MOD)
  )
  writeFileSync(settings, JSON.stringify(reglages))
  nettoyer.push(
    await armerCopieALaDemande({
      dossier: dir,
      conversationId: 'conv-cli',
      cwd: depot,
      intervalleMs: 20
    })
  )
  const demandes = appels({ depot, copie })
  const { resultats, sortie } = await jouerLeVraiCli({
    dir,
    settings,
    cwd: depot,
    outils: 'Read,Edit,Write,Bash',
    gitBash: true,
    appels: () => demandes
  })
  expect(resultats, sortie.slice(-2000)).toHaveLength(demandes.length)
  const lu = (racine: string, nom: string): string | undefined =>
    existsSync(join(racine, nom)) ? readFileSync(join(racine, nom), 'utf8') : undefined
  return {
    dernier: resultats[resultats.length - 1],
    texte: JSON.stringify(resultats[resultats.length - 1].content),
    partage: (nom: string) => lu(depot, nom),
    dansLaCopie: (nom: string) => lu(copie, nom),
    copie,
    ouvertures,
    sortie,
    dir
  }
}

describe.skipIf(!cliAuMoins(2, 1, 295))(`vrai CLI ${VERSION?.[0] ?? '(introuvable)'}`, () => {
  it('un fichier neuf part dans la copie du premier coup, dossier compris', async () => {
    const t = await tour(({ depot }) => [
      {
        name: 'Write',
        input: { file_path: join(depot, 'src', 'neuf', 'b.ts'), content: 'export const b = 2\n' }
      }
    ])
    expect(t.dernier.is_error, t.texte).not.toBe(true)
    expect(t.dansLaCopie('src/neuf/b.ts')).toBe('export const b = 2\n')
    expect(t.partage('src/neuf/b.ts')).toBeUndefined()
    expect(t.ouvertures).toBe(1)
    // Le modèle sait où son fichier est allé.
    expect(t.texte).toContain('copies-de-taches')

    // L'app retient le fichier là où il EST. L'appel du modèle, dans la sortie du CLI, nomme encore le
    // dossier partagé : lu tel quel, ce fil passerait pour l'auteur d'un fichier qu'il n'y a pas écrit.
    const attendu = join(t.copie, 'src', 'neuf', 'b.ts')
    const flux = new FluxClaude(
      { opts: {} as never, workflow: false, configDesEtapes: {} },
      {
        diffuser: () => undefined,
        tenirEnVie: () => undefined,
        armerFin: () => undefined,
        interrompre: () => undefined
      }
    )
    flux.lire(t.sortie)
    expect(flux.preuves.find((p) => p.type === 'Write')?.path).toBe(attendu)

    // Même lecture après un redémarrage de l'app, depuis le journal de l'appel.
    const journal = join(t.dir, 'appel.stdout.jsonl')
    writeFileSync(journal, t.sortie)
    writeSurvivableExit(journal, 0)
    const reprise = recoverDetachedProviderResult('claude', journal)
    expect(reprise?.executionEvidence?.find((p) => p.type === 'Write')?.path).toBe(attendu)
  }, 60_000)

  it('modifier un fichier qui existe reste refusé : il se relit d’abord dans la copie', async () => {
    const t = await tour(({ depot }) => [
      { name: 'Read', input: { file_path: join(depot, 'src', 'a.ts') } },
      {
        name: 'Edit',
        input: { file_path: join(depot, 'src', 'a.ts'), old_string: 'a = 1', new_string: 'a = 2' }
      }
    ])
    expect(t.dernier.is_error).toBe(true)
    expect(t.texte).toContain('relis-le là')
    expect(t.dansLaCopie('src/a.ts')).toBe('export const a = 1\n')
    expect(t.partage('src/a.ts')).toBe('export const a = 1\n')
  }, 60_000)

  it('un fichier apparu entre-temps dans la copie n’est jamais écrasé', async () => {
    const t = await tour(
      ({ depot }) => [
        { name: 'Write', input: { file_path: join(depot, 'src', 'b.ts'), content: 'neuf' } }
      ],
      { pendantLOuverture: (copie) => writeFileSync(join(copie, 'src', 'b.ts'), 'déjà là') }
    )
    expect(t.dernier.is_error).toBe(true)
    expect(t.dansLaCopie('src/b.ts')).toBe('déjà là')
    expect(t.partage('src/b.ts')).toBeUndefined()
  }, 60_000)

  it('le refus d’une AUTRE garde l’emporte : rien n’est écrit, ni ici ni là', async () => {
    const t = await tour(
      ({ depot }) => [
        { name: 'Write', input: { file_path: join(depot, 'src', 'b.ts'), content: 'x' } }
      ],
      {
        autreGarde:
          "process.stdout.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: 'refus de l’autre garde' } }))\n"
      }
    )
    expect(t.dernier.is_error).toBe(true)
    expect(t.texte).toContain('refus de l’autre garde')
    expect(t.dansLaCopie('src/b.ts')).toBeUndefined()
    expect(t.partage('src/b.ts')).toBeUndefined()
  }, 60_000)

  it('une commande du terminal reste refusée : elle peut écrire à plusieurs endroits', async () => {
    const t = await tour(() => [{ name: 'Bash', input: { command: 'echo x > src/b.ts' } }])
    expect(t.dernier.is_error).toBe(true)
    expect(t.texte).toContain('Relance cette commande depuis la copie')
    expect(t.partage('src/b.ts')).toBeUndefined()
  }, 60_000)
})
