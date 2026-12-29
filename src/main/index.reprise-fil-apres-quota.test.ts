import { readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import ts from 'typescript'
import {
  appelUnique,
  appels,
  chercher,
  lireLeCode,
  option
} from './app/structure-du-code.test-helpers'

/**
 * LE QUOTA ÉPUISÉ : ce qu'`index.ts` branche seul, et qu'aucun test ne peut exécuter. Le reste est joué :
 * `ipc/chat-veille.reprise-des-fils.test.ts` (reprise d'un fil), `ipc/chat-tour.deroule.test.ts`
 * (relecture après un échec), `ipc/chat-conversations-et-board.test.ts` (fil réactivé) et
 * `ipc/chat-plans-et-taches.test.ts` (plans).
 */
const code = lireLeCode('src/main/index.ts')
const variable = (nom: string): ts.Expression =>
  chercher(code, ts.isVariableDeclaration).find((v) => v.name.getText() === nom)!.initializer!

describe('index.ts — le réveil après le quota', () => {
  it('un run suspendu repart aussi dès qu’un compte se libère', () => {
    const cibleLibre = option(appelUnique(code, 'creerReveilApresQuota'), 'cibleLibre')
    expect(cibleLibre).toBeDefined()
    expect(appels(cibleLibre!, 'os.registry.comptesLibres')).toHaveLength(1)
  })

  it('le crochet du mur de quota n’a qu’un écouteur : le réveil des runs', () => {
    // Un second appel remplacerait le premier, sans erreur.
    const pose = appelUnique(code, 'os.onMurDeQuota')
    expect(appels(pose, 'reveilApresQuota.replanifier')).toHaveLength(1)
  })

  it('une instance de test ne reprend aucun fil : elle dépenserait du quota toute seule', () => {
    const active = new Function(
      'isolatedTestInstance',
      'headlessTestInstance',
      `return ${variable('repriseDesFilsActive').getText()}`
    ) as (isolee: boolean, sansFenetre: boolean) => boolean
    expect([
      active(false, false),
      active(true, false),
      active(false, true),
      active(true, true)
    ]).toEqual([true, false, false, false])
  })
})

describe('un tour ouvert au nom d’une personne', () => {
  it('seuls les canaux de la fenêtre, dans chat.ts, en passent une', () => {
    // `run-pilot-chat.ts` marque le tour d'après sa fenêtre : un lanceur de fond qui en passerait une
    // redeviendrait reprenable seul, sans ses bornes.
    const avecFenetre = readdirSync('src/main/ipc')
      .filter((f) => /^chat.*\.ts$/u.test(f) && !f.includes('.test'))
      .filter((f) =>
        appels(lireLeCode(`src/main/ipc/${f}`), 'runPilotChat').some(
          (appel) => appel.arguments?.[0]?.getText() !== 'undefined'
        )
      )
    expect(avecFenetre).toEqual(['chat.ts'])
  })

  it('« Continuer » part tout de suite : un redémarrage en file ne le retient jamais', () => {
    const chat = lireLeCode('src/main/ipc/chat.ts')
    const canal = appels(chat, 'ipcMain.handle').find(
      (a) => a.arguments![0]!.getText().slice(1, -1) === 'os:pilotChat:resume'
    )!
    expect(appels(canal, 'activeChatTurns.departs.passer')).toHaveLength(0)
    expect(appelUnique(canal, 'runPilotChat').arguments![0]!.getText()).toBe('event.sender')
  })

  it('une suite retenue par un redémarrage repart au nom de la personne', () => {
    const depart = appelUnique(lireLeCode('src/main/ipc/chat.ts'), 'departs.passer')
    expect(option(depart, 'depuisLEcran')?.getText()).toBe('true')
  })
})
