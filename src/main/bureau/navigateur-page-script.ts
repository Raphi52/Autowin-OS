/**
 * SCRIPTS DE PAGE du navigateur intégré (lot 1/5, 2026-10-29).
 *
 * Ce fichier ne contient que des SOURCES JavaScript, jouées dans la page par
 * `webContents.executeJavaScriptInIsolatedWorld` (voir `navigateur-integre.ts`). Rien ici ne
 * s'exécute dans le processus principal.
 *
 * POURQUOI UN MONDE ISOLÉ : la page voit le même DOM, mais pas nos variables ni nos fonctions.
 * Elle ne peut donc ni lire la file des messages, ni remplacer `querySelectorAll` pour tromper
 * l'instantané, ni fausser la garde « champ de mot de passe ».
 *
 * POURQUOI UNE CHAÎNE ET PAS `fonction.toString()` : le compilateur peut réécrire une fonction
 * (aides `__name`, transpilation) ; sa source n'est alors plus jouable seule dans la page. Une
 * chaîne brute (`String.raw`) part telle quelle. Elle est testée en vrai DOM
 * (`navigateur-page-script.test.ts`, happy-dom).
 *
 * CANAL DE RETOUR VERS LE PRINCIPAL (élément choisi, sortie du mode) :
 *   1. la page range chaque message dans `window.__awNav.file` (monde isolé, invisible de la page) ;
 *   2. elle émet `console.debug(PING_NAVIGATEUR)` — un simple signal, SANS donnée ;
 *   3. le principal voit ce signal par l'événement `console-message` et vide la file en jouant
 *      `appelPage('prendre', [])` dans le même monde isolé.
 * Une page qui imiterait le signal ne gagne rien : elle déclenche une lecture d'une file qu'elle ne
 * peut pas remplir. Si le signal se perdait, le principal vide aussi la file à intervalle régulier
 * tant qu'un mode est actif.
 */

/** Monde isolé de nos scripts (0 = page, 999 = preload d'Electron : on prend un autre). */
export const MONDE_ISOLE_NAVIGATEUR = 1286

/** Le signal « file non vide » ; le principal le retire de la console qu'il garde. */
export const PING_NAVIGATEUR = '__aw-nav:ping'

/**
 * Version du noyau : un noyau plus ancien déjà posé dans la page est remplacé. 2 = aperçu du geste
 * suivant (`surligner` en pointillés, 2026-10-30). 3 = fonction Annoter
 * retirée (2026-10-30). 4 = Choisir n'envoie plus le clic du choix à la page.
 * 5 = le cadre suit sa cible. 6 = racines d'ombre lues, fenêtre par-dessus la page signalée, indice
 * des éléments sans nom, nouveautés après un geste.
 */
const VERSION_NOYAU = 6

/** Les points d'entrée du noyau joignables par `appelPage`. */
export type MethodePage =
  | 'instantane'
  | 'localiser'
  | 'focus'
  | 'surligner'
  | 'retirerSurbrillance'
  | 'memoriser'
  | 'nouveautes'
  | 'activerMode'
  | 'prendre'

/** Ce que rend `localiser` : où cliquer, et ce qu'est l'élément visé. */
export interface LocalisationPage {
  trouve: boolean
  /** Centre de la cible, en pixels CSS de la fenêtre de la page. */
  x?: number
  y?: number
  rect?: { x: number; y: number; largeur: number; hauteur: number }
  /** Champ de mot de passe ou de code à usage unique : l'agent n'y tape jamais. */
  secret?: boolean
  /** La cible est un cadre intégré : son contenu n'est pas vérifiable d'ici. */
  cadreIntegre?: boolean
  description?: string
  /**
   * Nom de la fenêtre ou du bandeau qui passe DEVANT la cible : un clic en son centre tomberait
   * dessus. Jamais rempli pour un point donné par ses coordonnées, choisi en connaissance de cause.
   */
  recouvertPar?: string
}

/** Ce que rend `nouveautes` : ce que la page affiche de plus depuis `memoriser`. */
export interface NouveautesPage {
  /** Faux si la page n'a plus de mémoire (jamais mémorisée, ou rechargée depuis). */
  connu: boolean
  /** Lignes de texte apparues, dans l'ordre de la page. */
  nouvelles: string[]
  /** Fenêtre par-dessus la page, si elle n'y était pas avant. */
  devant?: string
}

/** Ce que rend `focus` : l'élément qui recevrait une saisie. */
export interface FocusPage {
  /** Aucun élément n'a le focus : une saisie n'irait nulle part. */
  aucun: boolean
  secret: boolean
  cadreIntegre: boolean
  description: string
  /**
   * Où surligner une frappe sans cible : le champ actif, ou toute la fenêtre quand rien n'a le
   * focus (la touche va alors à la page). Ajouté sur objection du juge.
   */
  rect?: { x: number; y: number; largeur: number; hauteur: number }
}

/** Message rangé par la page dans sa file, relu par le principal. */
export type MessagePage =
  | {
      type: 'choisi'
      selecteur: string
      texteElement: string
      styles: { police: string; taille: string; couleur: string; fond: string; marges: string }
      rect: { x: number; y: number; largeur: number; hauteur: number }
    }
  | { type: 'mode-quitte' }

/*
 * LE NOYAU. Idempotent : rejoué à chaque appel, il ne se réinstalle que s'il manque ou a changé de
 * version. Écrit en JavaScript sans dépendance, pour tourner dans n'importe quelle page.
 */
const NOYAU = String.raw`(function () {
  var V = __VERSION__;
  if (window.__awNav && window.__awNav.version === V) return;
  if (window.__awNav && window.__awNav.quitterMode) { try { window.__awNav.quitterMode(false); } catch (e) {} }
  var nav = { version: V, file: [], mode: null, hote: null, calque: null, ecoutes: [] };
  window.__awNav = nav;
  var PING = '__PING__';
  var SELECTEUR_INTERACTIF = 'a[href],button,input:not([type="hidden"]),select,textarea,summary,' +
    '[role="button"],[role="link"],[role="checkbox"],[role="radio"],[role="tab"],[role="menuitem"],' +
    '[role="option"],[role="switch"],[role="textbox"],[role="combobox"],[role="searchbox"],' +
    '[contenteditable=""],[contenteditable="true"],[tabindex]:not([tabindex="-1"])';
  var MAX_ELEMENTS_DEVANT = 400;

  function signaler(message) {
    nav.file.push(message);
    if (nav.file.length > 100) nav.file.shift();
    try { console.debug(PING); } catch (e) {}
  }
  function borne(t, n) {
    t = (t == null ? '' : String(t)).replace(/\s+/g, ' ').trim();
    return t.length > n ? t.slice(0, n - 1) + '…' : t;
  }
  function echapper(s) {
    if (window.CSS && typeof window.CSS.escape === 'function') return window.CSS.escape(s);
    return String(s).replace(/([^a-zA-Z0-9_-])/g, '\\$1');
  }
  /*
   * RACINES D'OMBRE. Un composant web (bandeau cookies, boutons d'un kit d'interface) range son contenu
   * dans une racine d'ombre, que ni querySelectorAll, ni innerText, ni elementFromPoint ne traversent :
   * la page paraissait vide là où l'utilisateur voyait une fenêtre. On les traverse toutes ; une racine
   * FERMÉE reste invisible d'ici, seul ce qu'elle recouvre se voit (fenetreDevant).
   */
  function chaqueElement(racine, visiter) {
    var tous = racine.querySelectorAll('*');
    for (var i = 0; i < tous.length; i++) {
      if (visiter(tous[i]) === false) return false;
      if (tous[i].shadowRoot && chaqueElement(tous[i].shadowRoot, visiter) === false) return false;
    }
    return true;
  }
  function chercher(selecteur) {
    var direct = document.querySelector(selecteur);
    if (direct) return direct;
    var trouve = null;
    chaqueElement(document, function (el) {
      if (el.shadowRoot) trouve = el.shadowRoot.querySelector(selecteur);
      return !trouve;
    });
    return trouve;
  }
  /* Parent à l'écran : un élément glissé dans un composant a pour parent l'emplacement qui l'affiche. */
  function parentAffiche(el) {
    if (el.assignedSlot) return el.assignedSlot;
    if (el.parentElement) return el.parentElement;
    var racine = el.getRootNode ? el.getRootNode() : null;
    return racine && racine.host ? racine.host : null;
  }
  function contient(ancetre, el) {
    for (var n = el; n; n = parentAffiche(n)) if (n === ancetre) return true;
    return false;
  }
  function elementAuPoint(x, y) {
    if (typeof document.elementFromPoint !== 'function') return null;
    var el = document.elementFromPoint(x, y);
    while (el && el.shadowRoot && typeof el.shadowRoot.elementFromPoint === 'function') {
      var dedans = el.shadowRoot.elementFromPoint(x, y);
      if (!dedans || dedans === el || dedans.getRootNode() !== el.shadowRoot) break;
      el = dedans;
    }
    return el;
  }
  function estVisible(el) {
    if (!el || !el.getBoundingClientRect) return false;
    if (el.closest && el.closest('[hidden]')) return false;
    var cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || cs.visibility === 'collapse') return false;
    var r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  }
  function typeChamp(el) {
    return String((el && (el.getAttribute('type') || el.type)) || '').toLowerCase();
  }
  function estChampSecret(el) {
    if (!el || !el.tagName) return false;
    var ac = String(el.getAttribute('autocomplete') || '').toLowerCase().split(/\s+/);
    if (ac.indexOf('current-password') >= 0 || ac.indexOf('new-password') >= 0 || ac.indexOf('one-time-code') >= 0) return true;
    return el.tagName.toLowerCase() === 'input' && (typeChamp(el) === 'password' || String(el.type || '').toLowerCase() === 'password');
  }
  function estCadre(el) {
    return !!el && !!el.tagName && /^(iframe|frame|object|embed)$/i.test(el.tagName);
  }
  function roleDe(el) {
    var r = el.getAttribute('role');
    if (r) return r;
    var tag = el.tagName.toLowerCase();
    if (tag === 'a') return 'link';
    if (tag === 'button' || tag === 'summary') return 'button';
    if (tag === 'select') return 'combobox';
    if (tag === 'textarea') return 'textbox';
    if (tag === 'input') {
      var t = typeChamp(el) || 'text';
      if (estChampSecret(el)) return 'password';
      if (t === 'checkbox' || t === 'radio') return t;
      if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image') return 'button';
      if (t === 'range') return 'slider';
      if (t === 'search') return 'searchbox';
      return 'textbox';
    }
    if (el.isContentEditable || el.getAttribute('contenteditable') === '' || el.getAttribute('contenteditable') === 'true') return 'textbox';
    return montreLaMain(el) ? 'cliquable' : tag;
  }
  function montreLaMain(el) { return getComputedStyle(el).cursor === 'pointer'; }
  /* Un identifiant ne vaut que dans sa racine : celle du composant, ou la page. */
  function racineDe(el) {
    var racine = el.getRootNode ? el.getRootNode() : null;
    return racine && racine.querySelector ? racine : document;
  }
  function nomDe(el) {
    var n = el.getAttribute('aria-label');
    if (!n) {
      var lb = el.getAttribute('aria-labelledby');
      if (lb) n = lb.split(/\s+/).map(function (id) { var x = racineDe(el).querySelector('#' + echapper(id)); return x ? x.textContent : ''; }).join(' ');
    }
    if (!n && el.labels && el.labels.length) n = el.labels[0].textContent;
    if (!n && el.id) { var l = racineDe(el).querySelector('label[for="' + echapper(el.id) + '"]'); if (l) n = l.textContent; }
    if (!n && el.tagName.toLowerCase() !== 'input' && el.tagName.toLowerCase() !== 'textarea' && el.tagName.toLowerCase() !== 'select') n = el.innerText || el.textContent;
    if (!n) n = el.getAttribute('placeholder') || el.getAttribute('title') || el.getAttribute('alt') || '';
    if (!n && el.tagName.toLowerCase() === 'input' && /^(submit|button|reset)$/.test(typeChamp(el))) n = el.value;
    if (!borne(n, 120)) n = nomDuContenu(el);
    return borne(n, 120);
  }
  /* Bouton sans texte à lui : le nom d'une image, ou le texte glissé dans l'emplacement d'un composant. */
  function nomDuContenu(el) {
    var noms = [];
    var emplacements = el.querySelectorAll('slot');
    for (var i = 0; i < emplacements.length; i++) {
      var glisses = emplacements[i].assignedNodes ? emplacements[i].assignedNodes({ flatten: true }) : [];
      for (var g = 0; g < glisses.length; g++) noms.push(glisses[g].textContent);
    }
    var nommes = el.querySelectorAll('[aria-label],[alt],[title]');
    for (var j = 0; j < nommes.length; j++) {
      noms.push(nommes[j].getAttribute('aria-label') || nommes[j].getAttribute('alt') || nommes[j].getAttribute('title'));
    }
    return noms.join(' ');
  }
  /*
   * INDICE d'un élément sans nom : ses images, son adresse, son identifiant, le texte autour. Un bouton
   * fait de logos sortait « button «  » » ; l'agent l'essayait pour voir, et il ouvrait le paiement.
   */
  function indiceDe(el) {
    var morceaux = [];
    var images = [];
    var dessins = el.querySelectorAll('img[src],use');
    for (var i = 0; i < dessins.length && images.length < 4; i++) {
      var source = dessins[i].getAttribute('src') || dessins[i].getAttribute('href') || dessins[i].getAttribute('xlink:href') || '';
      if (/^data:/.test(source)) continue;
      var nomImage = source.split(/[?]/)[0].split(/[\/#]/).pop().replace(/\.[a-z0-9]+$/i, '');
      if (nomImage && images.indexOf(nomImage) < 0) images.push(nomImage);
    }
    if (images.length) morceaux.push('image ' + images.join(', '));
    var adresse = el.getAttribute('href');
    if (adresse && adresse !== '#' && !/^javascript:/i.test(adresse)) morceaux.push('vers ' + borne(adresse, 60));
    var identifiant = el.getAttribute('data-testid') || el.id || el.getAttribute('name') || String(el.getAttribute('class') || '').split(/\s+/)[0];
    if (identifiant) morceaux.push('repère ' + borne(identifiant, 40));
    var voisin = texteVoisin(el);
    if (voisin) morceaux.push(voisin);
    return borne(morceaux.join(' · '), 200);
  }
  /*
   * Le texte affiché le plus proche : juste avant l'élément, sinon juste après (la case dessinée devant
   * son libellé), en remontant de proche en proche.
   */
  function texteVoisin(el) {
    function lire(depart, suivant) {
      for (var f = depart[suivant]; f; f = f[suivant]) {
        if (f.nodeType === 1 && (/^(script|style|template)$/i.test(f.tagName) || !estVisible(f))) continue;
        var t = f.nodeType === 1 || f.nodeType === 3 ? borne(f.innerText || f.textContent, 400) : '';
        if (t) return t;
      }
      return '';
    }
    var n = el;
    for (var pas = 0; n && n !== document.body && pas < 6; pas++) {
      var avant = lire(n, 'previousSibling');
      if (avant) return 'après « ' + (avant.length > 50 ? '…' + avant.slice(-50) : avant) + ' »';
      var apres = lire(n, 'nextSibling');
      if (apres) return 'avant « ' + borne(apres, 50) + ' »';
      n = parentAffiche(n);
    }
    return '';
  }
  /* « button « Payer » », ou « button sans nom (image paypal) » : jamais un nom vide. */
  function designer(el) {
    var nom = nomDe(el);
    if (nom) return roleDe(el) + ' « ' + nom + ' »';
    var indice = indiceDe(el);
    return roleDe(el) + ' sans nom' + (indice ? ' (' + indice + ')' : '');
  }
  function valeurDe(el) {
    if (estChampSecret(el)) return undefined;
    var tag = el.tagName.toLowerCase();
    if (tag === 'input') {
      var t = typeChamp(el);
      if (t === 'checkbox' || t === 'radio') return el.checked ? 'coché' : 'non coché';
      if (t === 'submit' || t === 'button' || t === 'reset' || t === 'image' || t === 'file') return undefined;
      return borne(el.value, 200);
    }
    if (tag === 'textarea') return borne(el.value, 200);
    if (tag === 'select') { var o = el.options && el.options[el.selectedIndex]; return o ? borne(o.textContent, 200) : ''; }
    return undefined;
  }
  function selecteurDe(el) {
    if (!el || el.nodeType !== 1) return '';
    if (el.id) { var parId = '#' + echapper(el.id); try { if (document.querySelectorAll(parId).length === 1) return parId; } catch (e) {} }
    var parties = [];
    var n = el;
    while (n && n.nodeType === 1 && n !== document.documentElement && parties.length < 12) {
      if (n !== el && n.id) {
        var id = '#' + echapper(n.id);
        try { if (document.querySelectorAll(id).length === 1) { parties.unshift(id); break; } } catch (e) {}
      }
      var tag = n.tagName.toLowerCase();
      var parent = n.parentElement;
      var rang = 1, total = 0;
      if (parent) {
        for (var i = 0; i < parent.children.length; i++) {
          var c = parent.children[i];
          if (c.tagName === n.tagName) { total++; if (c === n) rang = total; }
        }
      }
      parties.unshift(total > 1 ? tag + ':nth-of-type(' + rang + ')' : tag);
      n = parent;
    }
    return parties.join(' > ');
  }
  function fondEffectif(el) {
    var n = el;
    while (n && n.nodeType === 1) {
      var f = getComputedStyle(n).backgroundColor;
      if (f && f !== 'transparent' && !/^rgba\([^)]*,\s*0\)$/.test(f)) return f;
      n = n.parentElement;
    }
    return 'transparent';
  }
  function rectDe(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left, y: r.top, largeur: r.width, hauteur: r.height };
  }
  function decrire(el) {
    var cs = el ? getComputedStyle(el) : null;
    var texte = el ? (el.innerText || el.textContent || el.getAttribute('aria-label') || el.getAttribute('alt') || '') : '';
    return {
      selecteur: el ? selecteurDe(el) : '',
      texteElement: estChampSecret(el) ? '' : borne(texte, 300),
      styles: {
        police: cs ? borne(cs.fontFamily, 200) : '',
        taille: cs ? cs.fontSize : '',
        couleur: cs ? cs.color : '',
        fond: el ? fondEffectif(el) : '',
        marges: cs ? 'marge ' + [cs.marginTop, cs.marginRight, cs.marginBottom, cs.marginLeft].join(' ') +
          ' · retrait ' + [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].join(' ') : ''
      },
      rect: el ? rectDe(el) : { x: 0, y: 0, largeur: 0, hauteur: 0 }
    };
  }
  function assigner(cible, source) { for (var k in source) cible[k] = source[k]; return cible; }

  /* --- Le calque : un hôte à racine FERMÉE, que la page ne peut ni lire ni styler. --- */
  function calqueDe() {
    if (nav.hote && nav.hote.isConnected) return nav.calque;
    var hote = document.createElement('aw-nav-calque');
    hote.setAttribute('style', 'all: initial; position: fixed; left: 0; top: 0; width: 0; height: 0; z-index: 2147483647; pointer-events: none;');
    var racine = hote.attachShadow({ mode: 'closed' });
    var style = document.createElement('style');
    style.textContent = [
      '* { box-sizing: border-box; font-family: system-ui, sans-serif; }',
      '.surbrillance { position: fixed; border: 3px solid #f59e0b; border-radius: 4px; box-shadow: 0 0 0 4px rgba(245,158,11,.35); pointer-events: none; transition: all .15s; }',
      '.etiquette { position: absolute; left: -3px; top: -24px; background: #f59e0b; color: #111; font-size: 12px; padding: 2px 6px; border-radius: 4px; white-space: nowrap; }',
      '.surbrillance.prochain { border-style: dashed; box-shadow: none; }',
      '.survol { position: fixed; border: 2px solid #3b82f6; background: rgba(59,130,246,.12); pointer-events: none; }'
    ].join('\n');
    racine.appendChild(style);
    (document.documentElement || document.body).appendChild(hote);
    nav.hote = hote;
    nav.calque = racine;
    return racine;
  }
  function placer(div, r) {
    div.style.left = r.x + 'px';
    div.style.top = r.y + 'px';
    div.style.width = r.largeur + 'px';
    div.style.height = r.hauteur + 'px';
  }
  function retirer(el) { if (el && el.parentNode) el.parentNode.removeChild(el); }

  /*
   * --- Ce qui passe DEVANT la page : fenêtre, voile, bandeau. ---
   * COUCHE = élément qui échappe au défilement (fixe, collant), fenêtre native, ou bloc absolu qui
   * couvre l'essentiel de l'écran. Une application entière dans un conteneur fixe en est une aussi :
   * elle ne recouvre rien, et n'est donc jamais signalée.
   */
  function estCouche(el) {
    if (/^dialog$/i.test(el.tagName) && el.hasAttribute('open')) return true;
    var cs = getComputedStyle(el);
    if (cs.position === 'fixed' || cs.position === 'sticky') return true;
    if (cs.position !== 'absolute' || !(parseInt(cs.zIndex, 10) > 0)) return false;
    var r = el.getBoundingClientRect();
    return r.width * r.height >= 0.6 * window.innerWidth * window.innerHeight;
  }
  /* Les couches où se trouve un élément touché, de la plus proche à la plus englobante. */
  function couchesDe(touche) {
    var couches = [];
    for (var n = touche; n; n = parentAffiche(n)) if (estCouche(n)) couches.push(n);
    return couches;
  }
  /* La plus englobante qui ne contient pas la cible : c'est elle qui passe devant ; null sinon. */
  function coucheDevant(couches, cible) {
    var devant = null;
    for (var i = 0; i < couches.length && !contient(couches[i], cible); i++) devant = couches[i];
    return devant;
  }
  function nomDeCouche(couche) {
    var titres = [], cadres = [];
    var nom = '';
    function voir(el) {
      if (!nom && /^(dialog|alertdialog)$/.test(el.getAttribute('role') || '') || /^dialog$/i.test(el.tagName)) {
        nom = nom || borne(el.getAttribute('aria-label') || texteDesIds(el), 80);
      }
      if (/^h[1-6]$/i.test(el.tagName) && estVisible(el)) titres.push(borne(el.innerText || el.textContent, 80));
      if (estCadre(el) && estVisible(el)) cadres.push(borne(el.getAttribute('title') || el.getAttribute('name'), 80));
    }
    voir(couche);
    chaqueElement(couche, voir);
    if (couche.shadowRoot) chaqueElement(couche.shadowRoot, voir);
    nom = nom || borne(couche.getAttribute('aria-label'), 80) || titres.filter(Boolean)[0] ||
      cadres.filter(Boolean)[0] || borne(couche.innerText, 80);
    return { nom: nom || couche.id || couche.tagName.toLowerCase(), muette: !nom, cadreIntegre: cadres.length > 0 };
  }
  function texteDesIds(el) {
    return String(el.getAttribute('aria-labelledby') || '').split(/\s+/).filter(Boolean).map(function (id) {
      var x = racineDe(el).querySelector('#' + echapper(id));
      return x ? x.textContent : '';
    }).join(' ');
  }
  /*
   * La fenêtre qui prend l'écran, ou null. On interroge une grille de points : elle est signalée quand
   * des couches étrangères à un élément du fond tiennent la plupart des points. Le fond se prouve par
   * un élément interactif atteignable en défilant, hors de ces couches ; sans lui, ce n'est pas une
   * fenêtre devant la page, c'est la page.
   */
  function fenetreDevant(interactifs) {
    var L = window.innerWidth, H = window.innerHeight;
    if (!L || !H || typeof document.elementFromPoint !== 'function') return null;
    var points = [], colonnes = 7, rangs = 5;
    for (var c = 0; c < colonnes; c++) for (var l = 0; l < rangs; l++) {
      points.push(elementAuPoint(L * (c + 0.5) / colonnes, H * (l + 0.5) / rangs));
    }
    var touches = points.filter(function (p, i) { return p && points.indexOf(p) === i; });
    var couchesParTouche = touches.map(couchesDe);
    // Page ordinaire : aucune couche à l'écran, rien à comparer.
    if (!couchesParTouche.some(function (couches) { return couches.length > 0; })) return null;
    for (var k = 0; k < interactifs.length; k++) {
      var fond = interactifs[k];
      var r = fond.getBoundingClientRect();
      if (r.width < 5 || r.height < 5 || r.right + window.scrollX <= 0 || r.bottom + window.scrollY <= 0) continue;
      var parTouche = couchesParTouche.map(function (couches) { return coucheDevant(couches, fond); });
      var tenus = 0, couches = [];
      points.forEach(function (p) {
        var couche = p ? parTouche[touches.indexOf(p)] : null;
        if (!couche) return;
        tenus++;
        if (couches.indexOf(couche) < 0) couches.push(couche);
      });
      if (tenus < points.length * 0.6) continue;
      // Le voile et la boîte sont souvent deux couches sœurs : on nomme celle qui a de quoi agir.
      var dedans = couches.map(function (couche) {
        return { couche: couche, elements: interactifs.filter(function (el) { return contient(couche, el); }) };
      }).sort(function (a, b) { return b.elements.length - a.elements.length; });
      return { couche: dedans[0].couche, elements: dedans[0].elements };
    }
    return null;
  }

  /*
   * Interactifs déclarés, plus ceux que seul le curseur en forme de main trahit (case dessinée, libellé
   * d'un champ caché). Le curseur s'hérite : on garde l'élément qui le pose, s'il n'est pas déjà dans un
   * interactif et n'en contient pas. Un quart de la liste au plus : ils ne chassent pas les déclarés.
   */
  function elementsInteractifs(max) {
    var els = [], devines = 0;
    chaqueElement(document, function (el) {
      if (el.matches(SELECTEUR_INTERACTIF)) {
        if (!el.disabled && estVisible(el)) els.push(el);
      } else if (devines < max / 4 && cliquableSansLeDire(el)) {
        devines++;
        els.push(el);
      }
      return els.length < max;
    });
    return els;
  }
  function cliquableSansLeDire(el) {
    if (!montreLaMain(el) || !estVisible(el)) return false;
    var parent = parentAffiche(el);
    if (parent && montreLaMain(parent)) return false;
    if (quiReagit(el) !== el) return false;
    var dedans = el.querySelectorAll(SELECTEUR_INTERACTIF);
    for (var i = 0; i < dedans.length; i++) if (estVisible(dedans[i])) return false;
    return true;
  }
  /* Texte affiché, racines d'ombre comprises (innerText d'un élément non affiché rend son source). */
  function texteAffiche() {
    var corps = document.body;
    if (!corps) return '';
    // Pas de repli sur textContent quand rien n'est affiché : il rendrait le source des scripts.
    var textes = [String(typeof corps.innerText === 'string' ? corps.innerText : corps.textContent || '')];
    chaqueElement(document, function (el) {
      if (!el.shadowRoot || !estRendu(el)) return true;
      for (var i = 0; i < el.shadowRoot.children.length; i++) {
        var enfant = el.shadowRoot.children[i];
        if (/^(style|script|template|link|slot)$/i.test(enfant.tagName) || !estRendu(enfant)) continue;
        var t = String(enfant.innerText || '');
        if (t.trim()) textes.push(t);
      }
      return true;
    });
    return textes.join('\n');
  }
  /* Affiché, même sans taille à lui : l'hôte d'un bandeau fixe mesure souvent 0 × 0. */
  function estRendu(el) {
    var cs = getComputedStyle(el);
    return cs.display !== 'none' && cs.visibility !== 'hidden';
  }

  /* --- Instantané : éléments interactifs visibles, numérotés par data-aw-ref. --- */
  nav.instantane = function (max, maxTexte) {
    chaqueElement(document, function (el) { el.removeAttribute('data-aw-ref'); });
    var els = elementsInteractifs(max);
    var elements = els.map(function (el, i) {
      el.setAttribute('data-aw-ref', String(i + 1));
      var e = { ref: i + 1, role: roleDe(el), nom: nomDe(el) };
      if (!e.nom) { var indice = indiceDe(el); if (indice) e.indice = indice; }
      var v = valeurDe(el);
      if (v !== undefined) e.valeur = v;
      return e;
    });
    var texte = texteAffiche();
    if (texte.length > maxTexte) texte = texte.slice(0, maxTexte);
    var lu = { url: String(location.href), titre: String(document.title || ''), texte: texte, elements: elements };
    var devant = fenetreDevant(els);
    if (devant) {
      var couche = nomDeCouche(devant.couche);
      lu.devant = {
        nom: couche.nom,
        refs: devant.elements.map(function (el) { return els.indexOf(el) + 1; }),
        cadreIntegre: couche.cadreIntegre
      };
    }
    return lu;
  };

  /* --- Ce qu'un geste change : le texte affiché avant, puis les lignes apparues. --- */
  function lignesAffichees() {
    return texteAffiche().split('\n').map(function (l) { return borne(l, 200); }).filter(Boolean);
  }
  function nomDevant() {
    var devant = fenetreDevant(elementsInteractifs(MAX_ELEMENTS_DEVANT));
    return devant ? nomDeCouche(devant.couche).nom : '';
  }
  nav.memoriser = function () {
    nav.memoire = { lignes: lignesAffichees(), devant: nomDevant() };
    return true;
  };
  nav.nouveautes = function () {
    if (!nav.memoire) return { connu: false, nouvelles: [] };
    var avant = nav.memoire.lignes;
    var rendu = { connu: true, nouvelles: lignesAffichees().filter(function (l, i, toutes) {
      return avant.indexOf(l) < 0 && toutes.indexOf(l) === i;
    }).slice(0, 40) };
    var devant = nomDevant();
    if (devant && devant !== nav.memoire.devant) rendu.devant = devant;
    return rendu;
  };

  /* --- Cible d'une action de l'agent. --- */
  function trouver(cible) {
    if (!cible) {
      var a = document.activeElement;
      while (a && a.shadowRoot && a.shadowRoot.activeElement) a = a.shadowRoot.activeElement;
      return a && a !== document.body && a !== document.documentElement ? a : null;
    }
    if (typeof cible.ref === 'number') return chercher('[data-aw-ref="' + cible.ref + '"]');
    if (typeof cible.selecteur === 'string') { try { return chercher(cible.selecteur); } catch (e) { return null; } }
    if (typeof cible.x === 'number' && typeof cible.y === 'number') return elementAuPoint(cible.x, cible.y);
    return null;
  }
  /* L'élément qui réagit au clic : le bouton, pas le texte ou l'image qu'il contient. */
  function quiReagit(el) {
    var main = el;
    for (var n = el; n; n = parentAffiche(n)) {
      if (n.matches && n.matches(SELECTEUR_INTERACTIF)) return n;
      if (montreLaMain(n)) main = n;
    }
    return main;
  }
  nav.localiser = function (cible, options) {
    var el = trouver(cible);
    nav.vise = el;
    if (!el) return { trouve: false };
    var parPoint = !!cible && typeof cible.x === 'number';
    if (!parPoint && typeof el.scrollIntoView === 'function') {
      try { el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }); } catch (e) { el.scrollIntoView(); }
    }
    if (options && options.focaliser && typeof el.focus === 'function') el.focus();
    if (options && options.selectionner) {
      if (typeof el.select === 'function') el.select();
      else if (window.getSelection && document.createRange) {
        var plage = document.createRange();
        plage.selectNodeContents(el);
        var sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(plage);
      }
    }
    var r = rectDe(el);
    var lieu = {
      trouve: true,
      x: parPoint ? cible.x : r.x + r.largeur / 2,
      y: parPoint ? cible.y : r.y + r.hauteur / 2,
      rect: r,
      secret: estChampSecret(el),
      cadreIntegre: estCadre(el),
      description: designer(parPoint ? quiReagit(el) : el)
    };
    var touche = parPoint ? null : elementAuPoint(lieu.x, lieu.y);
    var couche = touche && !contient(el, touche) ? coucheDevant(couchesDe(touche), el) : null;
    if (couche) {
      var qui = nomDeCouche(couche);
      // Un voile n'a rien à dire de lui : c'est la fenêtre qu'il accompagne qui se ferme.
      lieu.recouvertPar = (qui.muette && nomDevant()) || qui.nom;
    }
    return lieu;
  };
  nav.focus = function () {
    var a = trouver(null);
    nav.vise = a;
    if (!a) return { aucun: true, secret: false, cadreIntegre: false, description: 'page', rect: { x: 0, y: 0, largeur: window.innerWidth, hauteur: window.innerHeight } };
    return { aucun: false, secret: estChampSecret(a), cadreIntegre: estCadre(a), description: designer(a), rect: rectDe(a) };
  };

  /*
   * --- Surbrillance de la cible, avant chaque action de l'agent. ---
   * options.prochain : le geste ATTEND un ordre de l'utilisateur (fil en pause) ; même cadre, en
   * pointillés, étiquette « prochain · … » — il voit ce qui partira au « Pas suivant ».
   */
  nav.surligner = function (rect, libelle, options) {
    nav.retirerSurbrillance();
    var prochain = !!(options && options.prochain);
    var calque = calqueDe();
    var div = document.createElement('div');
    div.className = prochain ? 'surbrillance prochain' : 'surbrillance';
    placer(div, rect);
    if (libelle) {
      var et = document.createElement('div');
      et.className = 'etiquette';
      et.textContent = borne(prochain ? 'prochain · ' + libelle : libelle, 80);
      div.appendChild(et);
    }
    calque.appendChild(div);
    nav.surbrillance = div;
    suivreCible(div);
    return true;
  };
  /*
   * Le cadre suit l'élément visé (conv-1324, mesuré en vraie app). Il est en position fixe : en pause,
   * l'utilisateur fait défiler pour regarder la page, la cible part et le cadre désigne autre chose.
   * Écoute en capture : le défilement d'un bloc intérieur ne remonte pas. Une cible retirée de la page
   * ne se mesure plus (rectangle nul) : le cadre reste où il était.
   * fix-ok: conv-1324 (mesuré en vraie app, D:/tmp/lot3/run8.txt) — cause : le cadre est en position
   * fixe et n'était placé qu'une fois ; après un défilement de 200 px, il restait à y=125 alors que sa
   * cible était passée à y=-75, et il désignait un autre élément.
   */
  function suivreCible(div) {
    var el = nav.vise;
    if (!el) return;
    var suivre = function () { if (el.isConnected) placer(div, rectDe(el)); };
    window.addEventListener('scroll', suivre, true);
    window.addEventListener('resize', suivre);
    nav.arreterSuivi = function () {
      window.removeEventListener('scroll', suivre, true);
      window.removeEventListener('resize', suivre);
      nav.arreterSuivi = null;
    };
  }
  nav.retirerSurbrillance = function () {
    if (nav.arreterSuivi) nav.arreterSuivi();
    retirer(nav.surbrillance);
    nav.surbrillance = null;
    return true;
  };

  /* --- Mode Choisir. --- */
  function ecouter(type, fn) { window.addEventListener(type, fn, true); nav.ecoutes.push([type, fn]); }
  function bloquer(e) { e.preventDefault(); e.stopPropagation(); if (e.stopImmediatePropagation) e.stopImmediatePropagation(); }
  function elementSous(x, y) {
    var el = document.elementFromPoint(x, y);
    return el && el !== nav.hote ? el : null;
  }
  nav.quitterMode = function (signalerSortie) {
    nav.ecoutes.forEach(function (x) { window.removeEventListener(x[0], x[1], true); });
    nav.ecoutes = [];
    retirer(nav.survol); nav.survol = null;
    var etait = nav.mode;
    nav.mode = null;
    if (signalerSortie && etait) signaler({ type: 'mode-quitte' });
    return true;
  };
  nav.activerMode = function (mode) {
    // Rejoué après chaque chargement : un mode déjà en place reste tel quel.
    if (mode && nav.mode === mode) return true;
    nav.quitterMode(false);
    if (mode !== 'choisir') return true;
    nav.mode = mode;
    var calque = calqueDe();
    var depart = null;
    function survoler(e) {
      if (depart) return;
      var el = e.target && e.target.nodeType === 1 ? e.target : null;
      if (!el || el === nav.hote) return;
      if (!nav.survol) { nav.survol = document.createElement('div'); nav.survol.className = 'survol'; calque.appendChild(nav.survol); }
      placer(nav.survol, rectDe(el));
    }
    function appuyer(e) {
      bloquer(e);
      depart = { x: e.clientX, y: e.clientY };
    }
    function relacher(e) {
      bloquer(e);
      if (!depart) return;
      var el = e.target && e.target.nodeType === 1 && e.target !== nav.hote ? e.target : elementSous(e.clientX, e.clientY);
      depart = null;
      signaler(assigner({ type: 'choisi' }, decrire(el)));
      nav.quitterMode(false);
      avalerFinDuGeste();
    }
    /*
     * Le « click » (et, au bouton droit, « auxclick » et « contextmenu ») part APRÈS « pointerup »,
     * dans la même séquence d'entrée : quitter le mode retirait nos écoutes avant lui, et la page le
     * recevait — choisir « Payer » le déclenchait (mesuré à la vraie souris dans Electron, conv-1306,
     * 2026-10-30, navigateur-page-script.choisir.reel.test.ts). Une dernière garde, hors du mode,
     * avale donc ces clics de fin de geste. Elle part au geste SUIVANT (appui ou touche) : un vrai clic
     * ou un clic au clavier (Entrée, Espace) commence toujours par l'un des deux, et passe donc. Les
     * clics de la page elle-même (non « isTrusted ») passent aussi.
     */
    function avalerFinDuGeste() {
      var types = ['click', 'auxclick', 'contextmenu'];
      function avaler(e) { if (e.isTrusted) bloquer(e); }
      function finir() {
        types.forEach(function (t) { window.removeEventListener(t, avaler, true); });
        window.removeEventListener('pointerdown', finir, true);
        window.removeEventListener('keydown', finir, true);
      }
      types.forEach(function (t) { window.addEventListener(t, avaler, true); });
      window.addEventListener('pointerdown', finir, true);
      window.addEventListener('keydown', finir, true);
    }
    function touche(e) {
      if (e.key !== 'Escape') return;
      bloquer(e);
      nav.quitterMode(true);
    }
    /*
     * Événements POINTEUR et non souris : annuler « pointerdown » supprime les « mousedown »/« mouseup »
     * de compatibilité (spécification Pointer Events). Un « mouseup » n'arriverait donc jamais.
     * Les événements souris, eux, sont avalés pour que la page ne réagisse pas pendant le mode.
     */
    ecouter('pointermove', survoler);
    ecouter('pointerdown', appuyer);
    ecouter('pointerup', relacher);
    ecouter('mousedown', bloquer);
    ecouter('mouseup', bloquer);
    ecouter('click', bloquer);
    ecouter('dblclick', bloquer);
    ecouter('auxclick', bloquer);
    ecouter('contextmenu', bloquer);
    ecouter('keydown', touche);
    return true;
  };

  nav.prendre = function () { var f = nav.file; nav.file = []; return f; };
  nav.appeler = function (methode, args) {
    var fn = nav[methode];
    if (typeof fn !== 'function') throw new Error('méthode de page inconnue : ' + methode);
    return fn.apply(null, args || []);
  };
})()`
  .replace('__VERSION__', String(VERSION_NOYAU))
  .replace('__PING__', PING_NAVIGATEUR)

/** La source du noyau seule (installation sans appel), exposée pour les tests. */
export const SOURCE_NOYAU_NAVIGATEUR = NOYAU

const MARQUE_APPEL = '/*aw-appel*/'

/**
 * Source complète d'un appel : le noyau (idempotent), puis UN appel dont la valeur est rendue par
 * `executeJavaScriptInIsolatedWorld`. Les arguments passent par JSON : aucune chaîne de la page ou de
 * l'agent n'est jamais collée telle quelle dans le code joué.
 */
export function appelPage(methode: MethodePage, args: unknown[]): string {
  return `${NOYAU};\n${MARQUE_APPEL}window.__awNav.appeler(${JSON.stringify(methode)}, ${JSON.stringify(args)});`
}

/** Relit la méthode et les arguments d'une source produite par `appelPage` (tests, diagnostic). */
export function decoderAppelPage(source: string): { methode: MethodePage; args: unknown[] } | null {
  const debut = source.indexOf(MARQUE_APPEL, NOYAU.length)
  if (debut < 0) return null
  const appel = source.slice(debut + MARQUE_APPEL.length)
  const m = /^window\.__awNav\.appeler\(("(?:[^"\\]|\\.)*"), ([\s\S]*)\);$/.exec(appel)
  if (!m) return null
  return { methode: JSON.parse(m[1]) as MethodePage, args: JSON.parse(m[2]) as unknown[] }
}
