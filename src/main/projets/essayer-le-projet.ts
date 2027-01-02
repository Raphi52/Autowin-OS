/**
 * ESSAYER LE PROJET D'UN FIL, comme sa fiche (`PROJET.md`) dit de l'ouvrir : sa commande, puis la page
 * qu'elle sert, ou son fichier.
 *
 * La fiche est un fichier du projet, donc une donnée : rien de ce qu'elle fait exécuter ne part sans que
 * l'utilisateur l'ait accepté mot pour mot, et un mot changé redemande son accord. Les accords vivent
 * chez Autowin, hors du projet. Le processus (démarrage, sortie, arrêt de tout son arbre) est celui du
 * bouton « Lancer » (`scripts-copie-main.ts`).
 */
import { readFile, stat } from 'node:fs/promises'
import { connect } from 'node:net'
import { extname, isAbsolute, relative } from 'node:path'
import { pathToFileURL } from 'node:url'
import { LancementsParDossier, choisirPort } from '../app/scripts-copie-main'
import { resolveInsideRoot } from '../fichiers/project-files'
import { deposerFichier } from '../gel/ecriture-hors-fil'
import type { FicheDuProjet } from '../../shared/fiche-projet'
import type { EtatDeLEssai } from '../../shared/guide-du-projet'
import { normaliserUrlNavigateur } from '../../shared/navigateur'
import type { EtatLancement } from '../../shared/scripts-copie'

/** Montrés dans le navigateur du fil ; tout autre fichier s'ouvre avec son programme, donc sur accord. */
const PAGES = new Set(['.html', '.htm', '.svg', '.png', '.jpg', '.jpeg', '.webp', '.gif'])

const PAS_DU_GUET_MS = 300
/** Une adresse annoncée n'est peut-être pas la bonne (serveur de données avant la page). */
const PREFERENCE_A_LA_FICHE_MS = 5_000

const ARRETE: EtatDeLEssai = { statut: 'arrete', tourne: false, lignes: [] }

const adresseLocale = (adresse: string): boolean =>
  /^https?:\/\/(localhost|127(\.\d+){3}|0\.0\.0\.0|\[::1\])(:\d+)?\//i.test(adresse)

/** Quelqu'un répond-il à cette adresse ? */
export function adresseRepond(adresse: string): Promise<boolean> {
  const url = new URL(adresse)
  return new Promise((ok) => {
    const prise = connect({
      host: url.hostname.replace(/^\[|\]$/g, ''),
      port: Number(url.port) || (url.protocol === 'https:' ? 443 : 80)
    })
    const rendre = (oui: boolean): void => {
      prise.destroy()
      ok(oui)
    }
    prise.setTimeout(1_000, () => rendre(false))
    prise.once('connect', () => rendre(true))
    prise.once('error', () => rendre(false))
  })
}

interface PlanDEssai {
  commande: string
  adresse: string
  fichier: string
  /** Ce que l'utilisateur doit accepter mot pour mot ; vide quand rien ne s'exécute. */
  aAccepter: string
}

/** Ce que la fiche demande vraiment de faire ; `null` si elle cache des signes invisibles. */
function planDe(essai: FicheDuProjet['essai']): PlanDEssai | null {
  // Un bloc de plusieurs lignes : le shell de Windows n'en jouerait que la première.
  const commande = essai.commande
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .join(' && ')
  const ecrite = normaliserUrlNavigateur(essai.adresse) ?? ''
  const locale = ecrite !== '' && adresseLocale(ecrite)
  // Une commande ne sert que des pages de ce poste : une adresse lointaine à côté d'elle est ignorée.
  const adresse = (locale || !commande ? ecrite : '').replace('//0.0.0.0', '//localhost')
  const fichier = essai.fichier.trim()
  const aAccepter = [
    commande,
    locale ? '' : adresse,
    fichier && !PAGES.has(extname(fichier).toLowerCase()) ? fichier : ''
  ]
    .filter(Boolean)
    .join('\n')
  // Un retour de texte inversé ou un caractère invisible ferait accepter autre chose que ce qui est lu.
  if (/[\p{Cc}\p{Cf}]/u.test(`${commande}${adresse}${fichier}`)) return null
  return { commande, adresse, fichier, aAccepter }
}

interface Essai {
  etat: EtatDeLEssai
  dossier: string
  plan: PlanDEssai
  annoncee?: string
  /** L'adresse de la fiche répondait déjà avant le lancement : un autre programme tient ce port. */
  portPris: boolean
}

export interface OptionsDesEssais {
  /** Où sont gardés les accords de l'utilisateur, hors du projet. */
  fichierDesAccords: string
  /** Ouvre un fichier avec son programme ; rend le refus du système, vide si tout va bien. */
  ouvrirFichier: (chemin: string) => Promise<string>
  notifier?: (fil: string, etat: EtatDeLEssai) => void
  /** Sans réponse au bout de ce délai, l'adresse de la fiche est dite muette. */
  delaiMuetMs?: number
  /** Sans adresse à attendre, un programme encore là après ce délai tourne dans sa propre fenêtre. */
  delaiFenetreMs?: number
}

export class EssaisDeProjet {
  private readonly essais = new Map<string, Essai>()
  private readonly enVol = new Map<string, Promise<EtatDeLEssai>>()
  /** Arrêtés pendant leur démarrage : leur commande ne doit plus partir. */
  private readonly annules = new Set<string>()
  private accords: Promise<Record<string, string>> | undefined
  private readonly lancements: LancementsParDossier

  constructor(private readonly options: OptionsDesEssais) {
    this.lancements = new LancementsParDossier({
      notifier: (fil, lancement) => this.suivre(fil, lancement),
      lire: async (_dossier, fil) => ({
        scripts: {
          source: 'autowin',
          lancement: this.essais.get(fil)?.plan.commande,
          copier: []
        }
      }),
      choisirPort: async (fil) => {
        const port = await choisirPort(fil)
        if (this.annules.has(fil)) throw new Error('essai arrêté avant son démarrage')
        return port
      }
    })
  }

  etat(fil: string): EtatDeLEssai {
    return this.essais.get(fil)?.etat ?? ARRETE
  }

  /** `accord` : le texte que l'utilisateur vient d'accepter, tel que l'écran le lui a montré. */
  demarrer(
    fil: string,
    dossier: string,
    essai: FicheDuProjet['essai'],
    accord?: string
  ): Promise<EtatDeLEssai> {
    const deja = this.enVol.get(fil)
    if (deja) return deja
    this.annules.delete(fil)
    const promesse = this.jouer(fil, dossier, essai, accord).finally(() => this.enVol.delete(fil))
    this.enVol.set(fil, promesse)
    return promesse
  }

  async arreter(fil: string): Promise<EtatDeLEssai> {
    this.annules.add(fil)
    const essai = this.essais.get(fil)
    this.essais.delete(fil)
    await this.lancements.arreter(fil)
    if (essai) this.options.notifier?.(fil, ARRETE)
    return this.etat(fil)
  }

  async arreterTout(): Promise<void> {
    await Promise.all(
      [...new Set([...this.essais.keys(), ...this.enVol.keys()])].map((fil) => this.arreter(fil))
    )
  }

  private async jouer(
    fil: string,
    dossier: string,
    demande: FicheDuProjet['essai'],
    accord?: string
  ): Promise<EtatDeLEssai> {
    const plan = planDe(demande)
    const courant = this.essais.get(fil)
    if (courant?.etat.tourne) {
      if (courant.etat.statut !== 'echec' && plan?.aAccepter === courant.plan.aAccepter)
        return courant.etat
      this.essais.delete(fil)
      await this.lancements.arreter(fil)
    }
    const essai: Essai = {
      dossier,
      plan: plan ?? { commande: '', adresse: '', fichier: '', aAccepter: '' },
      portPris: false,
      etat: ARRETE
    }
    this.essais.set(fil, essai)
    if (!plan) return this.changer(fil, essai, { statut: 'echec', raison: 'illisible' })
    if (plan.aAccepter && !(await this.accepte(dossier, plan.aAccepter, accord)))
      return this.changer(fil, essai, { statut: 'accord', aAccepter: plan.aAccepter, dossier })
    if (!plan.commande) return this.montrer(fil, essai)

    essai.portPris = plan.adresse !== '' && (await adresseRepond(plan.adresse))
    this.changer(fil, essai, { statut: 'demarre', commande: plan.commande })
    try {
      await this.lancements.demarrer(fil, dossier)
    } catch (erreur) {
      if (!this.annules.has(fil)) throw erreur
    }
    void this.guetter(fil, essai)
    return this.etat(fil)
  }

  /** Accepté maintenant, ou déjà accepté pour ce dossier, au mot près. */
  private async accepte(dossier: string, texte: string, accord?: string): Promise<boolean> {
    this.accords ??= readFile(this.options.fichierDesAccords, 'utf8')
      .then((lu) => JSON.parse(lu) as Record<string, string>)
      .catch(() => ({}))
    const accords = await this.accords
    if (accord === texte) {
      accords[dossier] = texte
      deposerFichier(this.options.fichierDesAccords, JSON.stringify(accords, null, 2))
    }
    return Object.hasOwn(accords, dossier) && accords[dossier] === texte
  }

  private changer(fil: string, essai: Essai, suite: Partial<EtatDeLEssai>): EtatDeLEssai {
    essai.etat = { tourne: false, lignes: [], ...suite } as EtatDeLEssai
    // Un essai arrêté ou remplacé entre-temps n'écrit plus rien à l'écran.
    if (this.essais.get(fil) === essai) this.options.notifier?.(fil, essai.etat)
    return this.etat(fil)
  }

  /** Ouvre ce que la fiche montre, une fois la commande finie ou quand il n'y en a pas. */
  private async montrer(fil: string, essai: Essai): Promise<EtatDeLEssai> {
    const { commande, adresse, fichier } = essai.plan
    const base = { ...(commande ? { commande } : {}), lignes: essai.etat.lignes }
    if (!fichier && adresse) {
      if (adresseLocale(adresse) && !(await adresseRepond(adresse)))
        return this.changer(fil, essai, { ...base, statut: 'echec', raison: 'muet' })
      return this.changer(fil, essai, { ...base, statut: 'ouvert', adresse })
    }
    const relatif = isAbsolute(fichier) ? relative(essai.dossier, fichier) : fichier
    const chemin = await resolveInsideRoot(essai.dossier, relatif)
    const present = chemin && (await stat(chemin).catch(() => null))?.isFile()
    if (!chemin || !present)
      return this.changer(fil, essai, { ...base, statut: 'echec', raison: 'fichier' })
    if (this.essais.get(fil) !== essai) return this.etat(fil)
    if (PAGES.has(extname(chemin).toLowerCase()))
      return this.changer(fil, essai, {
        ...base,
        statut: 'ouvert',
        adresse: pathToFileURL(chemin).href
      })
    const refus = await this.options.ouvrirFichier(chemin)
    return this.changer(
      fil,
      essai,
      refus
        ? { statut: 'echec', raison: 'fichier', lignes: [refus] }
        : { ...base, statut: 'ouvert' }
    )
  }

  private suivre(fil: string, lancement: EtatLancement): void {
    const essai = this.essais.get(fil)
    if (!essai) return
    const { lignes, code } = lancement
    const { commande, fichier } = essai.plan
    if (lancement.statut === 'en-cours') {
      essai.annoncee =
        lancement.adresse && (normaliserUrlNavigateur(lancement.adresse) ?? undefined)
      this.changer(fil, essai, { ...essai.etat, tourne: true, lignes })
    } else if (lancement.statut === 'echec') {
      this.changer(fil, essai, {
        statut: 'echec',
        raison: 'commande',
        commande,
        code,
        lignes: lignes.length || !lancement.erreur ? lignes : [lancement.erreur]
      })
    } else if (lancement.statut === 'termine') {
      const servait = essai.etat.adresse !== undefined
      this.changer(fil, essai, { statut: 'termine', commande, code, lignes })
      if (fichier && !servait) void this.montrer(fil, essai)
    }
  }

  /** Suit le démarrage jusqu'à une page qui répond, tant que la commande est là. */
  private async guetter(fil: string, essai: Essai): Promise<void> {
    const debut = Date.now()
    let annonceeDepuis: number | undefined
    const { adresse } = essai.plan
    const enRoute = (): boolean => this.essais.get(fil) === essai && essai.etat.tourne
    while (enRoute()) {
      const { annoncee } = essai
      if (annoncee) annonceeDepuis ??= Date.now()
      const delaFiche = adresse && !essai.portPris && (await adresseRepond(adresse)) ? adresse : ''
      const preferee =
        !adresse ||
        essai.portPris ||
        Date.now() - (annonceeDepuis ?? Date.now()) >= PREFERENCE_A_LA_FICHE_MS
      const page =
        delaFiche || (annoncee && preferee && (await adresseRepond(annoncee)) ? annoncee : '')
      if (!enRoute()) return
      const base = { commande: essai.plan.commande, tourne: true, lignes: essai.etat.lignes }
      if (page) {
        this.changer(fil, essai, { ...base, statut: 'ouvert', adresse: page })
        return
      }
      const attente = Date.now() - debut
      if (essai.etat.statut === 'demarre') {
        if (adresse && attente > (this.options.delaiMuetMs ?? 90_000))
          this.changer(fil, essai, { ...base, statut: 'echec', raison: 'muet' })
        else if (!adresse && !annoncee && attente > (this.options.delaiFenetreMs ?? 10_000))
          this.changer(fil, essai, { ...base, statut: 'ouvert' })
      }
      await new Promise((ok) => setTimeout(ok, PAS_DU_GUET_MS))
    }
  }
}

/**
 * LES essais de l'app. Ils vivent ici, sans Electron : `gardes/arret-avant-suppression.ts` doit pouvoir
 * arrêter celui d'un fil supprimé sans charger les canaux.
 */
let essaisDeLApp: EssaisDeProjet | null = null

export function poserLesEssais(essais: EssaisDeProjet | null): void {
  essaisDeLApp = essais
}

export function arreterLEssaiDuFil(fil: string): void {
  void essaisDeLApp?.arreter(fil)
}
