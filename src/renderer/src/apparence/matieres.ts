/**
 * LES MATIÈRES : six fonds sans image, que la carte graphique calcule point par point (marbre, soie,
 * encre, papier, lagon) ou en volume (la prairie : ciel, sol, brins d'herbe et pollen). Les peintures
 * animées vivent dans `tableau.ts`, les couleurs et le mouvement de chaque fond dans `fonds.ts`.
 *
 * Uniformes communs : `t` le temps en secondes ; `o` l'élan d'un clic, de 1 à 0 ; `oc` l'endroit du
 * clic ; `s` la souris.
 */
import {
  BackSide,
  BufferAttribute,
  BufferGeometry,
  Color,
  CustomBlending,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  LinearFilter,
  LinearMipmapLinearFilter,
  LinearSRGBColorSpace,
  Mesh,
  OneFactor,
  OneMinusSrcAlphaFactor,
  PerspectiveCamera,
  PlaneGeometry,
  Points,
  RepeatWrapping,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  type IUniform
} from 'three'
import type { FondCalcule, Matiere, Teintes } from './fonds'

/**
 * Une couleur telle qu'elle est à l'écran, sans la conversion de three.js. La couper pour tout le
 * moteur (`ColorManagement.enabled = false`) changerait aussi les couleurs du graphe du Brain et des
 * modèles 3D, qui partagent ce moteur.
 */
export const teinte = (c: string): Color => new Color().setStyle(c, LinearSRGBColorSpace)

export interface Decor {
  scene: Scene
  camera: PerspectiveCamera
  uniformes: Record<string, IUniform> & {
    t: IUniform<number>
    o: IUniform<number>
    oc: IUniform<Vector2>
    s: IUniform<Vector2>
    cote: IUniform<number>
  }
  /** Ce qui bouge hors du dessin (le regard de la prairie). */
  avancer?: (t: number, hauteur: number) => void
}

/** Un hasard qui rend la meme suite a chaque ouverture : l'herbe ne change pas de place d'un jour a l'autre. */
export function hasard(graine: number) {
  return () => {
    graine = (graine * 16807) % 2147483647
    return graine / 2147483647
  }
}

const GRAIN = 256
/** Un grain de nuage qui se repete sans couture. */
function grain(): DataTexture {
  const tirer = hasard(91),
    points = new Uint8Array(GRAIN * GRAIN * 4)
  const couches = [8, 16, 32, 64].map((pas) => ({
    pas,
    valeurs: Float32Array.from({ length: pas * pas }, tirer)
  }))
  const doux = (f: number): number => f * f * (3 - 2 * f),
    entre = (a: number, b: number, k: number): number => a + (b - a) * k
  for (let y = 0; y < GRAIN; y++)
    for (let x = 0; x < GRAIN; x++) {
      let somme = 0,
        poids = 0.53
      for (const { pas, valeurs } of couches) {
        const X = (x / GRAIN) * pas,
          Y = (y / GRAIN) * pas,
          i = Math.floor(X),
          j = Math.floor(Y),
          fx = doux(X - i),
          fy = doux(Y - j)
        const lire = (a: number, b: number): number => valeurs[(b % pas) * pas + (a % pas)]!
        somme +=
          poids *
          entre(
            entre(lire(i, j), lire(i + 1, j), fx),
            entre(lire(i, j + 1), lire(i + 1, j + 1), fx),
            fy
          )
        poids *= 0.5
      }
      points.set([somme * 255, somme * 255, somme * 255, 255], (y * GRAIN + x) * 4)
    }
  const texture = new DataTexture(points, GRAIN, GRAIN)
  texture.wrapS = texture.wrapT = RepeatWrapping
  texture.magFilter = LinearFilter
  texture.minFilter = LinearMipmapLinearFilter
  texture.generateMipmaps = true
  texture.needsUpdate = true
  return texture
}

export const BRUIT = `
float h1(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}
float n2(vec2 x){vec2 i=floor(x),f=fract(x);f=f*f*(3.-2.*f);return mix(mix(h1(i),h1(i+vec2(1,0)),f.x),mix(h1(i+vec2(0,1)),h1(i+vec2(1,1)),f.x),f.y);}
float fbm(vec2 p){float a=.5,s=0.;for(int i=0;i<4;i++){s+=a*n2(p);p=p*2.03+vec2(7.1,3.7);a*=.5;}return s;}`
/** Un grain final, plus fin qu'une nuance : sans lui, les degrades font des marches. */
export const FIN = 'c+=(h1(gl_FragCoord.xy)-.5)/170.;gl_FragColor=vec4(c,1.);}'

function communs(teintes: Teintes): Decor['uniformes'] {
  const couleurs = Object.fromEntries(
    Object.entries(teintes).map(([nom, c]) => [
      nom,
      { value: Array.isArray(c) ? c.map((x) => teinte(x)) : teinte(c) }
    ])
  )
  return {
    ...couleurs,
    t: { value: 0 },
    o: { value: 0 },
    oc: { value: new Vector2(0.8, 0.5) },
    s: { value: new Vector2() },
    cote: { value: 1.6 },
    T: { value: grain() }
  }
}

/** Une image calculee sur toute la toile. `v` : la hauteur va de 0 a 1, la largeur de 0 a `cote`. `autres` : les uniformes
    que le dessin declare lui-meme. */
export function plein(
  dessin: string,
  teintes: Teintes,
  autres: Record<string, IUniform> = {}
): Decor {
  const uniformes = { ...communs(teintes), ...autres },
    scene = new Scene()
  const declarer = Object.entries(teintes)
    .map(([nom, c]) => `uniform vec3 ${nom}${Array.isArray(c) ? `[${c.length}]` : ''};`)
    .join('')
  const toile = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      depthTest: false,
      depthWrite: false,
      uniforms: uniformes,
      vertexShader:
        'uniform float cote;varying vec2 v;void main(){v=vec2((position.x*.5+.5)*cote,position.y*.5+.5);gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader: `uniform float t,o;uniform vec2 oc,s;uniform sampler2D T;varying vec2 v;${declarer}${BRUIT}float tx(vec2 p){return texture2D(T,p).r;}\n${dessin}`
    })
  )
  toile.frustumCulled = false
  scene.add(toile)
  return { scene, camera: new PerspectiveCamera(), uniformes }
}

/* Une plage vue du ciel : l'eau monte et redescend, trois trains d'ecume la suivent. */
const LAGON = `
float reseau(vec2 q){vec2 w=vec2(tx(q*.21+t*.004),tx(q*.21+.5-t*.004))*.55;float a=1.-abs(2.*tx(q*.46+w+vec2(t*.009,0.))-1.),b=1.-abs(2.*tx(q*.58-w+vec2(.3,-t*.008))-1.);return pow(smoothstep(.62,1.,a)*.5+smoothstep(.62,1.,b)*.5+smoothstep(.55,1.,a*b),2.2);}
vec2 bulles(vec2 p){vec2 n=floor(p),f=fract(p);float a=9.,b=9.;for(int j=-1;j<=1;j++)for(int i=-1;i<=1;i++){vec2 g=vec2(float(i),float(j));vec2 r=g+vec2(h1(n+g),h1(n+g+37.))*.9-f;float d=dot(r,r);if(d<a){b=a;a=d;}else if(d<b)b=d;}return sqrt(vec2(a,b));}
void main(){vec2 p=v;float s0=dot(p,vec2(.50,.866))-.49+.10*(fbm(p*1.7+3.)-.46)+.022*(fbm(p*6.+9.)-.46);float d=s0+.030*sin(t*.40)+.016*sin(t*.23+1.)+.055*o*sin(3.14159*min(1.,(1.-o)*1.4));
float g=h1(floor(p*720.));vec3 sa=mix(sable1,sable2,fbm(p*34.))*(.965+.06*g);sa*=.975+.035*sin((p.x*.5+p.y*.9)*150.+fbm(p*9.)*9.)*smoothstep(-.02,-.14,s0);
float mo=smoothstep(-.030,.030,s0+.052);sa=mix(sa,mouille*(.96+.05*g),mo*.85);sa+=vec3(.10,.12,.12)*mo*smoothstep(.05,0.,abs(d+.02))*.6;
vec3 w=mix(eau1,eau2,smoothstep(0.,.09,d));w=mix(w,eau3,smoothstep(.07,.26,d));w=mix(w,eau4,smoothstep(.28,.62,d));w=mix(w,eau5,smoothstep(.6,1.1,d));
w*=.93+.14*fbm(p*3.+vec2(t*.01,0.));w+=vec3(.40,.36,.30)*reseau(p*2.9)*(.40*exp(-max(d-.05,0.)*3.0)+.035)*smoothstep(.01,.12,d);w+=vec3(.06,.10,.10)*(tx(p*vec2(1.3,2.6)+vec2(t*.006,t*.004))-.5);
vec3 c=mix(sa,mix(sa*vec3(.86,.97,.95),w,smoothstep(0.,.075,d)),smoothstep(-.002,.004,d));
vec2 q=p+.018*vec2(fbm(p*9.+t*.10),fbm(p*9.+5.-t*.08));vec2 b1=bulles(q*21.),b2=bulles(q*47.+3.);float de=smoothstep(.17,.02,b1.y-b1.x),df=smoothstep(.20,.02,b2.y-b2.x),n=fbm(p*7.+vec2(0.,t*.02));
float ec=smoothstep(-.001,.004,d)*exp(-max(d,0.)*34.)*1.25+smoothstep(0.,.015,d)*smoothstep(.125,.01,d)*smoothstep(.30,.52,n)*(de*.95+df*.50);
for(int i=0;i<3;i++){float f=float(i),cr=.150+f*.135+.020*sin(t*(.30-.04*f)+f*2.+p.x*1.6)+.060*(fbm(p*2.7+8.+f*5.)-.47)-.05*o;float pr=smoothstep(.36,.60,fbm(vec2(p.x*2.6+p.y*1.2+f*9.,t*.025+f*3.)));float li=exp(-pow((d-cr)/(.0065+.0035*n),2.)),tr=smoothstep(cr-.002,cr+.012,d)*smoothstep(cr+.105,cr+.01,d);ec+=pr*(1.-.24*f)*(li*1.15+tr*(de*.80+df*.42)*smoothstep(.26,.50,n));}
c*=1.-.20*exp(-pow((d+.007)/.007,2.));c=mix(c,vec3(1.,.995,.98)*(.95+.05*g),clamp(ec,0.,1.));
${FIN}`

/* Des feuilles de papier decoupees, posees l'une sur l'autre ; la lumiere vient d'en haut a gauche. */
const PAPIER = `
float relief(vec2 p){vec2 w=vec2(fbm(p*1.15+vec2(t*.012,3.)),fbm(p*1.15+vec2(8.,-t*.010)))-.47;float l=length(p-oc);return fbm((p*.86+w*.95)*1.30+2.4)*1.02+.20*(p.x*.64-p.y*.55)+.02+o*.045*sin(l*13.-(1.-o)*13.)*exp(-l*1.6);}
void main(){vec2 p=v;float h=relief(p),a=relief(p+vec2(-.020,.028)),b=relief(p+vec2(-.008,.011));float w=fwidth(h)*.75+.0006;vec3 c=feuilles[0];
for(int i=1;i<9;i++){float k=float(i),s=.255+k*.057,m=smoothstep(-w,w,h-s);c*=1.-(.34*smoothstep(-.030,.030,a-s)+.26*smoothstep(-.010,.010,b-s))*(1.-m);vec3 f=feuilles[i]*(.975+.05*fbm(p*3.+k*7.));f+=vec3(.10,.085,.07)*smoothstep(.010,0.,h-s)*step(0.,h-s);c=mix(c,f,m);}
c*=.972+.034*h1(floor(p*900.))+.030*n2(p*vec2(300.,70.))*n2(p*vec2(60.,320.));c*=1.04-.10*length(p-vec2(.5,.75));
${FIN}`

/* Un marbre poli : des nuages de pierre, des veines fines, et un metal qui suit les grandes cassures. */
const MARBRE = `
float trait(vec2 r,float l){float f=fbm(r),w=fwidth(f);return 1.-smoothstep(l,l+w*1.6,abs(f-.47));}
void main(){vec2 p=v;vec2 q=mat2(.80,.60,-.60,.80)*p*1.25;vec2 r=q+(vec2(fbm(q*1.5+1.),fbm(q*1.5+9.))-.47)*1.15;vec2 w=vec2(fbm(r*3.1+4.),fbm(r*3.1+14.))-.47;vec2 z=r+w*.34;
vec3 c=mix(pierre,nuage,smoothstep(.40,.72,fbm(z*vec2(1.,2.2)+5.))*.62);c=mix(c,ombre,smoothstep(.45,.7,fbm(z*4.+2.))*.35);
c=mix(c,veine,exp(-abs(fbm(z*vec2(1.15,2.3)+21.)-.47)*46.)*.42*smoothstep(.34,.6,fbm(p*2.6+3.)));c=mix(c,fissure,trait(z*vec2(2.1,4.2)+33.,.0016)*.40*smoothstep(.42,.62,fbm(p*3.+11.)));
vec2 y=r*vec2(.80,1.75)+w*.16+41.;float f=fbm(y),fw=fwidth(f),ep=.0030+.0105*smoothstep(.40,.72,fbm(p*3.4+7.)),d=abs(f-.485),ou=smoothstep(.30,.46,fbm(p*1.5+19.));
float me=(1.-smoothstep(ep,ep+fw*1.3,d))*ou,f3=fbm(y*2.3+7.),fi=(1.-smoothstep(.0012,.0012+fwidth(f3)*1.4,abs(f3-.48)))*smoothstep(.075,0.,d)*ou;c*=1.-.16*(1.-smoothstep(ep,ep+.016,d))*ou;
float re=.5+.5*sin(dot(p,vec2(2.6,-4.2))*2.1+fbm(p*24.)*3.4+s.x*2.2+t*.16),pa=exp(-pow((dot(p-vec2(.78,.5),vec2(.84,.54))+1.1-2.2*(1.-o))*4.6,2.))*step(.001,o);
vec3 go=mix(mix(or1,or2,re),eclat,min(1.,pow(re,7.)*.75+pa*.9))*(.90+.20*fbm(p*70.));c=mix(c,go,clamp(me+fi*.75,0.,1.));
c+=vec3(.030,.028,.024)*smoothstep(.5,1.,sin(dot(p,vec2(1.1,1.7))*1.4+.4+s.x*.4));c*=.985-.05*length(p-vec2(.78,.6));
${FIN}`

/* Une soie en grands plis, que la lumiere parcourt avec la souris. */
const SOIE = `
float pli(vec2 p){vec2 q=mat2(.82,.57,-.57,.82)*p*vec2(2.9,3.7);float a=t*.075;for(int i=1;i<5;i++){float f=float(i);q.x+=.62/f*sin(f*1.28*q.y+a*1.2+f*1.9);q.y+=.40/f*sin(f*1.07*q.x-a+f*2.6);}float l=length(p-oc),g=sin(q.x*1.35+q.y*.75);return g*.42+.15*sin(q.x*3.1-q.y*1.1+1.)+.045*sin(q.x*6.7+q.y*2.3+g*2.)+o*.20*sin(l*15.-(1.-o)*16.)*exp(-l*1.8);}
void main(){vec2 p=v;float e=.0030,h=pli(p);vec3 N=normalize(vec3((h-pli(p+vec2(e,0.)))/e*.105,(h-pli(p+vec2(0.,e)))/e*.105,1.)),V=vec3(0.,0.,1.),L=normalize(vec3(-.42+s.x*.22,.55+s.y*.15,.62));
float nh=max(dot(N,normalize(L+V)),0.);vec3 c=fond+corps*max(dot(N,L),0.)*1.15+lustre*pow(nh,16.)*.82+eclat*pow(nh,70.)*.40+contre*pow(max(dot(N,normalize(normalize(vec3(.60,-.35,.55))+V)),0.),11.)*.60;c*=.80+.26*smoothstep(-.65,.6,h);
c*=1.+.035*sin((p.x*.82+p.y*.57)*1500.)*sin((p.y*.82-p.x*.57)*1500.);c*=1.06-.22*length(p-vec2(.70,.62));
${FIN}`

/* De l'encre qui se deplie dans l'eau claire : chaque pigment absorbe la lumiere, il ne s'ajoute pas. */
const ENCRE = `
void main(){vec2 p=v;float l=length(p-oc);vec2 q=(p-normalize(p-oc+.0001)*o*.10*exp(-l*2.6)*sin((1.-o)*3.14159))*1.45+vec2(.3,-t*.012);
vec2 a=vec2(fbm(q+vec2(0.,t*.016)),fbm(q+vec2(5.2,1.3-t*.013))),b=vec2(fbm(q+3.4*a+vec2(1.7,9.2)+t*.011),fbm(q+3.4*a+vec2(8.3,2.8)-t*.009));float f=fbm(q+3.1*b),fi=fbm(q*3.6+5.*b+2.),ff=1.-abs(2.*fbm(q*2.2+6.*b+a*2.)-1.);
float de=smoothstep(.33,.76,f+.16*(fi-.45))*mix(.52,1.15,smoothstep(.15,1.35,p.x+.56*(a.x-.45)))*mix(.60,1.,smoothstep(.95,.1,abs(p.y-.52-.30*(b.y-.45))));de*=.52+.75*smoothstep(.45,.98,ff);de+=.90*o*(1.-o)*exp(-l*l*22.)*smoothstep(.3,.7,fi);
vec3 k=mix(encre1,encre2,smoothstep(.40,.60,b.x+.10*(fi-.5)));k=mix(k,encre3,smoothstep(.41,.54,fbm(q*.95+b*1.5+vec2(31.,12.)))*smoothstep(.86,.52,p.y)*.92);
vec3 c=mix(vec3(.972,.962,.940),vec3(.945,.938,.925),fbm(p*2.))*exp(-(1.-k)*2.7*clamp(de,0.,1.4)*.92);c=mix(c,k*.72,smoothstep(.80,1.35,de)*.45);c*=.988+.020*h1(floor(p*760.));
${FIN}`

const BRINS = 84000,
  POLLENS = 260
const CIEL = `vec3 ciel(vec2 q){float e=max(q.y,0.),s=exp(-pow((q.x-.2852)/.34,2.));vec3 c=mix(vec3(.930,.760,.600),vec3(1.,.850,.640),s);c=mix(c,vec3(.760,.640,.620),smoothstep(.02,.13,e)*(1.-.45*s));return mix(c,vec3(.330,.420,.560),smoothstep(.07,.28,e));}`
const VENT =
  'float vent(vec2 p){float a=texture2D(T,p*.011-vec2(t*.016,t*.005)).r,b=texture2D(T,p*.045-vec2(t*.05,0.)).r;return (a-.34)*1.9+(b-.5)*.42+exp(-pow((p.x+p.y*.35+46.-92.*(1.-o))/9.,2.))*step(.001,o)*1.1;}'

/** De l'herbe haute au soleil couchant ; le vent la couche, un clic y lance une rafale. */
function prairie(): Decor {
  const uniformes = { ...communs({}), points: { value: 1 } }
  const scene = new Scene(),
    camera = new PerspectiveCamera(36, 1.6, 0.3, 400),
    tirer = hasard(1812)

  const voute = new Mesh(
    new SphereGeometry(300, 32, 20),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      depthTest: false,
      uniforms: uniformes,
      vertexShader:
        'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*viewMatrix*vec4(position+cameraPosition,1.);}',
      fragmentShader: `uniform float t;varying vec3 d;${BRUIT}${CIEL}
void main(){vec3 D=normalize(d);vec2 q=vec2(atan(D.x,-D.z),asin(D.y));vec3 c=ciel(q);float n=fbm(vec2(q.x*5.+t*.006,q.y*26.)),m=fbm(vec2(q.x*11.-t*.004,q.y*60.+4.));
c=mix(c,vec3(1.,.905,.760),smoothstep(.46,.78,n*.7+m*.3)*smoothstep(.03,.10,q.y)*.62);vec2 so=q-vec2(.2852,.052);c=mix(c,vec3(1.,.965,.80),exp(-dot(so,so)*90.)*.75);c=mix(c,vec3(1.,.99,.92),smoothstep(.030,.024,length(so)));${FIN}`
    })
  )
  voute.renderOrder = -5

  const sol = new Mesh(
    new PlaneGeometry(700, 300),
    new ShaderMaterial({
      uniforms: uniformes,
      vertexShader:
        'varying vec3 w;void main(){vec4 q=modelMatrix*vec4(position,1.);w=q.xyz;gl_Position=projectionMatrix*viewMatrix*q;}',
      fragmentShader: `uniform float t,o;uniform sampler2D T;varying vec3 w;${BRUIT}${CIEL}${VENT}
void main(){vec3 d=w-cameraPosition;float D=length(d);vec3 c=mix(vec3(.07,.10,.035),vec3(.52,.48,.24),smoothstep(5.,60.,D)*.8+.2*vent(w.xz));c*=.82+.36*fbm(w.xz*vec2(.5,.16));gl_FragColor=vec4(mix(c,ciel(vec2(atan(d.x,-d.z),0.)),1.-exp(-max(0.,D-16.)*.021)),1.);}`
    })
  )
  sol.rotation.x = -Math.PI / 2
  sol.position.z = -140

  // Un brin : une bande de quatre carres. `lieu` = x, z, hauteur, orientation ; `sorte` au-dessus de .90 = un epi.
  const bande: number[] = [],
    faces: number[] = []
  for (let i = 0; i <= 4; i++) {
    bande.push(-1, i / 4, 0, 1, i / 4, 0)
    if (i < 4) faces.push(i * 2, i * 2 + 1, i * 2 + 2, i * 2 + 1, i * 2 + 3, i * 2 + 2)
  }
  const lieux = new Float32Array(BRINS * 4),
    sortes = new Float32Array(BRINS * 2)
  for (let i = 0; i < BRINS; i++) {
    const z = 7.2 - Math.pow(tirer(), 1.75) * 78,
      large = (12 - z) * 0.78 + 4
    lieux.set([(tirer() - 0.5) * 2 * large, z, 0.62 + tirer() * 0.75, tirer() * 6.283], i * 4)
    sortes.set([tirer(), tirer()], i * 2)
  }
  const brins = new InstancedBufferGeometry()
  brins.setAttribute('position', new Float32BufferAttribute(bande, 3))
  brins.setIndex(faces)
  brins.setAttribute('lieu', new InstancedBufferAttribute(lieux, 4))
  brins.setAttribute('sorte', new InstancedBufferAttribute(sortes, 2))
  brins.instanceCount = BRINS
  const herbe = new Mesh(
    brins,
    new ShaderMaterial({
      side: DoubleSide,
      uniforms: uniformes,
      vertexShader: `attribute vec4 lieu;attribute vec2 sorte;uniform float t,o;uniform sampler2D T;varying float y,e,ds,br;varying vec2 b,xz;${VENT}
void main(){y=position.y;b=sorte;xz=lieu.xy;float D=length(vec3(lieu.x,0.,lieu.y)-cameraPosition),H=lieu.z*(b.x>.90?1.42:1.),v=vent(xz),k=y*y;br=v;
float w=(.0085+.00115*D)*(1.-k*.94)*(.8+.5*b.y);if(b.x>.90)w=(.0055+.0009*D)*(1.+3.2*smoothstep(.70,.80,y)*smoothstep(1.02,.84,y));
vec2 di=vec2(cos(lieu.w),sin(lieu.w));vec3 p=vec3(lieu.x,0.,lieu.y);p.xz+=vec2(di.x,di.y*.4)*position.x*w+di*k*.22*H;p.x+=k*H*(.16+.62*v)+k*.05*sin(t*2.3+lieu.x*3.+lieu.y);p.y+=y*H*(1.-.22*k*clamp(v,0.,1.4));e=position.x;ds=D;gl_Position=projectionMatrix*viewMatrix*vec4(p,1.);}`,
      fragmentShader: `varying float y,e,ds,br;varying vec2 b,xz;${CIEL}
void main(){vec3 c=mix(vec3(.035,.060,.020),mix(vec3(.12,.21,.065),vec3(.26,.30,.10),b.y),smoothstep(0.,.55,y));c=mix(c,mix(vec3(.40,.46,.20),vec3(.88,.71,.40),b.x*b.x),smoothstep(.40,1.,y)*(.50+.50*clamp(br,0.,1.)));if(b.x>.90)c=mix(c,vec3(1.,.86,.52),smoothstep(.66,.80,y)*.85);
c+=vec3(.30,.20,.07)*exp(-pow((xz.x-(6.-xz.y)*.30)/14.,2.))*smoothstep(.35,1.,y)*(.6+.5*abs(e));c*=(.86+.26*b.y)*(.50+.50*smoothstep(3.,24.,ds));gl_FragColor=vec4(mix(c,ciel(vec2(atan(xz.x,12.-xz.y),0.)),1.-exp(-max(0.,ds-16.)*.021)),1.);}`
    })
  )

  const places = new Float32Array(POLLENS * 3),
    tailles = new Float32Array(POLLENS)
  for (let i = 0; i < POLLENS; i++) {
    places.set([(tirer() - 0.5) * 26, 0.6 + tirer() * 4.4, 5 - tirer() * 22], i * 3)
    tailles[i] = tirer()
  }
  const grains = new BufferGeometry()
  grains.setAttribute('position', new BufferAttribute(places, 3))
  grains.setAttribute('taille', new BufferAttribute(tailles, 1))
  const pollen = new Points(
    grains,
    new ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: CustomBlending,
      blendSrc: OneFactor,
      blendDst: OneMinusSrcAlphaFactor,
      uniforms: uniformes,
      vertexShader:
        'attribute float taille;uniform float t,points;varying float f;void main(){float s=taille;vec3 p=position;p.x=mod(p.x+t*(.16+s*.22)+13.,26.)-13.;p.y+=sin(t*(.3+s*.3)+s*60.)*.35;vec4 q=modelViewMatrix*vec4(p,1.);f=(.3+.7*s)*(.6+.4*sin(t*(.8+s)+s*90.));gl_PointSize=points*(10.+34.*s*s)*4./max(1.,-q.z);gl_Position=projectionMatrix*q;}',
      fragmentShader:
        'varying float f;void main(){float a=pow(max(0.,1.-length(gl_PointCoord*2.-1.)),1.7)*f*.62;gl_FragColor=vec4(vec3(1.,.90,.64)*a,0.);}'
    })
  )
  for (const objet of [voute, sol, herbe, pollen]) {
    objet.frustumCulled = false
    scene.add(objet)
  }
  return {
    scene,
    camera,
    uniformes,
    avancer(t, hauteur) {
      const souris = uniformes.s.value
      uniformes.points.value = hauteur / 900
      camera.position.set(souris.x * 0.35 + Math.sin(t * 0.1) * 0.12, 3 + souris.y * 0.12, 11.5)
      camera.lookAt(0, 0.86, -8)
    }
  }
}

const DESSINS: Record<Exclude<Matiere, 'prairie'>, string> = {
  lagon: LAGON,
  papier: PAPIER,
  marbre: MARBRE,
  soie: SOIE,
  encre: ENCRE
}

export const creerDecor = ({ matiere, teintes }: FondCalcule): Decor =>
  matiere === 'prairie' ? prairie() : plein(DESSINS[matiere], teintes)
