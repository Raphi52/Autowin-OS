/**
 * LE PEINTRE DE LA BORDURE LUMINEUSE, dans son propre fil : il reçoit les canvas des blocs en cours et les
 * repeint à la cadence de la vidéo, sans réveiller la page (reflet-du-pin.ts, `ouvrirLePeintre`).
 */
import { creerPeintre, type OrdreAuPeintre } from './reflet-du-pin'

const executer = creerPeintre()
self.onmessage = (message: MessageEvent<OrdreAuPeintre>) => executer(message.data)
self.postMessage('pret')
