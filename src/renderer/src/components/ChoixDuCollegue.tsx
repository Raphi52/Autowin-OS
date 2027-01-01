/**
 * LE MENU QUI CHOISIT DE QUI LA LISTE DU CHAT MONTRE LES FILS : « Moi » ou un collègue qui partage
 * les siens. Un seul champ, à l'allure de la recherche juste dessous, quelle que soit la taille de
 * l'équipe : la personne choisie, son point de couleur, la jauge de son quota et son %. Un
 * clic ouvre la liste de toute l'équipe, chacun avec sa jauge, pour voir avant de lui écrire s'il
 * lui reste de quoi faire travailler son agent. Un quota absent ou périmé
 * (`quotaEncoreValable`) ne montre aucune jauge plutôt qu'un chiffre faux.
 *
 * Au clavier : flèche bas ouvre, flèches haut et bas passent d'une personne à l'autre, Entrée
 * choisit, Échap referme et rend le focus au champ.
 */
import { useEffect, useId, useRef, useState } from 'react'
import { Glyphe } from '../apparence/icones'
import { quotaEncoreValable, type QuotaDuPoste } from '../../../shared/fils-partages'
import { quotaGradientColor } from './quota-gradient'
import { PourcentPese } from './ChiffrePese'
import './ChoixDuCollegue.css'

export interface PersonneAChoisir {
  /** `null` = moi. */
  cle: string | null
  nom: string
  /** La teinte de la personne : son point. */
  couleur: string
  /** L'infobulle de sa ligne. */
  titre: string
  quota?: QuotaDuPoste
  testid: string
}

function Jauge({ quota, classe }: { quota: QuotaDuPoste; classe: string }): React.JSX.Element {
  return (
    <span className={`choix-collegue-jauge ${classe}`} aria-hidden="true">
      <i style={{ width: `${quota.restant}%`, background: quotaGradientColor(quota.restant) }} />
    </span>
  )
}

/** Le point, le nom, puis la jauge et le % quand le quota est encore vrai. */
function Personne({
  personne,
  maintenant,
  jauge
}: {
  personne: PersonneAChoisir
  maintenant: number
  jauge: string
}): React.JSX.Element {
  const quota = quotaEncoreValable(personne.quota, maintenant) ? personne.quota : undefined
  return (
    <>
      <i
        className="choix-collegue-point"
        style={{ '--personne': personne.couleur } as React.CSSProperties}
        aria-hidden="true"
      />
      <span className="choix-collegue-nom">{personne.nom}</span>
      {quota && (
        <>
          <Jauge quota={quota} classe={jauge} />
          <span className="choix-collegue-pc" style={{ color: quotaGradientColor(quota.restant) }}>
            <PourcentPese texte={`${quota.restant} %`} valeur={quota.restant} />
          </span>
        </>
      )}
    </>
  )
}

export function ChoixDuCollegue({
  personnes,
  choisie,
  onChoisir,
  aria,
  ariaBarre,
  maintenant,
  testid
}: {
  /** « Moi » en tête, puis les collègues. */
  personnes: PersonneAChoisir[]
  /** La clé choisie ; `null` = moi. */
  choisie: string | null
  onChoisir: (cle: string | null) => void
  /** Le nom de la liste. */
  aria: string
  /** Le nom du champ, qui dit la personne affichée. */
  ariaBarre: string
  /** L'heure de la lecture du partage (ms) : un quota trop vieux ne s'affiche pas. */
  maintenant: number
  testid: string
}): React.JSX.Element {
  const [ouvert, setOuvert] = useState(false)
  const coqueRef = useRef<HTMLDivElement>(null)
  const barreRef = useRef<HTMLButtonElement>(null)
  const listeRef = useRef<HTMLDivElement>(null)
  const idListe = useId()
  const courante = personnes.find((p) => p.cle === choisie) ?? personnes[0]

  const fermer = (rendreLeFocus: boolean): void => {
    setOuvert(false)
    if (rendreLeFocus) barreRef.current?.focus()
  }

  // Un clic hors du menu le referme.
  useEffect(() => {
    if (!ouvert) return
    const dehors = (event: PointerEvent): void => {
      if (event.target instanceof Node && !coqueRef.current?.contains(event.target))
        setOuvert(false)
    }
    document.addEventListener('pointerdown', dehors)
    return () => document.removeEventListener('pointerdown', dehors)
  }, [ouvert])

  // La liste s'ouvre dans la couche du dessus (`popover`) : son panneau ne fait qu'une ligne et coupe ce
  // qui en dépasse. La personne affichée prend le focus : un choix au clavier part d'elle.
  useEffect(() => {
    if (!ouvert) return
    const liste = listeRef.current
    liste?.showPopover?.()
    const cible =
      liste?.querySelector<HTMLElement>('[aria-selected="true"]') ??
      liste?.querySelector<HTMLElement>('[role="option"]')
    cible?.focus({ preventScroll: true })
    cible?.scrollIntoView?.({ block: 'nearest' })
  }, [ouvert])

  const naviguer = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    const options = [...(listeRef.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? [])]
    const rang = options.indexOf(document.activeElement as HTMLElement)
    const vers =
      event.key === 'ArrowDown'
        ? Math.min(options.length - 1, rang + 1)
        : event.key === 'ArrowUp'
          ? Math.max(0, rang - 1)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? options.length - 1
              : null
    if (vers === null) return
    event.preventDefault()
    options[vers]?.focus()
  }

  return (
    <div
      ref={coqueRef}
      className={`choix-collegue${ouvert ? ' is-ouvert' : ''}`}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && ouvert) {
          event.stopPropagation()
          fermer(true)
        }
      }}
      onBlur={(event) => {
        // Le focus quitte le menu (Tab) : la liste se referme.
        if (
          ouvert &&
          event.relatedTarget instanceof Node &&
          !coqueRef.current?.contains(event.relatedTarget)
        )
          setOuvert(false)
      }}
    >
      <button
        ref={barreRef}
        type="button"
        className="choix-collegue-barre"
        data-testid={testid}
        aria-haspopup="listbox"
        aria-expanded={ouvert}
        aria-controls={ouvert ? idListe : undefined}
        aria-label={ariaBarre}
        title={courante.titre}
        onClick={() => setOuvert((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown' && !ouvert) {
            event.preventDefault()
            setOuvert(true)
          }
        }}
      >
        <Personne personne={courante} maintenant={maintenant} jauge="is-courte" />
        <span className="choix-collegue-chevron" aria-hidden="true">
          <Glyphe>▾</Glyphe>
        </span>
      </button>
      {ouvert && (
        <div
          ref={listeRef}
          id={idListe}
          className="choix-collegue-liste"
          popover="manual"
          role="listbox"
          aria-label={aria}
          data-testid={`${testid}-liste`}
          onKeyDown={naviguer}
        >
          {personnes.map((p) => (
            <div
              key={p.cle ?? ''}
              role="option"
              tabIndex={-1}
              aria-selected={p.cle === choisie}
              className="choix-collegue-option"
              data-testid={p.testid}
              title={p.titre}
              onClick={() => {
                onChoisir(p.cle)
                fermer(true)
              }}
              onKeyDown={(event) => {
                if (event.key !== 'Enter' && event.key !== ' ') return
                event.preventDefault()
                onChoisir(p.cle)
                fermer(true)
              }}
            >
              <Personne personne={p} maintenant={maintenant} jauge="is-longue" />
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
