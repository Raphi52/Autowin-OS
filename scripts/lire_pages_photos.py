"""Lit des PHOTOS DE PAGES (classeur, catalogue, nomenclature, factures) : redresse chaque photo, la lit par l'OCR de Windows, relève codes et numéro de page imprimé, relie les pages qui partagent des codes, et découpe des zones lisibles pour le modèle.

Né de conv-256 : 82 pages d'une nomenclature boucherie photographiées en vrac (noms 1792921640219.jpg…), dont les
tableaux pris de travers (texte tourné de 90°). Lues sur des vignettes réduites, leurs petits textes (codes, numéros
de page) ne se recoupaient avec rien. Cet outil donne, pour chaque page :
  - une copie REDRESSÉE (la rotation est choisie par l'OCR : celle qui lit le plus de vrais mots) ;
  - des ZONES (grille, par défaut 2x2 avec recouvrement) à lire avec l'outil Read : le texte y reste à taille lisible,
    alors qu'une page entière ou une planche est réduite avant d'être montrée au modèle ;
  - le texte OCR (scripts/ocr-windows.ps1, sur le poste, rien ne sort), les CODES trouvés (--codes, regex), le
    NUMÉRO DE PAGE imprimé probable (nombre seul dans la marge haute ou basse) et le TITRE probable (plus grande ligne) ;
  - les LIENS : paires de pages qui partagent au moins --liens-min codes (tableau ↔ photos d'une même série, page ↔
    renvoi) ;
  - des PLANCHES numérotées des pages redressées, pour le survol et l'ordre.
L'OCR est un témoin, pas un juge : il se trompe sur l'écriture manuscrite, les photos floues et les reflets. Chaque
désaccord entre l'OCR et la lecture du modèle se tranche en regardant la ZONE concernée.

Usage : python scripts/lire_pages_photos.py <dossier | image...> --sortie <dossier> [--codes "\\b\\d{4}\\b"]
          [--liens-min 2] [--zones 2x2] [--par-planche 4] [--langue fr-FR] [--sans-ocr]
Sortie : <sortie>/pages.json, lecture.md (une ligne par page), pages/NNN.jpg, zones/NNN-zK.jpg, planches/planche-NN.jpg
Test   : python scripts/lire_pages_photos_test.py
"""
import argparse
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

from PIL import Image, ImageDraw, ImageFont, ImageOps

try:  # Photos d'iPhone : lues seulement si pillow-heif est installé.
    from pillow_heif import register_heif_opener
    register_heif_opener()
except ImportError:
    pass

ICI = os.path.dirname(os.path.abspath(__file__))
EXTENSIONS = ('.jpg', '.jpeg', '.png', '.webp', '.bmp', '.tif', '.tiff', '.heic')
ROTATIONS = (0, 90, 180, 270)  # sens de Image.rotate (anti-horaire) à appliquer pour remettre la page droite
COTE_ESSAI = 1600  # côté des copies réduites qui servent à choisir la rotation
# Un vrai mot a une casse cohérente (minuscules, Majuscule initiale ou CAPITALES) ; un texte lu dans le mauvais sens
# donne des pseudo-mots à casse mêlée (« zzeL », « seeL »).
MOT = re.compile(r"^(?:[a-zß-öø-ÿœ'’-]{3,}|[A-ZÀ-ÖØ-ÞŒ][a-zß-öø-ÿœ'’-]{2,}|[A-ZÀ-ÖØ-ÞŒ'’-]{3,})$")
NOMBRE = re.compile(r'^\d{2,}[.,]?$')
# Mots-outils : présents sur presque toute page à l'endroit, jamais produits par un texte lu à l'envers (« le » y
# devient « el »). Ils départagent les pages presque vides (photos légendées « le mouton 3001 »).
MOTS_OUTILS = {'le', 'la', 'les', 'de', 'des', 'du', 'et', 'en', 'un', 'une', 'au', 'aux', 'à', 'avec', 'sans', 'par',
               'pour', 'sur', 'ou', 'est', 'the', 'of', 'and', 'to', 'in', 'for', 'with', 'is'}
BONUS_MOT_OUTIL = 5
SCORE_SUR = 80  # sous ce score, le sens choisi sur la copie réduite est revérifié en pleine résolution


def grille(texte):
    m = re.fullmatch(r'\s*(\d+)\s*[xX×]\s*(\d+)\s*', texte or '')
    if not m:
        raise ValueError(f'grille illisible : {texte!r} (attendu : 2x2, 3x2…)')
    return int(m.group(1)), int(m.group(2))


def zones(largeur, hauteur, colonnes, rangees, recouvrement):
    """Boîtes (x0, y0, x1, y1) d'une grille qui couvre toute la page, chaque zone débordant sur ses voisines."""
    boites = []
    pas_x, pas_y = largeur / colonnes, hauteur / rangees
    marge_x, marge_y = pas_x * recouvrement, pas_y * recouvrement
    for r in range(rangees):
        for c in range(colonnes):
            boites.append((max(0, round(c * pas_x - marge_x)), max(0, round(r * pas_y - marge_y)),
                           min(largeur, round((c + 1) * pas_x + marge_x)), min(hauteur, round((r + 1) * pas_y + marge_y))))
    return boites


def extraire_codes(texte, motif):
    return sorted(set(re.findall(motif, texte or '')))


def liens(pages, minimum):
    """Paires de pages qui partagent au moins `minimum` codes, dans l'ordre des pages."""
    sortie = []
    for i, a in enumerate(pages):
        for b in pages[i + 1:]:
            communs = sorted(set(a['codes']) & set(b['codes']))
            if len(communs) >= minimum:
                sortie.append({'a': a['n'], 'b': b['n'], 'communs': communs})
    return sortie


def score_ocr(resultat):
    """Caractères lus dans de vrais mots ET dans des nombres : une page tournée du mauvais côté ne rend que du bruit
    (« oz oo 00 »). Les nombres comptent car une page de photos n'a souvent que ses codes (conv-256 : sans eux, la
    page « le bœuf 1320 1321… » perdait contre son reflet à l'envers « zzeL seeL ezes… »)."""
    score = 0
    for l in resultat.get('lignes') or []:
        for m in l.get('mots') or []:
            t = m['texte']
            if t.lower().strip('.,;:') in MOTS_OUTILS:
                score += BONUS_MOT_OUTIL
            elif MOT.match(t) or NOMBRE.match(t):
                score += len(t)
    return score


def meilleure_rotation(par_rotation):
    return max(sorted(par_rotation), key=lambda angle: score_ocr(par_rotation[angle]))


def fusionner(*resultats):
    """Réunit plusieurs lectures d'un même sens (copie réduite + pleine résolution) : leurs scores s'additionnent,
    chaque taille lisant ce que l'autre manque (le gros titre en réduction, les petits codes en pleine résolution)."""
    return {'lignes': [l for r in resultats for l in r.get('lignes') or []]}


def rotation_incertaine(par_rotation):
    """Vrai quand le sens retenu ne se détache pas : presque rien de lu, ou un autre sens lit presque autant."""
    scores = sorted((score_ocr(r) for r in par_rotation.values()), reverse=True)
    meilleur, second = scores[0], (scores[1] if len(scores) > 1 else 0)
    return meilleur < 15 or second >= 0.6 * meilleur


def page_imprimee(resultat, marge=0.2):
    """Nombre seul (1 à 999) dans la marge haute ou basse : le numéro imprimé le plus probable, sinon None."""
    hauteur = resultat.get('hauteur') or 0
    if not hauteur:
        return None
    candidats = []
    for l in resultat.get('lignes') or []:
        t = l['texte'].strip()
        if not re.fullmatch(r'\d{1,3}', t) or int(t) == 0:
            continue
        centre = (l['y'] + l['h'] / 2) / hauteur
        if centre <= marge or centre >= 1 - marge:
            candidats.append((min(centre, 1 - centre), int(t)))
    return min(candidats)[1] if candidats else None


def titre_probable(resultat):
    """La ligne la plus haute qui contient au moins quatre lettres : le plus souvent le titre de la page."""
    lignes = [l for l in resultat.get('lignes') or [] if len(re.findall(r'[A-Za-zÀ-ÿ]', l['texte'])) >= 4]
    return max(lignes, key=lambda l: l['h'])['texte'] if lignes else None


def ocr(chemins, langue, sortie_json):
    """Appelle scripts/ocr-windows.ps1 sur une liste de chemins ; rend les résultats dans le même ordre."""
    liste = sortie_json + '.liste.txt'
    with open(liste, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(chemins))
    r = subprocess.run(['powershell', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File',
                        os.path.join(ICI, 'ocr-windows.ps1'), '-Sortie', sortie_json, '-Langue', langue, '-Liste', liste],
                       capture_output=True, text=True, encoding='utf-8', errors='replace')
    os.remove(liste)
    if r.returncode != 0 or not os.path.exists(sortie_json):
        raise RuntimeError(f'OCR de Windows en échec ({r.returncode}) : {r.stderr.strip() or r.stdout.strip()}')
    with open(sortie_json, encoding='utf-8-sig') as fh:
        resultats = json.load(fh)
    if len(resultats) != len(chemins):
        raise RuntimeError(f'OCR : {len(resultats)} résultats pour {len(chemins)} images')
    return resultats


def lister(entrees):
    fichiers = []
    for e in entrees:
        if os.path.isdir(e):
            fichiers += [os.path.join(e, f) for f in os.listdir(e) if f.lower().endswith(EXTENSIONS)]
        else:
            fichiers.append(e)
    cle = lambda p: [int(x) if x.isdigit() else x.lower() for x in re.split(r'(\d+)', os.path.basename(p))]
    return sorted(fichiers, key=cle)


def planches(pages, dossier, par, cote=900):
    os.makedirs(dossier, exist_ok=True)
    try:
        police = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 40)
    except OSError:
        police = ImageFont.load_default()
    colonnes = 2
    for p in range(0, len(pages), par):
        lot = pages[p:p + par]
        rangees = (len(lot) + colonnes - 1) // colonnes
        planche = Image.new('RGB', (colonnes * cote, rangees * cote), 'white')
        d = ImageDraw.Draw(planche)
        for i, page in enumerate(lot):
            with Image.open(page['_chemin_redressee']) as im:
                im.thumbnail((cote - 8, cote - 8))
                x, y = (i % colonnes) * cote, (i // colonnes) * cote
                planche.paste(im, (x + 4, y + 4))
            d.rectangle([x + 4, y + 4, x + 94, y + 54], fill='yellow')
            d.text((x + 10, y + 8), str(page['n']), fill='black', font=police)
        planche.save(os.path.join(dossier, f'planche-{p // par + 1:02d}.jpg'), quality=85)


def ecrire_lecture(pages, liens_trouves, chemin):
    voisins = {}
    for l in liens_trouves:
        voisins.setdefault(l['a'], []).append(f"{l['b']} ({len(l['communs'])})")
        voisins.setdefault(l['b'], []).append(f"{l['a']} ({len(l['communs'])})")
    lignes = ['# Lecture des pages', '',
              'OCR = témoin hors modèle (Windows). Un désaccord avec ta lecture se tranche en ouvrant la zone.', '',
              '| n | fichier | rotation | page imprimée | titre probable | codes | liée à (codes communs) |',
              '|---|---|---|---|---|---|---|']
    for p in pages:
        codes = p['codes']
        plage = f"{codes[0]} … {codes[-1]} ({len(codes)})" if codes else ''
        sens = f"{p['rotation']}°" + (' ⚠ à vérifier' if p.get('rotation_incertaine') else '')
        lignes.append(f"| {p['n']} | {p['fichier']} | {sens} | {p['page_imprimee'] or ''} | "
                      f"{(p['titre_probable'] or '').replace('|', '/')} | {plage} | {', '.join(voisins.get(p['n'], []))} |")
    with open(chemin, 'w', encoding='utf-8') as fh:
        fh.write('\n'.join(lignes) + '\n')


def lire(entrees, sortie, motif=r'\b\d{4}\b', liens_min=2, grille_zones=(2, 2), par_planche=4, langue='fr-FR', avec_ocr=True):
    fichiers = lister(entrees)
    for sous in ('pages', 'zones', 'planches'):
        os.makedirs(os.path.join(sortie, sous), exist_ok=True)
    travail = tempfile.mkdtemp(prefix='lire-pages-')
    pages, ignores = [], []
    try:
        droites = []
        for chemin in fichiers:
            try:
                with Image.open(chemin) as brute:
                    droites.append((chemin, ImageOps.exif_transpose(brute).convert('RGB')))
            except Exception as e:  # format non lu (HEIC sans pillow-heif, fichier abîmé) : signalé, pas avalé
                ignores.append({'fichier': os.path.basename(chemin), 'raison': f'{type(e).__name__}: {e}'})

        rotation, incertaines = {}, set()
        if avec_ocr and droites:
            def essayer(indices, cote, etape):
                """Lit chaque image dans les quatre sens, réduite à `cote` px (None = pleine résolution)."""
                essais = []
                for i in indices:
                    copie = droites[i][1].copy()
                    copie.thumbnail((cote or 9000, cote or 9000))
                    for angle in ROTATIONS:
                        p = os.path.join(travail, f'{etape}-{i:04d}-{angle}.jpg')
                        copie.rotate(angle, expand=True).save(p, quality=90)
                        essais.append((i, angle, p))
                par_image = {}
                for (i, angle, _), res in zip(essais, ocr([p for _, _, p in essais], langue,
                                                          os.path.join(travail, f'{etape}.json'))):
                    par_image.setdefault(i, {})[angle] = res
                return par_image

            par_image = essayer(range(len(droites)), COTE_ESSAI, 'reduite')
            # Une page presque vide (photos légendées) se lit mal en réduction : sens revérifié en pleine résolution.
            douteuses = [i for i, r in par_image.items() if rotation_incertaine(r) or score_ocr(r[meilleure_rotation(r)]) < SCORE_SUR]
            if douteuses:
                for i, pleine in essayer(douteuses, None, 'pleine').items():
                    par_image[i] = {a: fusionner(par_image[i][a], pleine[a]) for a in ROTATIONS}
            rotation = {i: meilleure_rotation(r) for i, r in par_image.items()}
            incertaines = {i for i, r in par_image.items() if rotation_incertaine(r)}

        for i, (chemin, im) in enumerate(droites):
            n = i + 1
            angle = rotation.get(i, 0)
            redressee = im.rotate(angle, expand=True) if angle else im
            if max(redressee.size) > 9000:
                redressee.thumbnail((9000, 9000))
            nom = f'{n:03d}.jpg'
            redressee.save(os.path.join(sortie, 'pages', nom), quality=92)
            noms_zones = []
            for k, boite in enumerate(zones(*redressee.size, *grille_zones, 0.06), start=1):
                nz = f'{n:03d}-z{k}.jpg'
                redressee.crop(boite).save(os.path.join(sortie, 'zones', nz), quality=90)
                noms_zones.append(f'zones/{nz}')
            pages.append({'n': n, 'fichier': os.path.basename(chemin), 'rotation': angle,
                          'rotation_incertaine': i in incertaines, 'redressee': f'pages/{nom}',
                          'zones': noms_zones, '_chemin_redressee': os.path.join(sortie, 'pages', nom)})

        if avec_ocr and pages:
            lus = ocr([p['_chemin_redressee'] for p in pages], langue, os.path.join(travail, 'pages.json'))
            for p, res in zip(pages, lus):
                p['erreur_ocr'] = res.get('erreur')
                p['texte'] = res.get('texte') or ''
                p['lignes'] = [{k: l[k] for k in ('texte', 'x', 'y', 'l', 'h')} for l in res.get('lignes') or []]
                p['codes'] = extraire_codes(p['texte'], motif)
                p['page_imprimee'] = page_imprimee(res)
                p['titre_probable'] = titre_probable(res)
        for p in pages:
            for cle, vide in (('texte', ''), ('lignes', []), ('codes', []), ('page_imprimee', None), ('titre_probable', None)):
                p.setdefault(cle, vide)

        planches(pages, os.path.join(sortie, 'planches'), par_planche)
        trouves = liens(pages, liens_min)
        for p in pages:
            del p['_chemin_redressee']
        resultat = {'motif_codes': motif, 'liens_min': liens_min, 'ocr': avec_ocr, 'pages': pages, 'liens': trouves,
                    'ignores': ignores}
        with open(os.path.join(sortie, 'pages.json'), 'w', encoding='utf-8') as fh:
            json.dump(resultat, fh, ensure_ascii=False, indent=1)
        ecrire_lecture(pages, trouves, os.path.join(sortie, 'lecture.md'))
        return resultat
    finally:
        shutil.rmtree(travail, ignore_errors=True)


def main():
    for flux in (sys.stdout, sys.stderr):  # console Windows en cp1252 : la sortie reste lisible par qui la lit en UTF-8
        flux.reconfigure(encoding='utf-8')
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('entrees', nargs='+', help="dossier d'images ou images")
    ap.add_argument('--sortie', required=True)
    ap.add_argument('--codes', default=r'\b\d{4}\b', help='regex des codes qui relient les pages (défaut : 4 chiffres)')
    ap.add_argument('--liens-min', type=int, default=2)
    ap.add_argument('--zones', default='2x2')
    ap.add_argument('--par-planche', type=int, default=4)
    ap.add_argument('--langue', default='fr-FR')
    ap.add_argument('--sans-ocr', action='store_true')
    a = ap.parse_args()
    r = lire(a.entrees, a.sortie, a.codes, a.liens_min, grille(a.zones), a.par_planche, a.langue, not a.sans_ocr)
    tournees = sum(1 for p in r['pages'] if p['rotation'])
    numerotees = sum(1 for p in r['pages'] if p['page_imprimee'])
    print(f"{len(r['pages'])} page(s) · {tournees} redressée(s) · {numerotees} n° de page lu(s) · "
          f"{len(r['liens'])} lien(s) · {len(r['ignores'])} ignorée(s) -> {os.path.join(a.sortie, 'lecture.md')}")
    douteuses = [p['n'] for p in r['pages'] if p['rotation_incertaine']]
    if douteuses:
        print(f"  sens incertain, à regarder : pages {', '.join(map(str, douteuses))}")
    for i in r['ignores']:
        print(f"  ignorée : {i['fichier']} — {i['raison']}", file=sys.stderr)


if __name__ == '__main__':
    main()
