import { useEffect, useState } from 'react'
import type { CompteEnService } from '../../../shared/compte-en-service'
import { texteFil } from './chat-view-outils'
import { libelleFournisseur } from './provider-labels'

/** Ce qui peut changer le compte d'un fil : ses appels, et chaque bascule faite dans l'application. */
const CHANGEMENTS_DE_COMPTE = new Set(['claudeAccounts', 'codexAccounts', 'agyAccounts'])

/**
 * LE COMPTE DONT LES TOKENS DE CETTE CONVERSATION PARTENT, à côté du nom de son fournisseur.
 *
 * Le processus principal seul le connaît : un compte vide est remplacé en plein tour, et un lot suit le
 * compte de son chef. `choisi`, le compte Claude retenu pour ce fil, fait relire ; il ne s'affiche que
 * pour un fil pas encore créé, que le principal ne peut pas connaître.
 */
export function CompteDuFil({
  fil,
  fournisseur,
  choisi,
  comptes
}: {
  fil: string | null
  fournisseur: string
  choisi?: string
  comptes?: ReadonlyArray<{ id: string; displayName: string }>
}): React.JSX.Element | null {
  const [lu, setLu] = useState<{ cle: string; compte?: CompteEnService }>()
  const cle = JSON.stringify([fil, fournisseur])

  useEffect(() => {
    // Un Autowin plus ancien n'expose pas ce canal : rien à montrer, rien de cassé.
    if (typeof window.api?.compteEnService !== 'function') return
    let rang = 0
    const relire = (): void => {
      const lecture = ++rang
      void window.api.compteEnService(fournisseur, fil ?? undefined).then(
        (compte) => lecture === rang && setLu({ cle, compte }),
        () => lecture === rang && setLu({ cle })
      )
    }
    relire()
    const off = window.api.onAppEvent?.(({ type, scope = '', convId }) => {
      if (type !== 'refresh') return
      if (CHANGEMENTS_DE_COMPTE.has(scope) || (scope === 'compteEnService' && convId === fil))
        relire()
    })
    return () => {
      rang = -1
      off?.()
    }
  }, [cle, fil, fournisseur, choisi])

  // Le compte d'un autre fil ne s'affiche jamais sous celui-ci, même le temps d'une lecture.
  const lecture = lu?.cle === cle ? lu.compte : undefined
  const arme =
    fil === null && fournisseur === 'claude' ? comptes?.find(({ id }) => id === choisi) : undefined
  const compte: CompteEnService | undefined = arme
    ? { fournisseur, compte: arme.id, nom: arme.displayName }
    : lecture
  if (!compte) return null
  const { remplace } = compte
  const nom =
    compte.fournisseur === fournisseur
      ? compte.nom
      : `${libelleFournisseur(compte.fournisseur)} ${compte.nom}`
  return (
    <span
      className={`chat-runtime-compte${remplace ? ' est-un-relais' : ''}`}
      data-testid="chat-runtime-compte"
      title={texteFil(remplace ? 'entete.compte.remplace' : 'entete.compte.titre', {
        compte: nom,
        remplace: remplace ?? ''
      })}
    >
      {remplace && <span aria-hidden="true">⇄ </span>}
      {nom}
    </span>
  )
}
