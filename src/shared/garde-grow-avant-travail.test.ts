import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { supprimerArbre } from '../main/fichiers/fs-supprimer'
import { configureAutowinAppDataBase } from '../main/app/app-data'
import {
  ajoutGrowPourLeRun,
  bilanGrowAttendu,
  enregistrerBilanGrow,
  exigerBilanGrow,
  oublierBilanGrow
} from '../main/chat/grow-avant-travail'
import { CATALOG } from '../main/commands/commands'
import { cheminRegistreReservations } from '../main/fichiers/reservation-fichiers-app'
import { bilanSansManque } from '../main/__fixtures__/bilan-grow'
import { refusReglageProd } from '../main/prod/prod-run-guard'
import { FAMILLES_GROW } from './garde-grow-avant-travail'
import { scriptHookGardes } from './garde-git-destructeur'

/**
 * GROW D'ABORD, LE TRAVAIL ENSUITE — tenu par le code. Le VRAI script de contrôle tourne ici comme le
 * CLI le lance avant chaque outil, dans un vrai dépôt git, avec le vrai fichier posé par l'app.
 */
const DEPOT = resolve(__dirname, '../..')
const FIL = 'conv-grow-verrou'
const BILAN = bilanSansManque()
let racine = ''
let depot = ''
let script = ''

beforeAll(() => {
  racine = mkdtempSync(join(tmpdir(), 'grow-verrou-'))
  configureAutowinAppDataBase(racine)
  depot = join(racine, 'depot')
  mkdirSync(depot)
  spawnSync('git', ['init', '-q', depot])
  const gardes = join(racine, 'gardes')
  mkdirSync(gardes)
  script = join(gardes, 'garde.mjs')
  writeFileSync(script, scriptHookGardes(refusReglageProd), 'utf8')
  writeFileSync(
    join(gardes, 'reservation.json'),
    JSON.stringify({ fil: FIL, registre: cheminRegistreReservations() })
  )
})
afterAll(() => {
  configureAutowinAppDataBase(undefined)
  supprimerArbre(racine)
})
beforeEach(() => exigerBilanGrow(FIL))

function motif(
  outil: string,
  tool_input: Record<string, unknown>,
  etapeDeRun = false
): string | undefined {
  const env: NodeJS.ProcessEnv = { ...process.env }
  delete env.AUTOWIN_CONVERSATION_ID
  if (etapeDeRun) env.AUTOWIN_CONVERSATION_ID = FIL
  const sortie = spawnSync(process.execPath, [script], {
    input: JSON.stringify({ tool_name: outil, tool_input, cwd: depot }),
    encoding: 'utf8',
    env
  }).stdout
  return sortie ? JSON.parse(sortie).hookSpecificOutput?.permissionDecisionReason : undefined
}

describe('verrou grow : la première modification attend le bilan', () => {
  it.each([
    ['Edit', { file_path: 'a.ts', old_string: 'a', new_string: 'b' }],
    ['Write', { file_path: 'a.ts', content: 'x' }],
    ['Bash', { command: 'echo x > a.ts' }],
    ['PowerShell', { command: 'Set-Content -Path a.ts -Value x' }],
    ['mcp__autowin__plan_de_lots', { action: 'deposer', plan: { lots: [] } }],
    ['mcp__autowin__plan_de_lots', { plan: { lots: [] } }]
  ])('refuse %s %j et nomme l’outil à appeler', (outil, entree) => {
    expect(motif(outil, entree)).toMatch(/grow_bilan/)
  })

  it.each([
    ['Read', { file_path: 'a.ts' }],
    ['Bash', { command: 'git status --short && grep -rn grow src 2>/dev/null' }],
    ['mcp__autowin__plan_de_lots', { action: 'etat' }],
    ['mcp__autowin__grow_bilan', BILAN]
  ])('laisse passer %s : le balayage a besoin de lire', (outil, entree) => {
    expect(motif(outil, entree)).toBeUndefined()
  })

  it('une fois le bilan rendu, la modification passe', () => {
    expect(motif('Write', { file_path: 'b.ts', content: 'x' })).toMatch(/grow_bilan/)
    enregistrerBilanGrow(FIL, BILAN)
    expect(motif('Write', { file_path: 'b.ts', content: 'x' })).toBeUndefined()
  })

  it('tour sans grow (question) → aucun verrou', () => {
    oublierBilanGrow(FIL)
    expect(motif('Write', { file_path: 'c.ts', content: 'x' })).toBeUndefined()
  })

  it('une étape de run du même fil n’est pas bloquée : elle n’a pas l’outil', () => {
    expect(motif('Write', { file_path: 'd.ts', content: 'x' }, true)).toBeUndefined()
  })
})

describe('le bilan doit être LARGE', () => {
  const avec = (id: string, constat: string | undefined): Record<string, unknown> => ({
    constats: {
      ...Object.fromEntries(FAMILLES_GROW.map((f) => [f.id, 'rien : pas pour cette demande'])),
      [id]: constat
    },
    retenu: BILAN.retenu
  })

  it('une famille absente ou bâclée est refusée, et le verrou reste', () => {
    for (const famille of FAMILLES_GROW) {
      expect(() => enregistrerBilanGrow(FIL, avec(famille.id, undefined))).toThrow(famille.id)
      expect(() => enregistrerBilanGrow(FIL, avec(famille.id, 'ok'))).toThrow(famille.id)
    }
    expect(() => enregistrerBilanGrow(FIL, { ...BILAN, retenu: '' })).toThrow(/retenu/)
    expect(() => enregistrerBilanGrow(FIL, { retenu: BILAN.retenu })).toThrow(/balayage incomplet/)
    expect(bilanGrowAttendu(FIL)).toBe(true)
  })

  it('un constat vaut pour plusieurs familles d’une même question, jamais pour toutes d’un coup', () => {
    const groupe =
      (cle: string, constat: string): (() => unknown) =>
      () =>
        enregistrerBilanGrow(FIL, { ...BILAN, constats: { ...BILAN.constats, [cle]: constat } })
    expect(groupe('outil, rendu', 'rien : geste connu')).toThrow(/même groupe/)
    expect(groupe('outils', 'rien : geste connu')).toThrow(/famille inconnue/)
    expect(groupe('outil, skill', 'existe')).toThrow(/balayage incomplet.*outil.*skill/)
    expect(bilanGrowAttendu(FIL)).toBe(true)
  })

  // 283 des 338 refus relevés dans les journaux de tour venaient de clés de cette forme.
  it('« existe » et « manque » se groupent comme « rien », et le run ne lit le repère qu’une fois', () => {
    const constats = {
      'outil, skill, workflow, equipe, consigne, automatisation, connexion, logiciel':
        'existe : scripts/trouver-script.mjs',
      'rendu, ecran, modele, media': 'rien : aucun fichier à rendre',
      'controle, banc': 'manque : un test du tri',
      'mesure, garde': 'rien : rien à mesurer ici',
      'savoir, contexte, depot, preference': 'rien : aucun fait nouveau',
      'natif, existant, autre': 'rien : pas pour cette demande'
    }
    const { 'mesure, garde': _oubliees, ...incomplet } = constats
    expect(() => enregistrerBilanGrow(FIL, { ...BILAN, constats: incomplet })).toThrow(
      /balayage incomplet.*mesure.*garde/
    )
    expect(enregistrerBilanGrow(FIL, { ...BILAN, constats }).manques).toEqual(['controle', 'banc'])
    expect(bilanGrowAttendu(FIL)).toBe(false)
    expect(ajoutGrowPourLeRun(FIL, 'D:/copie').match(/trouver-script/g)).toHaveLength(1)
  })

  it('lit un bilan écrit en texte, accents compris, et nomme ce qui manque', () => {
    const constats = { ...BILAN.constats, contrôle: 'manque : un test du tri' }
    const rendu = enregistrerBilanGrow(FIL, {
      constats: JSON.stringify(constats),
      retenu: 'un test : src/tri.test.ts'
    })
    expect(rendu.manques).toEqual(['controle'])
    expect(bilanGrowAttendu(FIL)).toBe(false)
  })
})

describe('la liste des familles est vraie', () => {
  it('chaque famille a un endroit réel où vivre, dépôt ou outil du chat', () => {
    const outils = new Set(CATALOG.map((c) => c.name))
    for (const { id, ou } of FAMILLES_GROW) {
      const la = ou.startsWith('outil:') ? outils.has(ou.slice(6)) : existsSync(join(DEPOT, ou))
      expect(la, `${id} → ${ou}`).toBe(true)
    }
    expect(new Set(FAMILLES_GROW.map((f) => f.id)).size).toBe(FAMILLES_GROW.length)
  })

  it('la procédure grow dit quoi créer pour CHAQUE famille', () => {
    const procedure = readFileSync(join(DEPOT, 'skills/grow/SKILL.md'), 'utf8')
    for (const { id } of FAMILLES_GROW) expect(procedure, id).toContain(`| **${id}** |`)
  })
})

describe('ce que grow a créé sert au travail lancé ensuite', () => {
  it('le run reçoit l’ajout et son dossier ; rien si rien n’a été retenu, ni au tour suivant', () => {
    enregistrerBilanGrow(FIL, { ...BILAN, retenu: 'un script : scripts/tri.mjs' })
    expect(ajoutGrowPourLeRun(FIL, 'D:/copie')).toMatch(/scripts\/tri\.mjs[\s\S]*D:\/copie/)

    exigerBilanGrow(FIL)
    expect(ajoutGrowPourLeRun(FIL, 'D:/copie')).toBe('')
    enregistrerBilanGrow(FIL, BILAN)
    expect(ajoutGrowPourLeRun(FIL, 'D:/copie')).toBe('')
  })

  /** Ce que grow a trouvé sur place : il l'écrit dans ses constats, famille par famille. */
  const REPERE = {
    outil: 'existe : scripts/ui-capture.mjs capture un fil réel',
    controle: 'existe : ChatView.conv-id.test.tsx teste déjà la copie',
    mesure: 'manque : un relevé du temps de copie'
  }
  const avecRepere = (retenu: string): Record<string, unknown> => ({
    constats: { ...BILAN.constats, ...REPERE },
    retenu
  })

  it.each([
    'aucun : tout existe déjà',
    'aucun — les outils requis existent déjà',
    'rien : aucun manque observé',
    'rien — Grow : aucun manque observé',
    'Grow : aucun manque observé'
  ])('rien de créé (« %s ») : le run reçoit ce que grow a repéré', (retenu) => {
    enregistrerBilanGrow(FIL, avecRepere(retenu))
    const recu = ajoutGrowPourLeRun(FIL, 'D:/copie')
    expect(recu).toContain(`outil — ${REPERE.outil}`)
    expect(recu).toContain(`controle — ${REPERE.controle}`)
    expect(recu).toContain(retenu)
    // Ni un ajout annoncé à tort, ni un manque que le run prendrait pour du travail à faire.
    expect(recu).not.toMatch(/AJOUT DE GROW|D:\/copie/)
    expect(recu).not.toMatch(/relevé du temps|ne le réclame pas/)

    exigerBilanGrow(FIL)
    expect(ajoutGrowPourLeRun(FIL, 'D:/copie')).toBe('')
  })

  it('un ajout créé ne cache pas ce que grow a repéré à côté', () => {
    enregistrerBilanGrow(FIL, avecRepere('un script : scripts/tri.mjs'))
    const recu = ajoutGrowPourLeRun(FIL, 'D:/copie')
    expect(recu).toMatch(/AJOUT DE GROW[\s\S]*scripts\/tri\.mjs[\s\S]*D:\/copie/)
    expect(recu).toContain(REPERE.outil)
  })
})
