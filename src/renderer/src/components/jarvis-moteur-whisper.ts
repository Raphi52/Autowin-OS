/**
 * LE MOTEUR D'ÉCOUTE LOCAL — même contrat que `webkitSpeechRecognition`, mais qui FONCTIONNE ici.
 *
 * MESURÉ sur cette application : le moteur de Chromium rend le code `network` (capture datée du
 * 2026-08-31, chemin cité dans l'en-tête de `src/main/media/whisper-local.ts`) — le micro s'ouvrait, et
 * rien n'était jamais reconnu. La CAUSE de ce code n'est pas établie ici, et n'a pas besoin de
 * l'être pour décider : le moteur natif ne rend rien. Ce moteur-ci lit le micro
 * lui-même, découpe sur le silence (`whisper-audio.ts`), et fait transcrire chaque phrase par la CLI
 * whisper.cpp installée en local, via le processus principal.
 *
 * Il expose EXACTEMENT la forme attendue par le widget (`start` / `stop` / `onresult` / `onend` /
 * `onerror`), pour que le reste de Jarvis — mot d'éveil, bip, envoi de l'ordre — ne change pas d'une
 * ligne, et que ses tests restent valables.
 *
 * DEUX GARDES apprises de la panne d'origine :
 *  - une transcription VIDE ne remonte pas : whisper rend du vide sur le bruit ambiant, et un ordre
 *    vide envoyé à Jarvis serait pire que le silence.
 *  - après `stop()`, plus rien ne remonte, même un segment déjà parti en transcription. Un dernier
 *    résultat arrivé après l'arrêt ferait agir Jarvis micro éteint.
 */
import {
  MS_PAROLE_MINIMUM,
  MS_SILENCE_FIN,
  SEUIL_MIN,
  SEUIL_PAROLE,
  TAUX_WHISPER,
  avancerVad,
  coller,
  encoderWav16k,
  etatVadInitial,
  niveau,
  seuilValide,
  type EtatVad
} from './whisper-audio'

/** Le contrat commun aux deux moteurs (Web Speech et Whisper local). */
export interface MoteurVocal {
  continuous: boolean
  interimResults: boolean
  lang: string
  onresult: ((e: unknown) => void) | null
  onend: (() => void) | null
  onerror: ((e: unknown) => void) | null
  start(): void
  stop(): void
  abort?(): void
  /**
   * OPTIONNELS, et c'est structurel : le contrat est partagé avec `webkitSpeechRecognition`, qui ne
   * les connaîtra jamais. Les rendre obligatoires casserait la branche de secours et ses tests.
   *  - `onniveau` : niveau efficace BRUT de chaque bloc (avant toute normalisation) — la jauge.
   *  - `seuilParole` : sensibilité choisie par l'utilisateur, sinon `SEUIL_PAROLE`.
   */
  onniveau?: ((rms: number) => void) | null
  seuilParole?: number
  /** Seul Jarvis anticipe la fin d'un ordre. L’enregistreur garde le son entier. */
  commandeVocale?: boolean
  verrouiller?(verrouille: boolean): void
}

export type FabriqueMoteur = new () => MoteurVocal

interface PisteAudio {
  stop(): void
}
interface FluxAudio {
  getTracks(): readonly PisteAudio[]
}
interface NoeudConnectable {
  connect(destination: unknown): void
  disconnect(): void
}
interface NoeudTraitement extends NoeudConnectable {
  onaudioprocess:
    ((e: { inputBuffer: { getChannelData(canal: number): Float32Array } }) => void) | null
}
interface ContexteAudio {
  sampleRate: number
  destination: unknown
  createMediaStreamSource(flux: FluxAudio): NoeudConnectable
  createScriptProcessor(taille: number, entrees: number, sorties: number): NoeudTraitement
  close(): Promise<void>
}

export interface DependancesWhisper {
  micro: () => Promise<FluxAudio>
  contexte: () => ContexteAudio
  transcrire: (wav: Uint8Array) => Promise<string>
}

/** À 16 kHz, 4 096 échantillons retardent chaque observation de 256 ms. Pour les ordres,
 * une mesure toutes les 64 ms permet de travailler pendant le silence de fin. */
const TAILLE_TAMPON = 4096
const TAILLE_TAMPON_COMMANDE = 1024
/** La virgule après le nom peut durer un quart de seconde. Un calcul à cet instant
 * ralentirait l’ordre qui suit. Une fois la phrase engagée, on peut anticiper plus tôt. */
const MS_PAUSE_INITIALE = 300
const MS_PAUSE_COMMANDE = 180
/** Un aperçu lancé à 1,2 s sur un ordre bref occupe encore le processeur à sa fin.
 * La dictée et l'enregistrement gardent leur cadence d'affichage. */
const MS_APERCU_COMMANDE = 2400

/**
 * LES PARTIELS — ce qui dit « je t'entends » PENDANT que tu parles.
 *
 * Le défaut réel : ce moteur ne rendait QUE des phrases figées. Entre le moment où l'utilisateur
 * commence à parler et le moment où l'ordre part, il fallait attendre la fin de la phrase, puis
 * 700 ms de silence (`MS_SILENCE_FIN`), puis la transcription. Rien ne bougeait à l'écran, et
 * surtout le BIP d'éveil — le seul signal qui dit « parle maintenant » — n'arrivait qu'après. Le
 * widget, lui, était déjà prêt : il pose `interimResults = true` et `reagirAParole` bipe sur le
 * partiel (`JarvisWidget.tsx`, commentaire de `auResultat`). C'est le moteur qui ne l'a jamais
 * honoré : `interimResults` y était à `false` en dur et aucun partiel n'était produit.
 *
 * Les seuils sont en ÉCHANTILLONS, pas en millisecondes d'horloge : un compteur d'échantillons se
 * prouve sans micro ni faux temps, et il suit le vrai débit audio plutôt que le temps mural.
 *
 * DEUX seuils DISTINCTS, et ils ne se cumulent pas : `MINIMUM` commande le PREMIER partiel de la
 * phrase, `INTERVALLE` espace les suivants. Les cumuler rendrait le minimum décoratif — le premier
 * partiel n'arriverait qu'à 1500 ms, et le seuil de 1200 ms ne déciderait jamais de rien.
 *
 * TROIS GARDES, chacune pour une panne précise :
 *  - jamais de partiel sous `MS_PARTIEL_MINIMUM` de parole : sur un fragment plus court, whisper
 *    rend du vide ou du faux, et un faux partiel ferait biper Jarvis sur du bruit ;
 *  - un seul partiel en vol, et AUCUN pendant qu'une phrase figée est en transcription : deux CLI
 *    whisper en parallèle se disputent le CPU, ce qui rendrait tout PLUS lent, à l'envers du but ;
 *  - un partiel qui revient après `stop()`, ou après la fin de la phrase, est jeté : il afficherait
 *    de la parole micro éteint.
 */
const MS_PARTIEL_MINIMUM = 1200
const MS_PARTIEL_INTERVALLE = 1500

/**
 * LA VRAIE CAUSE D'UN MICRO QUI NE S'OUVRE PAS.
 *
 * DEFAUT VECU (2026-09-03) : cinq pannes distinctes rendaient le MEME code, donc le meme message
 * « autorisez le microphone ». Mesure faite sur la machine de l'utilisateur : autorisation micro
 * Windows a « Allow » aux trois niveaux, session bureau a distance, et TOUTES les entrees de
 * capture a l'etat 8 (debranchee) — il n'y avait donc RIEN a autoriser, et le message envoyait
 * chercher un reglage deja bon. `getUserMedia` rejette avec un `DOMException` dont le NOM dit la
 * panne : on le garde au lieu de le jeter.
 */
export function codeErreurMicro(cause: unknown): string {
  const nom = (cause as { name?: unknown } | null)?.name
  switch (typeof nom === 'string' ? nom : '') {
    case 'NotAllowedError':
    case 'PermissionDeniedError':
    case 'SecurityError':
      return 'micro-refuse'
    case 'NotFoundError':
    case 'DevicesNotFoundError':
      return 'micro-absent'
    case 'NotReadableError':
    case 'TrackStartError':
      return 'micro-occupe'
    case 'OverconstrainedError':
    case 'ConstraintNotSatisfiedError':
      return 'micro-introuvable'
    default:
      return 'micro-indisponible'
  }
}

export function fabriqueWhisper(deps: DependancesWhisper): FabriqueMoteur {
  return class MoteurWhisper implements MoteurVocal {
    continuous = true
    interimResults = false
    lang = 'fr-FR'
    onresult: ((e: unknown) => void) | null = null
    onend: (() => void) | null = null
    onerror: ((e: unknown) => void) | null = null
    onniveau: ((rms: number) => void) | null = null
    seuilParole = SEUIL_PAROLE
    commandeVocale = false

    private actif = false
    private verrouille = false
    private session = 0
    private flux: FluxAudio | null = null
    private ctx: ContexteAudio | null = null
    private source: NoeudConnectable | null = null
    private noeud: NoeudTraitement | null = null
    private vad: EtatVad = etatVadInitial
    /** Un aperçu de la phrase précédente peut revenir alors que l’on parle de nouveau. */
    private phrase = 0
    /** Les transcriptions sont mises à la queue : deux CLI whisper en parallèle se disputeraient le CPU. */
    private file: Promise<void> = Promise.resolve()
    /**
     * Combien de phrases figées attendent ou transcrivent. Un COMPTEUR, pas un booléen : la file est
     * sérielle, donc pendant que la phrase A transcrit, la phrase B peut déjà être enfilée. Un
     * booléen remis à false à la fin de A laisserait un partiel démarrer à côté de B.
     */
    private figesEnAttente = 0
    /** Un seul calcul facultatif à la fois, aperçu ou fin probable. */
    private apercuEnCours = false
    private anticipation: Promise<string | null> | null = null
    /** Une pause suivie d'une reprise a déjà mobilisé Whisper, comme un aperçu en pleine voix. */
    private depuisApercu: number | null = null

    start(): void {
      if (this.actif) return
      this.actif = true
      this.vad = etatVadInitial
      void this.ouvrir()
    }

    stop(): void {
      if (!this.actif) return
      this.actif = false
      this.fermer()
      this.onend?.()
    }

    abort(): void {
      this.stop()
    }

    verrouiller(verrouille: boolean): void {
      this.verrouille = verrouille
      if (verrouille) this.oublierAudio()
    }

    /** Les calculs peuvent finir après un déverrouillage ou un redémarrage du même moteur. */
    private oublierAudio(): void {
      this.session += 1
      this.vad = etatVadInitial
      this.anticipation = null
      this.depuisApercu = null
    }

    private async ouvrir(): Promise<void> {
      try {
        const flux = await deps.micro()
        if (!this.actif) {
          // L'utilisateur a coupé pendant la demande d'autorisation : on ne laisse pas un micro ouvert.
          for (const piste of flux.getTracks()) piste.stop()
          return
        }
        this.flux = flux
        const ctx = deps.contexte()
        this.ctx = ctx
        this.source = ctx.createMediaStreamSource(flux)
        const taille = this.commandeVocale ? TAILLE_TAMPON_COMMANDE : TAILLE_TAMPON
        const noeud = ctx.createScriptProcessor(taille, 1, 1)
        this.noeud = noeud
        noeud.onaudioprocess = (e): void => this.auBloc(e.inputBuffer.getChannelData(0))
        this.source.connect(noeud)
        noeud.connect(ctx.destination)
      } catch (cause) {
        this.actif = false
        this.fermer()
        this.onerror?.({ error: codeErreurMicro(cause) })
        this.onend?.()
      }
    }

    private auBloc(donnees: Float32Array): void {
      if (!this.actif || !this.ctx || this.verrouille) return
      // COPIE obligatoire : le tampon du noeud est réutilisé au bloc suivant, le garder tel quel
      // ferait transcrire de l'audio écrasé.
      const bloc = new Float32Array(donnees)
      const taux = this.ctx.sampleRate || TAUX_WHISPER
      // La jauge est nourrie ICI, sur le signal brut : après `encoderWav16k` le gain de
      // normalisation aurait déjà remonté un micro faible, et la jauge afficherait « plein ».
      const rms = niveau(bloc)
      this.onniveau?.(rms)
      const seuil = seuilValide(this.seuilParole)
      // Une syllabe faible sous le seuil choisi mérite quand même d'être retranscrite.
      // Vérifier aussi le dernier bloc, avant que la découpe ne réinitialise le silence.
      if (rms >= SEUIL_MIN) this.anticipation = null
      const pas = avancerVad(this.vad, bloc, taux, seuil)
      const parlaitAvant = this.vad.parle
      this.vad = pas.etat
      if (!parlaitAvant && this.vad.parle) this.phrase += 1
      if (!this.vad.parle) {
        if (pas.segment) this.enfiler(pas.segment, taux, this.anticipation)
        this.anticipation = null
        this.depuisApercu = null
        return
      }
      if (this.depuisApercu !== null) this.depuisApercu += bloc.length
      if (this.figesEnAttente > 0 || this.apercuEnCours) return
      if (this.vad.echantillonsSilence > 0) {
        if (rms < SEUIL_MIN) this.anticiperFin(taux)
        return
      }
      this.peutEtrePartiel(taux)
    }

    /** Le silence restant est provisoire. Seule la vraie fin de phrase autorise l'envoi. */
    private anticiperFin(taux: number): void {
      if (!this.commandeVocale || this.anticipation) return
      const { echantillonsParole, echantillonsSilence, tampon } = this.vad
      if (echantillonsParole < (MS_PAROLE_MINIMUM / 1000) * taux) return
      const pause =
        echantillonsParole < (MS_PARTIEL_MINIMUM / 1000) * taux
          ? MS_PAUSE_INITIALE
          : MS_PAUSE_COMMANDE
      if (echantillonsSilence < (pause / 1000) * taux) return
      const reste = Math.ceil((MS_SILENCE_FIN / 1000) * taux) - echantillonsSilence
      this.anticipation = this.preparer(coller([...tampon, new Float32Array(reste)]), taux)
    }

    private preparer(audio: Float32Array, taux: number): Promise<string | null> {
      this.depuisApercu = 0
      this.apercuEnCours = true
      return this.transcrire(encoderWav16k(audio, taux)).finally(() => {
        this.apercuEnCours = false
      })
    }

    private peutEtrePartiel(taux: number): void {
      if (!this.interimResults) return
      const minimum = this.commandeVocale ? MS_APERCU_COMMANDE : MS_PARTIEL_MINIMUM
      if (this.vad.echantillonsParole < (minimum / 1000) * taux) return
      if (this.depuisApercu !== null && this.depuisApercu < (MS_PARTIEL_INTERVALLE / 1000) * taux)
        return
      const phrase = this.phrase
      void this.preparer(coller(this.vad.tampon), taux).then((texte) => {
        // Un aperçu manqué ou périmé ne doit ni armer la phrase suivante ni couper l'écoute.
        if (!texte || !this.vad.parle || this.phrase !== phrase) return
        this.onresult?.({
          resultIndex: 0,
          results: [Object.assign([{ transcript: texte }], { isFinal: false })]
        })
      })
    }

    /** null signale un échec technique, distinct d'un silence reconnu. */
    private async transcrire(wav: Uint8Array): Promise<string | null> {
      try {
        return (await deps.transcrire(wav)).trim()
      } catch {
        return null
      }
    }

    private enfiler(
      segment: Float32Array,
      taux: number,
      anticipation: Promise<string | null> | null
    ): void {
      const session = this.session
      this.figesEnAttente += 1
      this.file = this.file.then(async () => {
        let texte = anticipation ? await anticipation : null
        if (this.session !== session) return
        if (!texte) {
          // Un aperçu vide ou en erreur n'est pas une preuve de silence. Reprendre le vrai son.
          const wav = encoderWav16k(segment, taux)
          texte = await this.transcrire(wav)
          if (texte === null && !anticipation && this.session === session)
            texte = await this.transcrire(wav)
        }
        if (this.session !== session) return
        if (texte === null) {
          this.onerror?.({ error: 'transcription-impossible' })
          return
        }
        if (texte === '') return
        this.onresult?.({
          resultIndex: 0,
          results: [Object.assign([{ transcript: texte }], { isFinal: true })]
        })
      })
      this.file = this.file.finally(() => {
        this.figesEnAttente -= 1
      })
    }

    private fermer(): void {
      if (this.noeud) {
        this.noeud.onaudioprocess = null
        this.noeud.disconnect()
      }
      this.source?.disconnect()
      for (const piste of this.flux?.getTracks() ?? []) piste.stop()
      void this.ctx?.close()
      this.noeud = null
      this.source = null
      this.flux = null
      this.ctx = null
      this.oublierAudio()
    }
  }
}

/** Les dépendances RÉELLES du navigateur : ce câblage n'est pas testable hors fenêtre, il reste nu. */
/**
 * D'OÙ VIENT LE SON : le micro, ou ce que la machine JOUE.
 *
 * `haut-parleurs` sert au mode conversation téléphonique : pour transcrire l'INTERLOCUTEUR (Teams,
 * Meet, un téléphone en haut-parleur), il faut capter la sortie audio du système, pas le micro. Sous
 * Windows, Electron le rend via `getDisplayMedia` : le processus principal répond à la demande avec
 * `audio: 'loopback'` (voir `src/main/media/audio-loopback.ts`). La piste VIDÉO qui accompagne la réponse
 * est coupée immédiatement — on ne filme pas l'écran, on n'en veut que le son.
 */
export type SourceAudio = 'micro' | 'haut-parleurs'

/** La piste vidéo imposée par la capture d'écran : ouverte par Chromium, inutile ici, et coûteuse
 * si on la laisse tourner (une image d'écran encodée en continu). */
async function fluxSonSysteme(): Promise<FluxAudio> {
  const media = navigator.mediaDevices as unknown as {
    getDisplayMedia?: (c: unknown) => Promise<MediaStream>
  }
  // Ces deux messages RESTENT EN FRANÇAIS : jamais affichés, `codeErreurMicro` ne lit
  // que le `name` de l'erreur pour en tirer le message traduit.
  if (!media.getDisplayMedia)
    throw Object.assign(new Error('capture du son système indisponible'), {
      name: 'NotFoundError'
    })
  const flux = await media.getDisplayMedia({ audio: true, video: true })
  for (const piste of flux.getVideoTracks?.() ?? []) {
    piste.stop()
    flux.removeTrack?.(piste)
  }
  if ((flux.getAudioTracks?.() ?? []).length === 0) {
    for (const piste of flux.getTracks()) piste.stop()
    throw Object.assign(new Error('aucun son système capté'), { name: 'NotReadableError' })
  }
  return flux as unknown as FluxAudio
}

export function dependancesNavigateur(
  transcrire: (wav: Uint8Array) => Promise<string>,
  peripherique?: string,
  source: SourceAudio = 'micro'
): DependancesWhisper {
  return {
    micro: () =>
      source === 'haut-parleurs'
        ? fluxSonSysteme()
        : (navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              channelCount: 1,
              // Sans `deviceId`, Windows impose SON micro par défaut — souvent celui d'une webcam,
              // c'est-à-dire le niveau trop bas mesuré comme cause du charabia.
              ...(peripherique ? { deviceId: { exact: peripherique } } : {})
            }
          }) as unknown as Promise<FluxAudio>),
    contexte: () =>
      new (window as unknown as { AudioContext: new (o?: unknown) => ContexteAudio }).AudioContext({
        sampleRate: TAUX_WHISPER
      }),
    transcrire
  }
}
