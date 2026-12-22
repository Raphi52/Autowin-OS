/**
 * LES TABLEAUX VIVANTS : vingt peintures que ce fichier anime. Chacune est faite de deux images, dans
 * `assets/apparence/fonds/` :
 *  - `<code>.webp` : la peinture ;
 *  - `<code>-relief.webp` : trois plans gris l'un sur l'autre. En bas la profondeur (blanc = près), au
 *    milieu ce qui coule (l'eau), en haut ce qui luit (l'or, les étoiles, un voile de lumière).
 * La peinture est calculée une fois pour toutes : seul le mouvement coûte. Ce qui bouge, et de combien,
 * est écrit par fond dans `fonds.ts` (`Vie`).
 */
import {
  BufferAttribute,
  BufferGeometry,
  CustomBlending,
  LinearFilter,
  LinearMipmapLinearFilter,
  OneFactor,
  OneMinusSrcAlphaFactor,
  Points,
  ShaderMaterial,
  TextureLoader,
  Vector2,
  Vector4,
  type Texture
} from 'three'
import { FIN, hasard, plein, teinte, type Decor } from './matieres'
import type { Vie } from './fonds'

/** Largeur sur hauteur des peintures. */
const FORMAT = 1672 / 941
/** Le tableau déborde un peu de la fenêtre : le relief glisse sans jamais en montrer le bord. */
const MARGE = 1.05

// `lieu` place un point de la fenêtre dans la peinture, qui couvre toute la page sans se déformer ; `pas` convertit un
// écart (en hauteurs de fenêtre) en écart dans la peinture. `chercher` suit le regard dans le relief, du plus près au plus
// loin : une branche cache ce qui est derrière elle au lieu de l'étirer.
const LIRE = `
uniform sampler2D R;uniform float relief;
vec2 pas(){float k=max(cote/${FORMAT.toFixed(4)},1.)*${MARGE.toFixed(2)};return 1./(vec2(${FORMAT.toFixed(4)},1.)*k);}
vec2 lieu(vec2 p){return .5+(p-vec2(cote*.5,.5))*pas();}
float plan(vec2 u,float n){return texture2D(R,vec2(u.x,(clamp(u.y,.004,.996)+n)/3.)).r;}
vec2 regard(){return (s*vec2(1.,.62)+vec2(sin(t*.13),.6*cos(t*.097))*.42)*relief;}`

const PEINTURE = `uniform float cote;${LIRE}
uniform sampler2D I;uniform float eau,horizon,vent,lueur,onde,irise,etoiles;uniform vec4 dorure,brume,rayons;uniform vec2 source;
float lum(vec3 c){return dot(c,vec3(.3,.59,.11));}
vec2 chercher(vec2 u,vec2 g){vec2 a=u+g*.65;float da=1.;for(int i=1;i<=9;i++){float k=1.-float(i)/9.;vec2 b=u+g*(k-.35);float z=plan(b,0.);if(z>=k)return mix(b,a,clamp((z-k)/max(.0001,(z-k)+da),0.,1.));da=k-z;a=b;}return a;}
void main(){vec2 p=v,e=pas(),u=chercher(lieu(p),regard()*e);float z=plan(u,0.),coule=0.,luit=plan(u,2.),l=length(p-oc),elan=1.-o,r1=0.,r2=0.;vec2 d=vec2(0.);
#ifdef EAU
coule=plan(u,1.)*eau;
// L'eau : des rides en perspective, plus serrées vers l'horizon ; un clic y jette une pierre.
float loin=max(.02,horizon-u.y);vec2 w=vec2((u.x-.5)/loin*.55,1./loin*.42);r1=tx(w*vec2(.30,.62)+vec2(t*.010,t*.016));r2=tx(w*vec2(.83,1.7)-vec2(t*.017,-t*.024));
float rond=length((p-oc)*vec2(1.,2.3)),pierre=sin(rond*52.-elan*46.)*exp(-rond*3.4)*smoothstep(0.,.1,elan*1.15-rond*.5)*o*o;
d=vec2(r1-.5,(r2-.5)*1.5+(r1-.5)*.8)*loin*.052*coule+vec2(.35,1.)*pierre*.021*step(.001,o)*coule;
#endif
#ifdef VENT
// Le vent : ce qui est clair et proche se balance, le bois sombre ne bouge pas.
float souple=vent*(1.-min(1.,coule*2.))*smoothstep(.10,.42,z)*smoothstep(.16,.50,lum(texture2D(I,u,3.).rgb)),rafale=1.+1.6*step(.001,o)*o*elan*4.*exp(-l*1.6);
d+=souple*rafale*.011*(vec2(tx(u*vec2(.52,.35)+vec2(t*.021,t*.008)),tx(u*vec2(.37,.58)+vec2(.4-t*.015,t*.018)))-.5);
#endif
#ifdef ONDE
// L'onde : un voile de lumière, des tentacules, une nuée, qui dérivent.
d+=luit*onde*.030*(vec2(tx(u*vec2(.42,.12)+vec2(t*.008,.3)),tx(u*vec2(.21,.30)+vec2(.7,t*.011)))-.5);
#endif
u+=d*e;vec3 c=texture2D(I,u).rgb;c=max(vec3(0.),c+(c-texture2D(I,u,2.2).rgb)*.22);float clair=lum(c);
#ifdef EAU
c+=c*coule*(smoothstep(.56,.82,r2*.6+r1*.5)*.34-.05)*smoothstep(.16,.7,clair);
#endif
#ifdef LUEUR
c*=1.+luit*lueur*(tx(u*vec2(.55,.16)+vec2(t*.013,-t*.006))*1.5+tx(u*.9-vec2(0.,t*.012))*.9-1.2);
#endif
float anneau=exp(-pow((l-elan*1.7)*5.5,2.))*o*step(.001,o);
#ifdef DORURE
// L'or, la nacre, le cristal : une lumière de musée qui passe, suit la souris, et court en cercle autour d'un clic.
float creux=lum(texture2D(I,u+vec2(.0014,-.0021)).rgb)-lum(texture2D(I,u-vec2(.0014,-.0021)).rgb);
float feu=pow(.5+.5*sin(dot(p,vec2(1.9,-2.7))+creux*7.+(tx(p*.9)-.5)*3.2+s.x*2.1+s.y*.8+t*.21),5.)+anneau*1.1;
c+=luit*dorure.a*feu*(c*1.15+dorure.rgb*.26*clair);
float gris=1.-smoothstep(.10,.45,max(c.r,max(c.g,c.b))-min(c.r,min(c.g,c.b)));c*=1.+luit*irise*gris*cos(6.2832*(creux*.9+dot(p,vec2(.7,1.2))+s.x*.35+vec3(0.,.33,.67)));
#endif
#ifdef ETOILES
// Les étoiles scintillent ; toutes les treize secondes, l'une d'elles file.
c*=1.+luit*etoiles*smoothstep(.05,.22,clair-lum(texture2D(I,u,3.5).rgb))*(tx(u*9.+vec2(t*.10,-t*.08))*4.6-2.1);
float tour=floor(t/13.),q=fract(t/13.)*13.;vec2 sens=normalize(vec2(1.,-.30-.25*h1(vec2(tour,5.)))),ou=p-vec2((.06+.6*h1(vec2(tour,3.)))*cote,.82+.16*h1(vec2(tour,8.)));float va=dot(ou,sens);
c+=etoiles*luit*smoothstep(1.,.5,q)*smoothstep(0.,.1,q)*smoothstep(q*1.1-.28,q*1.1,va)*step(va,q*1.1)*exp(-abs(dot(ou,vec2(-sens.y,sens.x)))*700.)*vec3(.88,.94,1.);
#endif
#ifdef BRUME
// L'air : la brume glisse au loin, la lumière tombe en rais depuis la source.
float b=fbm(vec2(p.x*1.15-t*.021,p.y*2.5+t*.006)+s*.05);c=mix(c,brume.rgb,brume.a*smoothstep(.36,.74,b)*pow(1.-z,1.6)*smoothstep(1.05,.35,abs(u.y-.42)*2.));
#endif
#ifdef RAYONS
vec2 f=u-source;float a=atan(f.x*1.78,-f.y),ra=n2(vec2(a*11.+t*.03,t*.07))*.65+n2(vec2(a*27.-t*.05,3.+t*.05))*.35;c+=rayons.rgb*rayons.a*smoothstep(.40,.85,ra)*exp(-length(f)*1.15)*(1.-.75*z);
#endif
c+=c*anneau*.20;
${FIN}`

// Ce qui vole : pétales, feuilles, neige, poussière de lumière. Chaque grain a sa profondeur : il passe derrière le tronc
// s'il est plus loin que lui, et devant tout, large et flou, s'il est tout près.
const SORTES = { lumiere: 0, petale: 1, feuille: 2 } as const
const VOL = `attribute vec4 graine;uniform float t,o,cote,points,taille,relief;uniform vec2 s,oc,chute;varying vec4 g;varying float tourne,bat;
void main(){g=graine;float z=graine.z,lent=mix(.30,1.15,z);vec2 m=vec2(cote+.3,1.3),p=graine.xy*m+chute*t*lent;p+=vec2(sin(t*(.35+.5*graine.w)+graine.x*40.),.35*cos(t*(.45+.3*graine.w)+graine.y*50.))*.022*(.5+z);
p=mod(p,m)-.15;vec2 a=p-oc;p+=normalize(a+.0001)*.10*o*(1.-o)*4.*exp(-dot(a,a)*7.)*step(.001,o);
p-=(s*vec2(1.,.62)+vec2(sin(t*.13),.6*cos(t*.097))*.42)*relief*(z*1.5-.35);
tourne=t*(.5+graine.w)*(graine.y>.5?1.:-1.)+graine.x*30.;bat=t*(.9+graine.w*1.3)+graine.w*60.;
gl_PointSize=points*taille*mix(.34,1.,z*z)*(z>.93?2.1:1.)*(.75+.5*graine.w);gl_Position=vec4(p.x/cote*2.-1.,p.y*2.-1.,0.,1.);}`
const GRAIN = `uniform float t,o,cote,sorte;uniform vec2 s,ecran;uniform vec3 grain1,grain2;varying vec4 g;varying float tourne,bat;${LIRE}
void main(){vec2 q=gl_PointCoord*2.-1.;float cache=smoothstep(-.02,.05,g.z+.04-plan(lieu(gl_FragCoord.xy/ecran.y),0.)),flou=g.z>.93?.55:.12;vec3 c=mix(grain1,grain2,g.w);
if(sorte<.5){float a=pow(max(0.,1.-length(q)),1.8)*(.35+.65*pow(.5+.5*sin(bat),2.))*cache*(g.z>.93?.35:1.);gl_FragColor=vec4(c*a,0.);return;}
float x=cos(tourne),y=sin(tourne);q=mat2(x,y,-y,x)*q;q.y/=.34+.62*abs(cos(bat*.8));float r=length(q),an=atan(q.x,q.y),lobe=1.-2.*abs(fract(an*1.1141+.5)-.5),bord=sorte<1.5?.62+.14*cos(an)-.16*exp(-an*an*22.):mix(.30,.60+.34*cos(an*.5),lobe*lobe*(1.6-.6*lobe));
float a=smoothstep(bord+flou,bord-flou,r)*cache*(g.z>.93?.62:.96);c*=.80+.30*(q.y*.5+.5)+.10*cos(bat);c+=.05*(1.-r);gl_FragColor=vec4(c*a,a);}`

async function image(url: string, fine: boolean): Promise<Texture> {
  const texture = await new TextureLoader().loadAsync(url)
  texture.generateMipmaps = fine
  texture.minFilter = fine ? LinearMipmapLinearFilter : LinearFilter
  texture.magFilter = LinearFilter
  texture.anisotropy = 4
  return texture
}

/** Une lumière de force nulle : ce fond n'en a pas. */
const SANS_LUMIERE: [string, number] = ['#FFFFFF', 0] // couleur-fixe: force nulle, jamais visible

const voile = ([couleur, force]: [string, number]): Vector4 => {
  const c = teinte(couleur)
  return new Vector4(c.r, c.g, c.b, force)
}

const IMAGES = import.meta.glob<string>('../assets/apparence/fonds/*.webp', {
  eager: true,
  query: '?url',
  import: 'default'
})
const adresse = (nom: string): string => IMAGES[`../assets/apparence/fonds/${nom}.webp`] ?? ''

/** Lève si une image manque : la page garde alors la peinture immobile (theme-tableaux.css). */
export async function creerTableau(code: string, vie: Vie): Promise<Decor> {
  const [peinture, relief] = await Promise.all([
    image(adresse(code), true),
    image(adresse(`${code}-relief`), false)
  ])
  // Chaque tableau ne calcule que ce qui bouge chez lui : le reste n'entre pas dans son dessin.
  const presents = {
    EAU: vie.eau,
    VENT: vie.vent,
    ONDE: vie.onde,
    LUEUR: vie.lueur,
    DORURE: vie.or,
    ETOILES: vie.etoiles,
    BRUME: vie.brume,
    RAYONS: vie.rayons
  }
  const choix = Object.entries(presents)
    .filter(([, present]) => present)
    .map(([nom]) => `#define ${nom}\n`)
    .join('')
  const decor = plein(
    '\n' + choix + PEINTURE,
    {},
    {
      I: { value: peinture },
      R: { value: relief },
      relief: { value: vie.relief },
      eau: { value: vie.eau ?? 0 },
      horizon: { value: vie.horizon ?? 1 },
      vent: { value: vie.vent ?? 0 },
      lueur: { value: vie.lueur ?? 0 },
      onde: { value: vie.onde ?? 0 },
      irise: { value: vie.irise ?? 0 },
      etoiles: { value: vie.etoiles ?? 0 },
      dorure: { value: voile(vie.or ?? SANS_LUMIERE) },
      brume: { value: voile(vie.brume ?? SANS_LUMIERE) },
      rayons: { value: voile(vie.rayons ?? SANS_LUMIERE) },
      source: { value: new Vector2(...(vie.source ?? [0.5, 1.1])) }
    }
  )
  const { vol } = vie
  if (!vol) return decor

  const tirer = hasard(2681),
    graines = Float32Array.from({ length: vol.nombre * 4 }, tirer),
    nuee = new BufferGeometry()
  nuee.setAttribute('position', new BufferAttribute(new Float32Array(vol.nombre * 3), 3))
  nuee.setAttribute('graine', new BufferAttribute(graines, 4))
  const ecran = new Vector2(1, 1),
    points = { value: 1 }
  const grains = new Points(
    nuee,
    new ShaderMaterial({
      transparent: true,
      depthTest: false,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      uniforms: {
        ...decor.uniformes,
        points,
        ecran: { value: ecran },
        taille: { value: vol.taille },
        sorte: { value: SORTES[vol.sorte] },
        chute: { value: new Vector2(...vol.chute) },
        grain1: { value: teinte(vol.couleurs[0]) },
        grain2: { value: teinte(vol.couleurs[1]) }
      },
      vertexShader: VOL,
      fragmentShader: GRAIN
    })
  )
  grains.frustumCulled = false
  grains.renderOrder = 1
  decor.scene.add(grains)
  return {
    ...decor,
    avancer(_, hauteur) {
      points.value = hauteur
      ecran.set(hauteur * decor.uniformes.cote.value, hauteur)
    }
  }
}
