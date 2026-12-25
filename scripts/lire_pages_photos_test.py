"""Tests de scripts/lire_pages_photos.py (conv-256) : géométrie des zones, codes, liens, numéro de page, choix de
la rotation — puis, si l'OCR de Windows est là, une vraie page dessinée tournée de 90° que l'outil doit redresser."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import unittest

from PIL import Image, ImageDraw, ImageFont

ICI = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, ICI)
import lire_pages_photos as lpp  # noqa: E402


def ligne(texte, x, y, l, h):
    return {'texte': texte, 'x': x, 'y': y, 'l': l, 'h': h, 'mots': [{'texte': m} for m in texte.split()]}


def ocr_disponible():
    if os.name != 'nt':
        return False
    r = subprocess.run(['powershell', '-NoProfile', '-Command',
                        '[Windows.Media.Ocr.OcrEngine,Windows.Foundation,ContentType=WindowsRuntime] | Out-Null;'
                        '[Windows.Media.Ocr.OcrEngine]::AvailableRecognizerLanguages | % { $_.LanguageTag }'],
                       capture_output=True, text=True)
    return 'fr-FR' in r.stdout


class Geometrie(unittest.TestCase):
    def test_zones_couvrent_la_page_et_se_recouvrent(self):
        z = lpp.zones(4000, 3000, 2, 2, 0.06)
        self.assertEqual(len(z), 4)
        self.assertEqual(min(b[0] for b in z), 0)
        self.assertEqual(min(b[1] for b in z), 0)
        self.assertEqual(max(b[2] for b in z), 4000)
        self.assertEqual(max(b[3] for b in z), 3000)
        gauche, droite = z[0], z[1]
        self.assertGreater(gauche[2], droite[0], 'les zones voisines doivent se chevaucher')

    def test_grille_lue_depuis_le_texte(self):
        self.assertEqual(lpp.grille('3x2'), (3, 2))
        with self.assertRaises(ValueError):
            lpp.grille('trois')


class Lecture(unittest.TestCase):
    def test_codes_uniques_et_tries(self):
        self.assertEqual(lpp.extraire_codes('4401 Poitrine 4400 sans le 4410, 4400 ; page 13', r'\b\d{4}\b'),
                         ['4400', '4401', '4410'])

    def test_liens_entre_pages_qui_partagent_des_codes(self):
        pages = [{'n': 1, 'codes': ['4400', '4401', '4402']}, {'n': 2, 'codes': ['4401', '4402']},
                 {'n': 3, 'codes': ['4402', '9999']}]
        self.assertEqual(lpp.liens(pages, 2), [{'a': 1, 'b': 2, 'communs': ['4401', '4402']}])
        self.assertEqual(len(lpp.liens(pages, 1)), 3)

    def test_numero_de_page_dans_la_marge_basse(self):
        res = {'largeur': 1000, 'hauteur': 1400, 'lignes': [
            ligne('Poitrine', 100, 40, 300, 60), ligne('4400 La Poitrine', 80, 600, 400, 30), ligne('13', 900, 1340, 30, 25)]}
        self.assertEqual(lpp.page_imprimee(res), 13)

    def test_un_nombre_au_milieu_n_est_pas_un_numero_de_page(self):
        res = {'largeur': 1000, 'hauteur': 1400, 'lignes': [ligne('42', 500, 700, 30, 25)]}
        self.assertIsNone(lpp.page_imprimee(res))

    def test_titre_probable_est_la_ligne_la_plus_haute(self):
        res = {'lignes': [ligne('4400 La Poitrine', 80, 600, 400, 30), ligne('Poitrine', 100, 40, 300, 70),
                          ligne('13', 900, 1340, 30, 90)]}
        self.assertEqual(lpp.titre_probable(res), 'Poitrine')

    def test_rotation_retenue_est_celle_qui_lit_des_mots(self):
        lu = {'lignes': [ligne('Poitrine sans Hachage', 0, 0, 10, 10), ligne('Région thoracique inférieure', 0, 0, 10, 10)]}
        bruit = {'lignes': [ligne('oz oz oo 00', 0, 0, 10, 10)]}
        self.assertEqual(lpp.meilleure_rotation({0: bruit, 90: bruit, 180: bruit, 270: lu}), 270)
        self.assertGreater(lpp.score_ocr(lu), lpp.score_ocr(bruit))

    def test_page_de_photos_avec_peu_de_mots_reste_a_l_endroit(self):
        # Lectures réelles de Windows sur deux pages de photos du classeur de conv-256 : à l'endroit, presque que des
        # codes ; à l'envers, les chiffres deviennent des pseudo-mots (« 1323 » -> « eeeL »).
        boeuf_droit = {'lignes': [ligne('le bœuf 1320 1321 1322 1324 1323 32 1323 1326 1325 1327', 0, 0, 10, 10)]}
        boeuf_envers = {'lignes': [ligne('zzeL seeL ezes ee ezeL ZZEL OZEL 4naq el', 0, 0, 10, 10)]}
        porc_droit = {'lignes': [ligne('le porc 4400 4401 4402 4406 4407 4406 bis 4415 12 4404 4410 4417', 0, 0, 10, 10)]}
        porc_travers = {'lignes': [ligne("oopv oaod S'q 90b'fr 01", 0, 0, 10, 10)]}
        vide = {'lignes': []}
        self.assertEqual(lpp.meilleure_rotation({0: boeuf_droit, 90: vide, 180: boeuf_envers, 270: vide}), 0)
        self.assertEqual(lpp.meilleure_rotation({0: vide, 90: porc_droit, 180: vide, 270: porc_travers}), 90)

    def test_mots_outils_departagent_une_page_presque_vide(self):
        # conv-256, pages de photos du mouton lues en pleine résolution : sans les mots-outils (« le »), ces deux
        # lectures faisaient jeu égal (18 contre 18) et seul l'ordre de tri choisissait.
        droit = {'lignes': [ligne('le mouton aooo 3001 allo', 0, 0, 10, 10)]}
        envers = {'lignes': [ligne('onc Looe oooc uoznotu el', 0, 0, 10, 10)]}
        vide = {'lignes': []}
        self.assertEqual(lpp.meilleure_rotation({0: vide, 90: droit, 180: vide, 270: envers}), 90)
        self.assertEqual(lpp.meilleure_rotation({0: vide, 90: envers, 180: vide, 270: droit}), 270)

    def test_deux_lectures_additionnees_pour_une_page_douteuse(self):
        # conv-256, page 32 (photos du veau) : la copie réduite lit le titre « le veau », la pleine résolution le
        # manque ; seule, la pleine résolution choisissait l'envers (20 contre 18).
        reduite = {90: {'lignes': [ligne('le veau 2305 2304 2306 2307 16', 0, 0, 1, 1)]},
                   270: {'lignes': [ligne('zoez goee voez soez nean el', 0, 0, 1, 1)]}}
        pleine = {90: {'lignes': [ligne('2305 2304 2306 2307 16', 0, 0, 1, 1)]},
                  270: {'lignes': [ligne('zoee soez voez soez nean el', 0, 0, 1, 1)]}}
        self.assertEqual(lpp.meilleure_rotation(pleine), 270, 'cas de départ : la pleine résolution seule se trompe')
        ensemble = {a: lpp.fusionner(reduite[a], pleine[a]) for a in (90, 270)}
        self.assertEqual(lpp.meilleure_rotation(ensemble), 90)
        self.assertTrue(lpp.rotation_incertaine(ensemble), 'écart faible : la page doit rester signalée')

    def test_rotation_incertaine_signalee(self):
        net = {0: {'lignes': [ligne('Région dorsale postérieure comprend cinq vertèbres', 0, 0, 1, 1)]},
               180: {'lignes': [ligne('oz oo', 0, 0, 1, 1)]}}
        serre = {0: {'lignes': [ligne('II le mouton 3310 3320 aaoo 10 aaao', 0, 0, 1, 1)]},
                 180: {'lignes': [ligne('oeee ooee ozee uoznoul el', 0, 0, 1, 1)]}}
        self.assertFalse(lpp.rotation_incertaine(net))
        self.assertTrue(lpp.rotation_incertaine(serre))
        self.assertTrue(lpp.rotation_incertaine({0: {'lignes': []}, 180: {'lignes': []}}))


@unittest.skipUnless(ocr_disponible(), "OCR de Windows en français absent")
class BoutEnBout(unittest.TestCase):
    def setUp(self):
        self.dossier = tempfile.mkdtemp(prefix='lpp-')

    def tearDown(self):
        shutil.rmtree(self.dossier, ignore_errors=True)

    def page(self, titre, codes, numero):
        im = Image.new('RGB', (1500, 2000), 'white')
        d = ImageDraw.Draw(im)
        grand = ImageFont.truetype('C:/Windows/Fonts/arialbd.ttf', 110)
        moyen = ImageFont.truetype('C:/Windows/Fonts/arial.ttf', 60)
        d.text((120, 100), titre, fill='black', font=grand)
        for i, c in enumerate(codes):
            d.text((120, 400 + i * 150), f'{c}   Morceau numéro {i + 1}', fill='black', font=moyen)
        d.text((1300, 1850), str(numero), fill='black', font=moyen)
        return im

    def test_photo_tournee_redressee_lue_et_liee(self):
        images = os.path.join(self.dossier, 'images')
        os.makedirs(images)
        # Photo prise de travers : la page est tournée de 90°, comme les tableaux du classeur de conv-256.
        self.page('Poitrine', ['4400', '4401', '4402'], 13).rotate(90, expand=True).save(os.path.join(images, 'a.jpg'))
        self.page('Photos Poitrine', ['4400', '4401', '4402'], 12).save(os.path.join(images, 'b.jpg'))
        sortie = os.path.join(self.dossier, 'lecture')
        r = subprocess.run([sys.executable, os.path.join(ICI, 'lire_pages_photos.py'), images, '--sortie', sortie],
                           capture_output=True, text=True, encoding='utf-8')
        self.assertEqual(r.returncode, 0, r.stderr + r.stdout)
        with open(os.path.join(sortie, 'pages.json'), encoding='utf-8') as fh:
            resultat = json.load(fh)
        a, b = resultat['pages']
        self.assertEqual(a['rotation'], 270, 'la page tournée doit être redressée')
        self.assertEqual(b['rotation'], 0)
        self.assertEqual(a['codes'], ['4400', '4401', '4402'])
        self.assertEqual(a['page_imprimee'], 13)
        self.assertEqual(b['page_imprimee'], 12)
        self.assertIn('Poitrine', a['titre_probable'])
        self.assertEqual(resultat['liens'], [{'a': 1, 'b': 2, 'communs': ['4400', '4401', '4402']}])
        with Image.open(os.path.join(sortie, a['redressee'])) as im:
            self.assertGreater(im.height, im.width, 'la copie redressée doit être en portrait')
        self.assertEqual(len(a['zones']), 4)
        self.assertTrue(os.path.exists(os.path.join(sortie, 'planches', 'planche-01.jpg')))
        self.assertTrue(os.path.exists(os.path.join(sortie, 'lecture.md')))


if __name__ == '__main__':
    unittest.main()
