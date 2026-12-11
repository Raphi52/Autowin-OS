import { mkdirSync, mkdtempSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rangementDans } from '../src/main/dashboards/runs-scan.ts'
import {
  motifValide,
  planDeRangement,
  poserRangement,
  rangerFichier,
  runsDeLId
} from './ranger-runs.mjs'

/*
 * Le rangement ajoute UNE ligne au journal et ne touche à rien d'autre : ni statut, ni texte, ni
 * date du fichier. La ligne posée doit être lue par la règle du compte (`rangementDans`) : c'est la
 * seule preuve qu'écrivain et lecteur parlent du même texte.
 */
const RUN = [
  'status: red',
  'session: conv-1',
  '',
  '## Besoin',
  '- [ ] critère',
  '',
  '## Journal',
  '[2026-11-20] Orchestration en échec: le juge refuse.',
  '[2026-11-19] Orchestration lancée.',
  '',
  '## Défauts',
  ''
].join('\n')

const sansLaLigne = (md, ligne, fin = '\n') => md.replace(`${ligne}${fin}`, '')

describe('poserRangement — une ligne en tête du journal, rien d’autre', () => {
  it('pose la ligne juste sous le titre du Journal, le reste octet pour octet', () => {
    const neuf = poserRangement(RUN, { date: '2026-12-03', motif: 'repris dans conv-9, vert' })
    const ligne = '[2026-12-03] Rangé : repris dans conv-9, vert'
    expect(neuf).toContain(`## Journal\n${ligne}\n[2026-11-20]`)
    expect(sansLaLigne(neuf, ligne)).toBe(RUN)
    expect(neuf.match(/^status: red$/m)).not.toBeNull()
    expect(rangementDans(neuf)).toBe(true)
    expect(rangementDans(RUN)).toBe(false)
  })

  it('garde les fins de ligne CRLF du fichier', () => {
    const crlf = RUN.replace(/\n/g, '\r\n')
    const neuf = poserRangement(crlf, { date: '2026-12-03', motif: 'doublon de conv-8' })
    const ligne = '[2026-12-03] Rangé : doublon de conv-8'
    expect(neuf).toContain(`## Journal\r\n${ligne}\r\n`)
    expect(sansLaLigne(neuf, ligne, '\r\n')).toBe(crlf)
    expect(rangementDans(neuf)).toBe(true)
  })

  it('sans Journal, ajoute la section en fin de fichier', () => {
    const md = 'status: open\nsession: conv-2\n\n## Besoin\n- [ ] x\n'
    const neuf = poserRangement(md, { date: '2026-12-03', motif: 'sans objet' })
    expect(neuf.startsWith(md)).toBe(true)
    expect(neuf.slice(md.length)).toBe('\n## Journal\n[2026-12-03] Rangé : sans objet\n')
    expect(rangementDans(neuf)).toBe(true)
  })

  it('refuse un motif vide ou sur plusieurs lignes, et une date mal formée', () => {
    expect(() => poserRangement(RUN, { date: '2026-12-03', motif: '  ' })).toThrow(/motif vide/)
    expect(() => poserRangement(RUN, { date: '2026-12-03', motif: 'a\nb' })).toThrow(/plusieurs/)
    expect(() => poserRangement(RUN, { date: '03/12/2026', motif: 'ok' })).toThrow(/date/)
    // Jumeau accepté : un motif ordinaire passe, espaces de bord retirés.
    expect(motifValide('  repris ailleurs ')).toBe('repris ailleurs')
  })
})

describe('le rangement ne change pas l’état lu du run', () => {
  // fix-ok: cause mesurée — la ligne de rangement est posée en tête du journal, là où `parseRun` lit la clôture ; `interruptionDeCloture` et `attenteDePublicationDeCloture` sautent toute ligne qui n'est pas une clôture (runs.ts), ces cas le tiennent.
  // Les clôtures sont lues EN TÊTE du journal (`interruptionDeCloture`, `attenteDePublicationDeCloture`) :
  // une ligne posée au-dessus ne doit changer ni le statut, ni la cause, ni la question attendue.
  const cas = {
    'publication refusée': RUN.replace('status: red', 'status: interrupted').replace(
      '## Journal\n',
      '## Journal\n[2026-11-20] Cycle de vie terminal: interrupted (en attente de publication) (900 ms).\n'
    ),
    'rouge coupé par Stop': RUN.replace(
      '## Journal\n',
      "## Journal\n[2026-11-21] Orchestration en échec: [abort] claude CLI interrompu : arret demande par l'utilisateur (Stop du chat)\n"
    ),
    'rouge ordinaire': RUN
  }
  const cause = {
    'publication refusée': 'publication',
    'rouge coupé par Stop': 'stop',
    'rouge ordinaire': undefined
  }
  for (const [nom, md] of Object.entries(cas)) {
    it(`${nom} : même résumé, une ligne de journal en plus`, async () => {
      const { parseRun } = await import('../src/main/dashboards/runs.ts')
      const avant = parseRun(md, 'sujet')
      expect(avant.interruption).toBe(cause[nom])
      const apres = parseRun(poserRangement(md, { date: '2026-12-03', motif: 'repris' }), 'sujet')
      expect(apres).toEqual({ ...avant, journalEvents: avant.journalEvents + 1 })
    })
  }
})

describe('rangerFichier — le fichier garde sa date', () => {
  it('écrit la ligne sans changer la date de modification', () => {
    const dossier = mkdtempSync(join(tmpdir(), 'ranger-runs-'))
    const chemin = join(dossier, 'RUN.md')
    writeFileSync(chemin, RUN, 'utf8')
    const ancienne = new Date('2026-11-20T10:00:00Z')
    utimesSync(chemin, ancienne, ancienne)
    rangerFichier(chemin, { date: '2026-12-03', motif: 'relancé et vert' })
    expect(statSync(chemin).mtimeMs).toBe(ancienne.getTime())
    expect(rangementDans(readFileSync(chemin, 'utf8'))).toBe(true)
  })
})

describe('planDeRangement — tout est vérifié avant la première écriture', () => {
  const liste = [
    {
      path: 'D:\\d\\runs\\conv-1\\build-a-workspace\\RUN.md',
      session: 'conv-1',
      subject: 'build-a',
      raison: 'rouge-recent'
    },
    {
      path: 'D:\\d\\runs\\conv-2\\build-b-workspace\\RUN.md',
      session: 'conv-2',
      subject: 'build-b',
      raison: 'ouvert-fige'
    },
    {
      path: 'D:\\d\\runs\\conv-3\\build-b-workspace\\RUN.md',
      session: 'conv-3',
      subject: 'build-b',
      raison: 'ouvert-fige'
    }
  ]

  it('retrouve un run par sujet, par session/sujet et par chemin', () => {
    expect(runsDeLId('build-a', liste)).toHaveLength(1)
    expect(runsDeLId('conv-2/build-b', liste)).toEqual([liste[1]])
    expect(runsDeLId('d:/d/runs/conv-3/build-b-workspace/RUN.md', liste)).toEqual([liste[2]])
  })

  it('refuse un id absent de la liste, ambigu, ou cité deux fois', () => {
    const { plan, refus } = planDeRangement(
      [
        { id: 'build-a', motif: 'repris' },
        { id: 'build-b', motif: 'doublon' },
        { id: 'build-z', motif: 'x' },
        { id: 'conv-1/build-a', motif: 'encore' }
      ],
      liste
    )
    expect(plan.map((p) => p.id)).toEqual(['build-a'])
    expect(refus.map((r) => r.id)).toEqual(['build-b', 'build-z', 'conv-1/build-a'])
    expect(refus[0].raison).toMatch(/ambigu/)
    expect(refus[1].raison).toMatch(/absent de la liste/)
    expect(refus[2].raison).toMatch(/deux fois/)
  })

  it('un plan sans erreur porte chemin, raison et motif de chaque run', () => {
    const { plan, refus } = planDeRangement(
      [{ id: 'conv-3/build-b', motif: ' relancé, vert ' }],
      liste
    )
    expect(refus).toEqual([])
    expect(plan).toEqual([
      { id: 'conv-3/build-b', path: liste[2].path, raison: 'ouvert-fige', motif: 'relancé, vert' }
    ])
  })
})

describe('ranger puis lister — le run sort du compte réel', () => {
  it('un run rangé quitte la liste à regarder, les autres restent', async () => {
    const { listerHorsFenetreARegarder, LIMITE_RUNS_SNAPSHOT } =
      await import('../src/main/dashboards/runs-scan.ts')
    const racine = mkdtempSync(join(tmpdir(), 'ranger-runs-racine-'))
    const poser = (session, sujet, md, joursDepuis) => {
      const dossier = join(racine, session, `${sujet}-workspace`)
      mkdirSync(dossier, { recursive: true })
      const p = join(dossier, 'RUN.md')
      writeFileSync(p, md, 'utf8')
      const d = new Date(Date.now() - joursDepuis * 86_400_000)
      utimesSync(p, d, d)
      return p
    }
    for (let i = 0; i < LIMITE_RUNS_SNAPSHOT; i += 1) {
      poser('conv-recent', `vert-${i}`, 'status: green\n\n## Journal\n', 0)
    }
    const jour = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
    const rouge = `status: red\nsession: conv-r\n\n## Besoin\n- [ ] x\n\n## Journal\n[${jour}] Orchestration lancée.\n`
    poser('conv-r', 'rouge-a', rouge, 5)
    poser('conv-r', 'rouge-b', rouge, 6)
    const avant = await listerHorsFenetreARegarder(racine)
    expect(avant.map((r) => r.subject).sort()).toEqual(['rouge-a', 'rouge-b'])
    const { plan } = planDeRangement([{ id: 'rouge-a', motif: 'repris dans conv-s' }], avant)
    rangerFichier(plan[0].path, {
      date: new Date().toISOString().slice(0, 10),
      motif: plan[0].motif
    })
    const apres = await listerHorsFenetreARegarder(racine)
    expect(apres.map((r) => r.subject)).toEqual(['rouge-b'])
  })
})
