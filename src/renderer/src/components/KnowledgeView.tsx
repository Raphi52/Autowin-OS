import { lazy, Suspense } from 'react'
import { Spinner } from './Spinner'
import './ViewPage.css'
import './DomainShell.css'

// Le moteur 3D pèse près d'un tiers du code de l'app : il ne se charge qu'à l'ouverture de cet écran.
const GraphView = lazy(() =>
  import('./GraphView').then((module) => ({ default: module.GraphView }))
)

export function KnowledgeView({
  active,
  onCleanMemory
}: {
  active: boolean
  onCleanMemory: (brainLabel: string) => void
}): React.JSX.Element {
  return (
    <section className="view-page domain-shell" data-testid="knowledge-view">
      <div className="domain-content">
        <Suspense fallback={<Spinner lg />}>
          <GraphView active={active} onCleanMemory={onCleanMemory} />
        </Suspense>
      </div>
    </section>
  )
}
