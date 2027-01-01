import { useEffect, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import type { CompteEnService } from '../../../shared/compte-en-service'
import { texteFil } from './chat-view-outils'
import { libelleFournisseur } from './provider-labels'
import { InfoDuFil, TexteAmple } from './InfoDuFil'

/** Ce qui peut changer le compte d'un fil : ses appels, et chaque bascule faite dans l'application. */
const CHANGEMENTS_DE_COMPTE = new Set(['claudeAccounts', 'codexAccounts', 'agyAccounts'])

/**
 * LE COMPTE DONT LES TOKENS DE CETTE CONVERSATION PARTENT, sous le nom de son fournisseur. Compte
 * inconnu : le fournisseur seul, qu'aucune autre info de la barre ne dit.
 *
 * Le processus principal seul le connaît : un compte vide est remplacé en plein tour, et un lot suit le
 * compte de son chef. `choisi`, le compte Claude retenu pour ce fil, fait relire ; il ne s'affiche que
 * pour un fil pas encore créé, que le principal ne peut pas connaître.
 */
export function CompteDuFil({
  fil,
  fournisseur,
  choisi,
  comptes,
  cede
}: {
  fil: string | null
  fournisseur: string
  /** Le cran où l'info passe derrière « +N » (`InfoDuFil`). */
  cede?: number
  choisi?: string
  comptes?: ReadonlyArray<{ id: string; displayName: string }>
}): React.JSX.Element {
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
  const nomDuFournisseur = libelleFournisseur(fournisseur)
  const info = (valeur: React.JSX.Element): React.JSX.Element => (
    <InfoDuFil
      nom="compte"
      icone={['compte', '🧑']}
      cede={cede}
      etiquette={
        <TexteAmple
          ample={texteFil('entete.etiquette.compte', { fournisseur: nomDuFournisseur })}
          serre={nomDuFournisseur}
        />
      }
    >
      {valeur}
    </InfoDuFil>
  )
  if (!compte) return info(<b className="barre-fil-valeur">{nomDuFournisseur}</b>)
  const { remplace } = compte
  const nom =
    compte.fournisseur === fournisseur
      ? compte.nom
      : `${libelleFournisseur(compte.fournisseur)} ${compte.nom}`
  return info(
    <b
      className={`barre-fil-valeur${remplace ? ' est-un-relais' : ''}`}
      data-testid="chat-runtime-compte"
      title={texteFil(remplace ? 'entete.compte.remplace' : 'entete.compte.titre', {
        compte: nom,
        remplace: remplace ?? ''
      })}
    >
      {remplace && (
        <span aria-hidden="true">
          <Glyphe>⇄</Glyphe>{' '}
        </span>
      )}
      {/* Une adresse perd son domaine quand la place manque : il reste dans l'infobulle. */}
      <TexteAmple ample={nom} serre={nom.replace(/@.*/, '')} />
    </b>
  )
}
