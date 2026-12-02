/**
 * BLOC ```page-react DU FIL : la page React écrite par l'agent quand l'interrupteur « page React » du
 * fil est allumé (`chat-view-page-react.ts`). Elle s'affiche PENDANT qu'elle s'écrit : le cadre
 * (`CadreReactGenere.tsx`) reçoit chaque version du code, la page isolée n'en montre que les sections
 * complètes, puis la page entière à la fermeture du bloc.
 *
 * Un lien `#autowin-prompt` de la page : dans un fil en page React, il ENVOIE son libellé comme
 * message suivant (l'agent écrit la page d'après) ; ailleurs, il remplit la saisie, comme dans une
 * page interactive. Dans les deux cas, seulement juste après un vrai clic : le code de la page est
 * écrit par le modèle, il ne doit pas pouvoir parler seul à la place de l'utilisateur.
 */
import { useCallback, useContext, useState } from 'react'
import { CadreReactGenere } from './CadreReactGenere'
import { EnvoyerDepuisLaPage, RemplirSaisieDuFil } from './saisie-du-fil'
import { gesteRecentDeLUtilisateur } from './page-interactive'
import { traduireChatFil } from '../textes-ecrans/chat-fil'
import { langueCourante } from '../langue'
import './BlocPageReact.css'

export function BlocPageReact({ code, fin }: { code: string; fin: boolean }): React.JSX.Element {
  const envoyer = useContext(EnvoyerDepuisLaPage)
  const remplir = useContext(RemplirSaisieDuFil)
  const [avis, setAvis] = useState<string | null>(null)

  const surLien = useCallback(
    (texte: string) => {
      const langue = langueCourante()
      if (!gesteRecentDeLUtilisateur()) {
        setAvis(traduireChatFil('pageReact.clicSansGeste', langue))
        return
      }
      setAvis(null)
      if (envoyer) envoyer(texte)
      else if (remplir) remplir(texte)
      else setAvis(traduireChatFil('pageReact.saisieAbsente', langue, { texte }))
    },
    [envoyer, remplir]
  )
  const surErreur = useCallback(
    (erreur: string) => setAvis(traduireChatFil('pageReact.erreur', langueCourante(), { erreur })),
    []
  )

  return (
    <div className="bloc-page-react" data-testid="chat-inline-page-react">
      <CadreReactGenere code={code} fin={fin} surLien={surLien} surErreur={surErreur} />
      {avis ? (
        <p className="bloc-page-react-avis" data-testid="page-react-avis" role="status">
          {avis}
        </p>
      ) : null}
    </div>
  )
}
