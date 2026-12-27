import { describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { bundledSkillsRoot, skillRoots } from '../app/native-registry'
import { skillInstruction, stripSkillFrontmatter } from '../skills/skill-pipeline'

/**
 * KAIZEN — les trois périmètres d'audit ajoutés (axes 2-3-4) doivent VIVRE dans le SKILL.md
 * embarqué, et c'est CE fichier que l'app doit charger, jamais une copie posée sur le poste.
 *
 * Défaut vécu : les axes étaient écrits dans une copie seulement, donc l'app chargeait un kaizen
 * qui ignorait les conversations Autowin, les injections runtime et les lentilles workflow.
 * Contrôle négatif NOMMÉ : le SKILL.md d'avant les 4 éditions (commit `74501455`), figé en
 * fixture pour ne pas dépendre d'un historique git complet — s'il passait ces assertions, le
 * test ne prouverait rien.
 */
const AXES: Array<[string, RegExp]> = [
  ['axe 2 — conversations Autowin', /conversation_read|conversation_search/],
  ['axe 3 — injections runtime', /instruction INJECTÉE/],
  ['axe 4 — lentilles workflow', /lentilles WORKFLOW\/TOPOLOGIE/],
  // Demande utilisateur du 2026-09-02 : kaizen invoqué PENDANT un travail doit d'abord FINIR
  // la tâche, puis faire l'amélioration comportementale — l'audit ne remplace pas le livrable.
  ['axe 5 — finir la tâche avant l’audit', /FINIR LA TÂCHE D'ABORD/],
  // Demande utilisateur du 2026-09-02 : kaizen doit connaître SES LEVIERS — skills, outils, code
  // Autowin, .md, Brain — sinon il corrige toujours dans `skills/` faute de savoir où d'autre agir.
  ['axe 6 — la liste des leviers éditables', /## Tes leviers/]
]

/* Les sept leviers, chacun ancré sur une cible RÉELLE du dépôt (pas une catégorie en prose). */
const LEVIERS: Array<[string, RegExp]> = [
  ['skills', /skills\/_engine\/ENGINE\.md/],
  ['prompts injectés (code)', /src\/main\/consignes\/chat-pilotage-prompt\.ts/],
  ['consignes de phase', /src\/main\/consignes\/phase-briefs\.ts/],
  ['outils de l’agent', /src\/main\/commands\/commands\.ts/],
  ['garde-fous déterministes', /src\/main\/gates\/\*\.ts/],
  ['fichiers de comportement hors dépôt', /behaviour-files\.ts/],
  ['docs .md du dépôt', /ONBOARDING\.md/],
  ['Brain', /brain-remember\.ts/]
]

const SHA_AVANT = '74501455'

function repoRoot(): string {
  return bundledSkillsRoot()!.replace(/[/]skills$/, '')
}

function normalise(t: string): string {
  return t.replace(/\r\n/g, '\n').trimEnd()
}

/**
 * La fixture est l'ancien fichier AU DOMAINE METIER PRES : un mot y est ecrit `<métier>` (
 * aucun terme d'entreprise hors de `entreprise/`). Chaque `<métier>` vaut UN mot de l'ancien fichier,
 * tout le reste doit etre identique — avec ou sans profil d'entreprise.
 */
// fix-ok: un masque tire des termes du profil ne masquait rien sans profil ; mesure dans la copie publique exportee (wt-public, 2026-10-13), test rouge.
function fixtureCommeMotif(fixture: string): RegExp {
  const morceaux = fixture.split('<métier>').map((m) => m.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  return new RegExp(`^${morceaux.join('[^\\s]+')}$`)
}

function fixtureAvant(): string {
  return readFileSync(join(__dirname, '../__fixtures__/kaizen-skill-avant.md'), 'utf8')
}

function kaizenPackage(): string {
  const root = bundledSkillsRoot()
  expect(root).toBeTruthy()
  return readFileSync(join(root!, 'kaizen', 'SKILL.md'), 'utf8')
}

describe('kaizen — périmètres d’audit et texte chargé par l’app', () => {
  const texte = kaizenPackage()

  for (const [nom, motif] of AXES) {
    it(`le SKILL.md embarqué porte ${nom}`, () => {
      expect(motif.test(texte)).toBe(true)
    })
  }

  it('les axes sont ANNONCÉS dans le frontmatter (ce que l’app charge comme déclencheur)', () => {
    const front = texte.split('---')[1] ?? ''
    expect(front).toMatch(/conversation Autowin/)
    expect(front).toMatch(/INSTRUCTION INJECTÉE/)
    expect(front).toMatch(/FINIR LA TÂCHE D'ABORD/)
  })

  it('l’ordre est IMPOSÉ : la tâche est finie AVANT l’audit, dans la même passe', () => {
    // La règle doit être une étape de la procédure (donc jouée), pas une phrase d'intention.
    expect(texte).toMatch(/0\. \*\*FINIR LA TÂCHE D'ABORD/)
    expect(texte).toMatch(/Abandonner la tâche pour faire l'audit/)
    // Et l'étape 0 vient AVANT l'étape 1 « LOCATE the target ».
    expect(texte.indexOf("FINIR LA TÂCHE D'ABORD")).toBeLessThan(
      texte.indexOf('1. **LOCALISE la cible.**')
    )
  })

  for (const [nom, motif] of LEVIERS) {
    it(`le levier « ${nom} » est NOMMÉ avec sa cible réelle`, () => {
      expect(motif.test(texte)).toBe(true)
    })
  }

  it('les leviers sont balayés AVANT le choix du fichier (renvoi depuis l’étape INTEGRATE)', () => {
    expect(texte).toMatch(/§ « Tes leviers »/)
    // La section vient AVANT la procédure : elle se lit avant de choisir une cible.
    expect(texte.indexOf('## Tes leviers')).toBeLessThan(texte.indexOf('## Procédure'))
  })

  it('l’ordre d’enforcement est écrit (une règle qui échoue MONTE d’un niveau)', () => {
    expect(texte).toMatch(/Ordre d'enforcement/)
    expect(texte).toMatch(/garde-fou déterministe/)
  })

  it('contrôle négatif : la version d’avant les éditions ÉCHOUE ces axes', () => {
    const portes = AXES.filter(([, motif]) => motif.test(fixtureAvant()))
    expect(portes).toHaveLength(0)
  })

  it('la fixture du contrôle négatif EST le SKILL.md du commit 74501455 (si le git est complet)', () => {
    let reel: string
    try {
      reel = execFileSync('git', ['show', `${SHA_AVANT}:skills/kaizen/SKILL.md`], {
        encoding: 'utf8',
        cwd: repoRoot()
      })
    } catch {
      return // clone superficiel : la fixture reste l’entrée nommée, le contrôle négatif tient sans git
    }
    expect(normalise(reel)).toMatch(fixtureCommeMotif(normalise(fixtureAvant())))
  })

  /*
   * Le défaut gardé : l'app chargeait un kaizen périmé, venu d'une copie posée sur le poste.
   * On ne compare plus `~/.claude/skills/kaizen` au dépôt : l'app ne lit plus ce dossier (`skillRoots`)
   * et rien ne le synchronise. Cette égalité restait rouge sur un poste où Claude Code a son propre
   * kit, et sautée ailleurs. On éprouve donc le texte que l'app charge VRAIMENT, copies périmées présentes.
   */
  // fix-ok: cause mesurée — copie du 2026-08-07 dans ~/.claude/skills, que skillRoots() ne lit pas.
  it('l’app charge le kaizen du dépôt en entier, même avec une copie périmée sur le poste', () => {
    const poste = mkdtempSync(join(tmpdir(), 'kaizen-perime-'))
    try {
      const perime = join(poste, 'autowin-os', 'skills', 'kaizen')
      mkdirSync(perime, { recursive: true })
      writeFileSync(join(perime, 'SKILL.md'), fixtureAvant())
      vi.stubEnv('LOCALAPPDATA', poste)

      const corps = stripSkillFrontmatter(texte)
      expect(corps.length).toBeGreaterThan(0)
      const charge = skillInstruction('kaizen')
      expect(charge.endsWith(`${corps}\n`)).toBe(true)
      expect(charge).not.toContain(stripSkillFrontmatter(fixtureAvant()))

      // Contrôle négatif : la copie périmée est lisible, seul l'ordre des racines l'écarte.
      const racines = skillRoots()
      expect(racines).toHaveLength(2)
      expect(skillInstruction('kaizen', [...racines].reverse())).toContain(
        stripSkillFrontmatter(fixtureAvant())
      )
      // La copie de Claude Code n'est à portée d'aucune racine de l'app.
      expect(racines).not.toContain(join(homedir(), '.claude', 'skills'))
    } finally {
      vi.unstubAllEnvs()
      rmSync(poste, { recursive: true, force: true })
    }
  })
})
