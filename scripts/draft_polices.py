"""Embarque de VRAIES polices dans un /draft : téléchargées, réduites aux lettres montrées, posées en `data:` dans le CSS du JSON.

Pourquoi il existe : une page du fil n'a pas de réseau, et elle est plafonnée à 2 000 000 de caractères
(`MAX_PAGE_INTERACTIVE_CHARS`, src/shared/scene-3d.ts), vignettes comprises. Six directions de
polices entières en pèsent le triple. Réduites aux seuls caractères des maquettes et aux seuls axes
qui bougent, elles tiennent. Sans lui, une maquette de typographie montrait la police de repli du
poste : l'utilisateur choisissait une police qu'il n'avait pas vue.

Usage : python scripts/draft_polices.py <propositions.json> --out <propositions-polices.json>
  Le JSON est celui de scripts/draft-carrousel.mjs, plus un champ « polices » :
    "polices": [
      { "nom": "AwSora", "paquet": "sora", "axes": { "wght": [100, 800] }, "propositions": [1] },
      { "nom": "AwNeon", "paquet": "monaspace-neon", "graisse": 400 }
    ]
  - « paquet » : le nom Fontsource, le même que le paquet npm `@fontsource/<paquet>` que l'app
    embarquerait ensuite. Catalogue : https://fontsource.org ;
  - « axes » : police VARIABLE, bornes gardées par axe ; un axe non cité est figé à sa valeur
    d'origine. Sans « axes » : police fixe, à la « graisse » donnée (400 par défaut) ;
  - « propositions » : les rangs où elle sert (toutes par défaut) ; ses lettres en sont tirées, avec
    leurs majuscules et minuscules (`text-transform`) ;
  - « fonctions » : fonctions OpenType gardées (défaut kern, tnum, zero) — `calt` pèse lourd.
  Le JSON écrit n'a plus « polices » : ses `@font-face` sont en tête de « css ». On le passe alors à
  draft-carrousel.mjs. Les fichiers téléchargés sont gardés dans le dossier temporaire du poste.
Demande les modules Python `fonttools` et `brotli`.
Codes : 0 = écrit (tailles sur stdout) ; 2 = JSON ou police mal décrite ; 1 = téléchargement impossible.
"""

import argparse
import base64
import html
import io
import json
import re
import sys
import tempfile
import urllib.error
import urllib.request
from pathlib import Path

CDN = "https://cdn.jsdelivr.net/npm"
FONCTIONS = ["kern", "tnum", "zero"]


class PoliceInvalide(ValueError):
    """Une police mal décrite dans le JSON : la raison est dite à l'appelant."""


def caracteres(textes):
    """Les caractères affichés par ces maquettes, dans les deux casses, sans le balisage."""
    vus = set(" ")
    for texte in textes:
        visible = html.unescape(re.sub(r"<[^>]*>", "", texte))
        vus |= set(visible + visible.upper() + visible.lower())
    return "".join(sorted(c for c in vus if c.isprintable()))


def contenus_css(css):
    """Les textes posés par `content: '…'` : ils s'affichent sans être dans le HTML."""
    return [m[1] or m[2] or "" for m in re.finditer(r"content:\s*(?:'([^']*)'|\"([^\"]*)\")", css or "")]


def adresses(police):
    """Où chercher le fichier, dans l'ordre. À plusieurs axes, son nom dépend de la famille."""
    paquet = police["paquet"]
    if not police.get("axes"):
        return [f"{CDN}/@fontsource/{paquet}/files/{paquet}-latin-{police.get('graisse', 400)}-normal.woff2"]
    jeux = ["wght"] if set(police["axes"]) == {"wght"} else ["full", "standard"]
    return [f"{CDN}/@fontsource-variable/{paquet}/files/{paquet}-latin-{jeu}-normal.woff2" for jeu in jeux]


def premier_fichier(police, charger):
    for url in adresses(police):
        try:
            return charger(url)
        except urllib.error.HTTPError as erreur:
            if erreur.code != 404:
                raise
    raise PoliceInvalide(f"« {police['paquet']} » introuvable chez Fontsource : {', '.join(adresses(police))}")


def telecharger(url, dossier):
    fichier = Path(dossier) / re.sub(r"[^\w.-]+", "_", url.removeprefix(CDN))
    if not fichier.exists():
        with urllib.request.urlopen(url, timeout=30) as reponse:
            contenu = reponse.read()
        fichier.parent.mkdir(parents=True, exist_ok=True)
        fichier.write_bytes(contenu)
    return fichier.read_bytes()


def reduire(contenu, texte, axes=None, fonctions=None):
    """La police réduite à ces caractères et à ces bornes d'axes, en woff2 ; et les lettres absentes."""
    from fontTools import subset
    from fontTools.ttLib import TTFont
    from fontTools.varLib import instancer

    fonte = TTFont(io.BytesIO(contenu))
    options = subset.Options()
    options.layout_features = fonctions or FONCTIONS
    options.hinting = False
    options.notdef_outline = True
    reducteur = subset.Subsetter(options)
    reducteur.populate(text=texte)
    reducteur.subset(fonte)
    # Figer un axe APRÈS avoir réduit : l'inverse retire des variations que la réduction cherche encore.
    if "fvar" in fonte:
        voulus = axes or {}
        presents = {a.axisTag: a for a in fonte["fvar"].axes}
        inconnus = sorted(set(voulus) - set(presents))
        if inconnus:
            raise PoliceInvalide(f"axe inconnu : {', '.join(inconnus)} (la police a {', '.join(presents)})")
        limites = {}
        for nom, axe in presents.items():
            if nom not in voulus:
                limites[nom] = None
                continue
            bas, haut = voulus[nom]
            limites[nom] = (max(bas, axe.minValue), min(haut, axe.maxValue))
        fonte = instancer.instantiateVariableFont(fonte, limites)
    manquants = sorted(set(texte) - {chr(c) for c in fonte.getBestCmap()} - {" ", "\u00a0"})
    sortie = io.BytesIO()
    fonte.flavor = "woff2"
    fonte.save(sortie)
    return sortie.getvalue(), "".join(manquants)


def face(police, contenu):
    axes = police.get("axes") or {}
    graisse = " ".join(str(v) for v in axes["wght"]) if "wght" in axes else str(police.get("graisse", 400))
    largeur = "font-stretch:{}% {}%;".format(*axes["wdth"]) if "wdth" in axes else ""
    donnees = base64.b64encode(contenu).decode("ascii")
    return (
        f"@font-face{{font-family:'{police['nom']}';font-weight:{graisse};{largeur}"
        f"src:url(data:font/woff2;base64,{donnees}) format('woff2')}}"
    )


def embarquer(spec, charger):
    """Le JSON prêt pour le carrousel, et le relevé des tailles. `charger(url)` rend les octets."""
    polices = spec.get("polices")
    if not isinstance(polices, list) or not polices:
        raise PoliceInvalide("« polices » : une liste attendue en tête du JSON")
    propositions = spec.get("propositions") or []
    faces, releve = [], []
    for police in polices:
        if not police.get("nom") or not police.get("paquet"):
            raise PoliceInvalide("chaque police porte un « nom » et un « paquet »")
        rangs = police.get("propositions") or range(1, len(propositions) + 1)
        if any(not 1 <= r <= len(propositions) for r in rangs):
            raise PoliceInvalide(f"{police['nom']} : proposition inconnue dans {list(rangs)}")
        choisies = [propositions[r - 1] for r in rangs]
        texte = caracteres(
            [p.get("html", "") for p in choisies]
            + [e.get("html", "") for p in choisies for e in p.get("collection") or []]
            + [c for p in choisies for c in contenus_css(p.get("css"))]
            + contenus_css(spec.get("css"))
        )
        try:
            contenu, manquants = reduire(
                premier_fichier(police, charger), texte, police.get("axes"), police.get("fonctions")
            )
        except PoliceInvalide as raison:
            raise PoliceInvalide(f"{police['nom']} : {raison}") from None
        bloc = face(police, contenu)
        faces.append(bloc)
        releve.append({"nom": police["nom"], "caracteres": len(bloc), "lettresAbsentes": manquants})
    sortie = {cle: valeur for cle, valeur in spec.items() if cle != "polices"}
    sortie["css"] = "\n".join(faces + [spec.get("css") or ""])
    return sortie, releve


def principal(arguments=None):
    lecteur = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    lecteur.add_argument("propositions")
    lecteur.add_argument("--out", required=True)
    options = lecteur.parse_args(arguments)
    cache = Path(tempfile.gettempdir()) / "autowin-polices"
    try:
        spec = json.loads(Path(options.propositions).read_text(encoding="utf-8"))
        sortie, releve = embarquer(spec, lambda url: telecharger(url, cache))
    except (PoliceInvalide, json.JSONDecodeError) as raison:
        print(json.dumps({"erreur": str(raison)}, ensure_ascii=False))
        return 2
    except (urllib.error.URLError, TimeoutError) as raison:
        print(json.dumps({"erreur": f"téléchargement impossible : {raison}"}, ensure_ascii=False))
        return 1
    Path(options.out).write_text(json.dumps(sortie, ensure_ascii=False), encoding="utf-8", newline="")
    total = sum(r["caracteres"] for r in releve)
    print(json.dumps({"out": options.out, "total": total, "polices": releve}, ensure_ascii=False, indent=1))
    return 0


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8")
    sys.exit(principal())
