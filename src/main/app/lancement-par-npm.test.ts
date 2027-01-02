import { spawnSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { isolerTemp } from '../fichiers/temp-isole.test-helpers'
import { oublierLeScriptNpm } from './lancement-par-npm'
import { lireLeCode } from './structure-du-code.test-helpers'

it('un script npm lancé par l’app porte son nom, pas celui du lancement de l’app', () => {
  const temp = isolerTemp()
  try {
    writeFileSync(
      join(temp.racine, 'package.json'),
      JSON.stringify({ scripts: { controle: 'set npm_lifecycle_event' } })
    )
    const env: NodeJS.ProcessEnv = { ...process.env }
    for (const nom of Object.keys(env)) if (/^npm_lifecycle/i.test(nom)) delete env[nom]
    env.NPM_LIFECYCLE_EVENT = 'dev'
    env.NPM_LIFECYCLE_SCRIPT = 'electron-vite dev'
    oublierLeScriptNpm(env)
    const vu = spawnSync('cmd.exe', ['/c', 'npm', 'run', '-s', 'controle'], {
      cwd: temp.racine,
      env,
      encoding: 'utf8',
      windowsHide: true
    })
    expect(vu.stdout.trim().toLowerCase()).toBe('npm_lifecycle_event=controle')
  } finally {
    temp.demonter()
  }
}, 120_000)

it('l’app l’oublie dès son démarrage, avant de créer ses services', () => {
  const code = lireLeCode('src/main/index.ts').text
  const appel = code.search(/^oublierLeScriptNpm\(\)/m)
  expect(appel).toBeGreaterThan(0)
  expect(appel).toBeLessThan(code.indexOf('= new AutowinOS('))
})
