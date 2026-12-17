import { describe, expect, it, vi } from 'vitest'
import * as extinction from './verify-extinction'
import { arbresSuivis, eteindreTout, suivreArbre, tuerArbreSansAttendre } from './verify-extinction'

/**
 * DEFAUT MESURE le 2026-08-26 : une verification dont le process parent s'arrete avant le plafond
 * laisse son arbre `npm -> cmd -> node` vivant. Sonde du jour, terrain propre (baseline 0) :
 * sortie GRACIEUSE -> 1 orphelin, sortie FORCEE -> 1 orphelin.
 *
 * ENTREES QUI DOIVENT FAIRE ECHOUER CES TESTS SI LA CORRECTION EST FAUSSE :
 *  - un arbre suivi que l'extinction n'irait pas tuer (la fuite reste) ;
 *  - un arbre OUBLIE — donc termine de lui-meme — que l'extinction tuerait quand meme : Windows
 *    recycle les pid, on tuerait un process innocent. Les deux sens comptent.
 */
const tueur = (): { appels: number[]; executer: never } => {
  const appels: number[] = []
  const executer = ((_fichier: string, args: readonly string[]) => {
    const i = args.indexOf('/PID')
    appels.push(Number(i >= 0 ? args[i + 1] : args[0]))
    return { status: 0 }
  }) as never
  return { appels, executer }
}

describe('extinction des arbres de vérification', () => {
  it('éteint ce qui est encore suivi', () => {
    eteindreTout(tueur().executer) // registre remis a zero, quel que soit l'ordre des tests
    suivreArbre(4242)
    suivreArbre(4243)
    expect(arbresSuivis()).toEqual([4242, 4243])

    const { appels, executer } = tueur()
    eteindreTout(executer)

    expect(appels.sort()).toEqual([4242, 4243])
    // Le registre est VIDE apres extinction : sinon la garde de sortie retuerait des pid recyclés.
    expect(arbresSuivis()).toEqual([])
  })

  it('n’éteint plus un arbre oublié — un pid recyclé tuerait un innocent', () => {
    eteindreTout(tueur().executer)
    const oublier = suivreArbre(5150)
    oublier()
    expect(arbresSuivis()).toEqual([])

    const { appels, executer } = tueur()
    eteindreTout(executer)

    expect(appels).toEqual([])
  })

  it('un pid absent ne fabrique pas de suivi fantôme', () => {
    eteindreTout(tueur().executer)
    expect(suivreArbre(undefined)()).toBeUndefined()
    expect(arbresSuivis()).toEqual([])
  })

  it('un process déjà mort n’interrompt pas l’extinction des suivants', () => {
    eteindreTout(tueur().executer)
    suivreArbre(999_999)
    suivreArbre(4242)
    const executer = vi.fn(() => {
      throw new Error('process introuvable')
    })
    expect(() => eteindreTout(executer as never)).not.toThrow()
    if (process.platform === 'win32') expect(executer).toHaveBeenCalledTimes(2)
    expect(arbresSuivis()).toEqual([])
  })

  /**
   * Importer la coupe synchrone depuis du code actif a figé la fenêtre 14,75 s d'un bloc. Ce test
   * échoue dès qu'un `tuerArbre` redevient importable hors des gardes de sortie.
   */
  it('la coupe synchrone n’est pas importable hors des gardes de sortie', () => {
    expect(Object.keys(extinction).sort()).toEqual([
      'arbresSuivis',
      'eteindreTout',
      'suivreArbre',
      'tuerArbreSansAttendre'
    ])
  })

  it.runIf(process.platform === 'win32')(
    "pendant la vie de l'app, l'arbre est tué par un taskkill asynchrone et borné",
    async () => {
      const executer = vi.fn(async () => ({ stdout: '', stderr: '' }))
      await tuerArbreSansAttendre(4242, executer)
      expect(executer).toHaveBeenCalledWith(
        'taskkill',
        ['/PID', '4242', '/T', '/F'],
        expect.objectContaining({ windowsHide: true, timeout: expect.any(Number) })
      )
    }
  )

  it('un process déjà mort ne fait pas rejeter l’arrêt asynchrone', async () => {
    const introuvable = async (): Promise<never> => {
      throw Object.assign(new Error('process introuvable'), { code: 128 })
    }
    await expect(tuerArbreSansAttendre(999_999, introuvable)).resolves.toBeUndefined()
  })
})
