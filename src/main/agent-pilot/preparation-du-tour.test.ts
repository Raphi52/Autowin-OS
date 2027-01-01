import ts from 'typescript'
import { describe, expect, it } from 'vitest'
import { appels, chercher, lireLeCode } from '../app/structure-du-code.test-helpers'
import * as aides from './aides-du-tour'
import * as commandes from './commandes-du-tour'
import * as emission from './emission-du-tour'
import * as lectures from './lectures-du-tour'
import * as message from './message-du-tour'
import * as pieces from './pieces-jointes-du-fil'
import * as route from './route-directe'
import * as session from './session-du-tour'
import * as systeme from './systeme-du-tour'

/**
 * La PRÉPARATION du tour — tout ce que `AgentPilot.chat()` faisait avant sa boucle d'itérations —
 * vit dans `agent-pilot/*.ts` ; `chat()` n'en garde que les appels.
 *
 * Le défaut que le typage et les tests de comportement ne voient pas : une COPIE du bloc laissée
 * dans `chat()` à côté de l'appel au module. Le tour marche, puis le correctif suivant n'est fait
 * que d'un côté. Entrée qui fait échouer ce test : la fonction `systemPartsAvec` encore écrite dans
 * `agent-pilot.ts`, ou `chat()` qui n'appelle plus le module.
 */
const DEPLACES: Array<[string, Record<string, unknown>, string]> = [
  ['emission-du-tour.ts', emission, 'emetteurDuTour'],
  ['commandes-du-tour.ts', commandes, 'commandesDuTour'],
  ['lectures-du-tour.ts', lectures, 'lecturesDuTour'],
  ['route-directe.ts', route, 'jouerLaRouteSansModele'],
  ['systeme-du-tour.ts', systeme, 'systemeDuTour'],
  ['session-du-tour.ts', session, 'sessionDuTour'],
  ['message-du-tour.ts', message, 'messageDuTour'],
  ['pieces-jointes-du-fil.ts', pieces, 'piecesJointesDuFil']
]

/** Les morceaux qui portent du code : fonctions, objets et constantes. Une simple valeur lue n'en est pas un. */
function morceaux(code: ts.SourceFile): string[] {
  const variables = chercher(code, ts.isVariableDeclaration).filter(
    ({ initializer, parent }) =>
      initializer &&
      (ts.isFunctionLike(initializer) ||
        ts.isObjectLiteralExpression(initializer) ||
        ts.isSourceFile(parent.parent.parent))
  )
  return [...variables, ...chercher(code, ts.isFunctionDeclaration)].flatMap(({ name }) =>
    name && ts.isIdentifier(name) ? [name.text] : []
  )
}

describe('préparation du tour sortie de chat()', () => {
  const pilote = lireLeCode('src/main/agent-pilot/agent-pilot.ts')

  it.each(DEPLACES)(
    '%s : chat() appelle le module, et n’en garde aucune copie',
    (fichier, module, nom) => {
      expect(typeof module[nom], `${nom} absent de ${fichier}`).toBe('function')
      expect(appels(pilote, nom).length, `chat() n’appelle pas ${nom}`).toBeGreaterThan(0)
      const duModule = morceaux(lireLeCode(`src/main/agent-pilot/${fichier}`))
      expect(duModule).toContain(nom)
      const restes = morceaux(pilote).filter((morceau) => duModule.includes(morceau))
      expect(restes, `copie de ${fichier} laissée dans agent-pilot.ts`).toEqual([])
    }
  )

  it('les motifs de rallonge du cap ont un seul type, dans aides-du-tour.ts', () => {
    const motifs = (code: ts.Node): string[] =>
      chercher(code, ts.isLiteralTypeNode).flatMap(({ literal }) =>
        ts.isStringLiteral(literal) ? [literal.text] : []
      )
    const [type, ...autres] = chercher(
      lireLeCode('src/main/agent-pilot/aides-du-tour.ts'),
      ts.isTypeAliasDeclaration
    ).filter(({ name }) => name.text === 'MotifDeRallonge')
    expect(autres).toEqual([])
    const connus = motifs(type!)
    expect(connus.length).toBeGreaterThan(1)
    expect(aides.CAP_ITERATIONS_TOUR).toBe(Number.POSITIVE_INFINITY)
    // L'union écrite deux fois dans chat() (tableau + paramètre) : une seule source désormais.
    expect(motifs(pilote).filter((motif) => connus.includes(motif))).toEqual([])
  })
})
