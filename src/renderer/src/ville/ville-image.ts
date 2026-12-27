/**
 * L'IMAGE DE LA VILLE — le ciel peint et ses nuages, la mer qui reflète, puis le halo et l'étalonnage.
 *
 * Le ciel est peint une fois, dans une texture. Chaque image se dessine en trois temps : la ville vue
 * depuis sous l'eau (le reflet), la ville elle-même, puis la lumière qui déborde des zones claires.
 */
import {
  BackSide,
  Color,
  HalfFloatType,
  Matrix4,
  Mesh,
  MirroredRepeatWrapping,
  OrthographicCamera,
  PerspectiveCamera,
  Plane,
  PlaneGeometry,
  Scene,
  ShaderMaterial,
  SphereGeometry,
  Vector2,
  Vector3,
  Vector4,
  WebGLRenderTarget,
  type Data3DTexture,
  type DataTexture,
  type IUniform,
  type Object3D,
  type Texture,
  type WebGLRenderer
} from 'three'
import { MER, PALETTE, type Temps } from './ville-monde'

const couleur = (hexa: number): IUniform<Color> => ({ value: new Color(hexa) })

interface Passe {
  scene: Scene
  u: Record<string, IUniform>
  mesh: Mesh<PlaneGeometry, ShaderMaterial>
}
const PLAT = new OrthographicCamera(-1, 1, 1, -1, 0, 1)

/** Un dessin qui couvre toute la cible : le ciel, le flou, l'étalonnage. */
function passe(fragmentShader: string, u: Record<string, IUniform>): Passe {
  const mesh = new Mesh(
    new PlaneGeometry(2, 2),
    new ShaderMaterial({
      uniforms: u,
      vertexShader: 'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',
      fragmentShader,
      depthTest: false,
      depthWrite: false
    })
  )
  mesh.frustumCulled = false
  const scene = new Scene()
  scene.add(mesh)
  return { scene, u, mesh }
}
const jeter = ({ mesh }: Passe): void => {
  mesh.geometry.dispose()
  mesh.material.dispose()
}

const BRUIT = `float h2(vec2 p){p=fract(p*vec2(.1031,.1030));p+=dot(p,p.yx+33.33);return fract((p.x+p.y)*p.y*7.13);}
float nz(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h2(i),h2(i+vec2(1,0)),f.x),mix(h2(i+vec2(0,1)),h2(i+1.),f.x),f.y);}`

/** Les cumulus : un vrai volume éclairé. Peu de détail fin : des nuages ronds, pas du coton. */
const NUAGES = `precision highp sampler3D;varying vec2 v;uniform sampler3D uVolume;
float n3(vec3 p){return textureLod(uVolume,p/32.,0.).r;}
float f3(vec3 p){return n3(p)*.6+n3(p*2.1+3.)*.28+n3(p*4.3+9.)*.08;}
float D(vec3 p){
  float g=n3(vec3(p.x*.42+12.7,3.5,p.z*.5+12.7)), g2=n3(vec3(p.x*1.3+25.4,8.5,p.z*1.1));
  float t=max(0.,g-.5)*11.4+g2*.55*smoothstep(.38,.62,g);
  float e=min(t-p.y,(p.y+.12)*3.+.25);
  return clamp((e*1.25+(f3(p*1.9+12.7)-.5)*1.9)*2.2,0.,1.);
}
void main(){
  vec3 p=vec3((v.x-.5)*46.,v.y*13.,-1.6), L=normalize(vec3(-.55,.75,-.5)); float T=1.,li=0.; const int N=44; float st=3.2/float(N);
  for(int i=0;i<N;i++){
    float d=D(p);
    if(d>.01){
      float o=0.; for(int j=1;j<6;j++) o+=D(p+L*.13*float(j)*float(j)*.55);
      float l=exp(-o*.95)*.86+.14*exp(-o*.25); l=mix(l,l*(1.-exp(-d*3.)),.25);
      float k=exp(-d*st*9.); li+=T*(1.-k)*l; T*=k; if(T<.02)break;
    }
    p.z+=st;
  }
  float A=1.-T; gl_FragColor=vec4(A>0.?li/max(A,.001):0.,0.,0.,A);
}`

const CIEL = `varying vec2 v;uniform sampler2D uNuages;uniform vec3 hz,mi,ha,nl,no,mo,so;${BRUIT}
float cretes(float x,float g){float s=0.,a=.5;for(int i=0;i<4;i++){s+=a*(1.-abs(2.*nz(vec2(x,g))-1.));x=x*2.07+3.3;g+=5.;a*=.42;}return s;}
void main(){
  float e=v.y*.46-.01, az=(v.x-.5)*2.7; vec3 c=mix(hz,mi,smoothstep(0.,.12,e)); c=mix(c,ha,smoothstep(.07,.34,e));
  float ra=length(vec2(az+.9,e-.35)); c+=so*(exp(-ra*5.)*.25+exp(-ra*17.)*.27);
  vec4 n=texture2D(uNuages,vec2(az/2.7+.5,clamp((e-.008)/.4,0.,1.)));
  vec3 nc=mix(no,nl,smoothstep(.1,.8,n.x)); nc=mix(nc,mix(hz,nc,.45),smoothstep(.12,.0,e)*.85)+so*exp(-ra*6.)*.2;
  c=mix(c,nc,smoothstep(.12,.75,n.a)*smoothstep(0.,.02,e)*.97);
  for(int i=0;i<4;i++){
    float k=float(i), t=(k+1.)/4.;
    float h=.012+(.085-.017*k)*pow(cretes(az*(1.5+k*.9)+k*13.7+4.,k*3.+2.),1.7)*(.45+.9*nz(vec2(az*1.4+k*5.,k+.5)));
    float aa=fwidth(e)*1.2; vec3 r=mix(hz,mo,.24+.5*t*t+.1*t); r=mix(r,mix(hz,r,.35),smoothstep(h*.7,0.,e)*(.75-.12*k));
    c=mix(c,r,smoothstep(h+aa,h-aa,e));
  }
  gl_FragColor=vec4(mix(c,hz,smoothstep(.003,-.003,e)),1.);
}`

/** Peint le ciel une fois, et le tend autour de la scène. */
export function creerCiel(rendu: WebGLRenderer, volume: Data3DTexture): Mesh {
  const peindre = (l: number, h: number, p: Passe): WebGLRenderTarget => {
    const cible = new WebGLRenderTarget(l, h, { type: HalfFloatType, depthBuffer: false })
    cible.texture.wrapS = MirroredRepeatWrapping
    rendu.setRenderTarget(cible)
    rendu.render(p.scene, PLAT)
    rendu.setRenderTarget(null)
    jeter(p)
    return cible
  }
  const nuages = peindre(1536, 480, passe(NUAGES, { uVolume: { value: volume } }))
  const ciel = peindre(
    2560,
    900,
    passe(CIEL, {
      uNuages: { value: nuages.texture },
      hz: couleur(PALETTE.horizon),
      mi: couleur(PALETTE.milieu),
      ha: couleur(PALETTE.zenith),
      nl: couleur(PALETTE.nuageClair),
      no: couleur(PALETTE.nuageOmbre),
      mo: couleur(PALETTE.montagnes),
      so: couleur(PALETTE.soleil)
    })
  )
  nuages.dispose()
  const voute = new Mesh(
    new SphereGeometry(300, 48, 32),
    new ShaderMaterial({
      side: BackSide,
      depthWrite: false,
      uniforms: { uCiel: { value: ciel.texture } },
      vertexShader:
        'varying vec3 d;void main(){d=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);gl_Position.z=gl_Position.w*.99999;}',
      fragmentShader: `varying vec3 d;uniform sampler2D uCiel;
void main(){vec3 q=normalize(d);gl_FragColor=vec4(texture2D(uCiel,vec2(atan(q.x,-q.z)/2.7+.5,(q.y/length(q.xz)+.01)/.46)).rgb,1.);}`
    })
  )
  // En dernier : il est au fond, et ne peint alors que ce que rien ne couvre.
  voute.renderOrder = 20
  voute.frustumCulled = false
  voute.material.addEventListener('dispose', () => ciel.dispose())
  return voute
}

export interface Rivage {
  /** La profondeur sous la surface, de 0 (bord) à 1 (9 unités de fond). */
  profondeur: DataTexture
  /** Centre x, centre z, largeur, longueur de la zone mesurée. */
  zone: [number, number, number, number]
}

/** La mer : claire sur le sable, bleue au large, avec le reflet de la ville et l'écume du rivage. */
export function creerMer(
  temps: Temps,
  bruit: DataTexture,
  rivage: Rivage,
  image: ImageDeVille
): Mesh<PlaneGeometry, ShaderMaterial> {
  const mer = new Mesh(
    // 600 unités vers nous : dans une fenêtre étroite, la caméra recule bien au-delà de la ville.
    new PlaneGeometry(2600, 2200).rotateX(-Math.PI / 2).translate(0, 0, -500),
    new ShaderMaterial({
      uniforms: {
        uTemps: temps.uTemps,
        uBruit: { value: bruit },
        uFond: { value: rivage.profondeur },
        uZone: { value: new Vector4(...rivage.zone) },
        uReflet: image.reflet,
        uMiroir: image.miroir,
        uBrume: { value: new Vector2(100, 1500) },
        e1: couleur(PALETTE.rivage),
        e2: couleur(PALETTE.lagon),
        e3: couleur(PALETTE.large),
        hz: couleur(PALETTE.horizon),
        so: couleur(PALETTE.soleil)
      },
      vertexShader:
        'varying vec3 w;varying vec4 r;uniform mat4 uMiroir;void main(){vec4 p=modelMatrix*vec4(position,1.);w=p.xyz;r=uMiroir*p;gl_Position=projectionMatrix*viewMatrix*p;}',
      fragmentShader: `varying vec3 w;varying vec4 r;uniform sampler2D uFond,uReflet,uBruit;uniform vec4 uZone;uniform float uTemps;uniform vec2 uBrume;uniform vec3 e1,e2,e3,hz,so;
float nz(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return texture2D(uBruit,(i+f+.5)/256.).r;}
float onde(vec2 p,float t){return nz(p*vec2(.3,.95)+vec2(t*.16,t*.09))*.72+nz(p*vec2(.7,2.)+vec2(-t*.2,t*.15)+9.)*.28;}
void main(){
  vec2 p=w.xz; float di=length(w-cameraPosition), loin=smoothstep(30.,150.,di), t=uTemps, x=.12, h0=onde(p,t);
  vec2 g=vec2(onde(p+vec2(x,0.),t)-h0,onde(p+vec2(0.,x),t)-h0)/x*(1.-loin*.8);
  vec2 z=(p-uZone.xy)/uZone.zw+.5, bz=min(z,1.-z); float fond=mix(9.,texture2D(uFond,z).r*9.,smoothstep(0.,.03,min(bz.x,bz.y)));
  vec3 V=normalize(cameraPosition-w), N=normalize(vec3(-g.x*.1,1.,-g.y*.1));
  vec3 c=mix(e1,e2,smoothstep(.1,2.1,fond)); c=mix(c,e3,smoothstep(1.4,8.,fond));
  float F=.05+.95*pow(1.-max(dot(V,N),0.),3.2); vec3 R=texture2D(uReflet,r.xy/r.w+g*vec2(.01,.03)*(1.-loin*.6)).rgb;
  c=mix(c,R,clamp(F*1.05,0.,.9)*smoothstep(-.2,1.4,fond));
  vec3 H=normalize(normalize(vec3(-.5,.35,-.9))+V); c+=so*pow(max(dot(normalize(vec3(-g.x*.3,1.,-g.y*.3)),H),0.),160.)*.5;
  float b=nz(p*1.1+t*.05)-.5, bord=.14+.05*sin(t*.9+p.x*.7)+b*.14, ligne=fond-.66-.13*sin(t*.7+p.x*.35+p.y*.4)-b*.5;
  float ecume=max(smoothstep(bord+.07,bord-.07,fond),smoothstep(.09,.0,abs(ligne))*.4); c=mix(c,vec3(1.),ecume*.88);
  float k=clamp((di-uBrume.x)/(uBrume.y-uBrume.x),0.,1.); gl_FragColor=vec4(mix(c,hz,1.-(1.-k)*(1.-k)),1.);
}`
    })
  )
  mer.position.y = MER
  // Après le village : son calcul est lourd, et la montagne la cache en partie.
  mer.renderOrder = 10
  mer.frustumCulled = false
  return mer
}

const DEMI = { type: HalfFloatType } as const

export class ImageDeVille {
  private readonly nette = new WebGLRenderTarget(4, 4, { ...DEMI, samples: 4 })
  private readonly sousLEau = new WebGLRenderTarget(4, 4, DEMI)
  private readonly flous = [0, 1, 2, 3].map(
    () => new WebGLRenderTarget(4, 4, { ...DEMI, depthBuffer: false })
  )
  private readonly camera = new PerspectiveCamera()
  readonly reflet: IUniform<Texture> = { value: this.sousLEau.texture }
  readonly miroir: IUniform<Matrix4> = { value: new Matrix4() }
  private readonly clair = passe(
    'varying vec2 v;uniform sampler2D t;uniform vec2 p;void main(){vec3 c=vec3(0.);for(int i=0;i<4;i++){vec2 o=vec2(float(i%2)*2.-1.,float(i/2)*2.-1.);c+=min(texture2D(t,v+o*p).rgb,vec3(4.));}c*=.25;float l=max(c.r,max(c.g,c.b));gl_FragColor=vec4(c*smoothstep(.95,1.55,l),1.);}',
    { t: { value: null }, p: { value: new Vector2() } }
  )
  private readonly flou = passe(
    'varying vec2 v;uniform sampler2D t;uniform vec2 p;void main(){vec3 c=texture2D(t,v).rgb*.16;float w[6]=float[6](.15,.12,.075,.045,.02,.01);for(int i=0;i<6;i++){vec2 o=p*(float(i)+1.);c+=(texture2D(t,v+o).rgb+texture2D(t,v-o).rgb)*w[i];}gl_FragColor=vec4(c,1.);}',
    { t: { value: null }, p: { value: new Vector2() } }
  )
  private readonly finale = passe(
    `varying vec2 v;uniform sampler2D t,b1,b2;uniform vec3 om,lu;float h(vec2 p){return fract(sin(dot(p,vec2(12.98,78.23)))*43758.5);}
void main(){
  vec3 c=texture2D(t,v).rgb+(texture2D(b1,v).rgb*.55+texture2D(b2,v).rgb*.6)*.4; float l=dot(c,vec3(.2126,.7152,.0722));
  c=mix(vec3(l),c,1.1); c=mix(c*om,c*lu,smoothstep(.0,.65,l)); c=mix(c,1.-exp(-(c-.72)*2.6)*.28,step(.72,c));
  vec2 q=v-.5; c*=1.-.3*dot(q,q)*1.25; vec3 s=mix(c*12.92,1.055*pow(max(c,vec3(0.)),vec3(1./2.4))-.055,step(.0031308,c));
  gl_FragColor=vec4(s+(h(gl_FragCoord.xy)-.5)*.006,1.);
}`,
    {
      t: { value: this.nette.texture },
      b1: { value: this.flous[0].texture },
      b2: { value: this.flous[2].texture },
      om: couleur(0xfbf2ff),
      lu: couleur(0xfff8f6)
    }
  )

  constructor(private readonly rendu: WebGLRenderer) {}

  taille(largeur: number, hauteur: number): void {
    const l = Math.max(8, Math.round(largeur))
    const h = Math.max(8, Math.round(hauteur))
    this.nette.setSize(l, h)
    this.sousLEau.setSize(Math.round(l * 0.4), Math.round(h * 0.4))
    this.flous.forEach((f, i) =>
      f.setSize(Math.max(1, l >> (i < 2 ? 2 : 4)), Math.max(1, h >> (i < 2 ? 2 : 4)))
    )
  }

  private filtrer(p: Passe, source: Texture, pas: [number, number], vers: WebGLRenderTarget): void {
    p.u.t.value = source
    ;(p.u.p.value as Vector2).set(...pas)
    this.rendu.setRenderTarget(vers)
    this.rendu.render(p.scene, PLAT)
  }

  /** La caméra vue dans l'eau, coupée à la surface : ce qui est dessous ne se reflète pas. */
  private refleter(vue: PerspectiveCamera, cible: Vector3): PerspectiveCamera {
    const c = this.camera
    Object.assign(c, { fov: vue.fov, aspect: vue.aspect, near: vue.near, far: vue.far })
    c.view = vue.view
    c.updateProjectionMatrix()
    c.position.set(vue.position.x, 2 * MER - vue.position.y, vue.position.z)
    c.lookAt(cible.x, 2 * MER - cible.y, cible.z)
    c.updateMatrixWorld()
    this.miroir.value
      .set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1)
      .multiply(c.projectionMatrix)
      .multiply(c.matrixWorldInverse)
    const plan = new Plane(new Vector3(0, 1, 0), -MER - 0.02).applyMatrix4(c.matrixWorldInverse)
    const coupe = new Vector4(plan.normal.x, plan.normal.y, plan.normal.z, plan.constant)
    const p = c.projectionMatrix.elements
    const q = new Vector4(
      (Math.sign(coupe.x) + p[8]) / p[0],
      (Math.sign(coupe.y) + p[9]) / p[5],
      -1,
      (1 + p[10]) / p[14]
    )
    coupe.multiplyScalar(2 / coupe.dot(q))
    p[2] = coupe.x
    p[6] = coupe.y
    p[10] = coupe.z + 1
    p[14] = coupe.w
    return c
  }

  dessiner(
    scene: Scene,
    vue: PerspectiveCamera,
    cible: Vector3,
    mer: Object3D,
    ciel: Object3D
  ): void {
    const { rendu, flous } = this
    const dessous = this.refleter(vue, cible)
    mer.visible = false
    ciel.position.copy(dessous.position)
    rendu.setRenderTarget(this.sousLEau)
    rendu.render(scene, dessous)
    mer.visible = true
    ciel.position.copy(vue.position)
    rendu.setRenderTarget(this.nette)
    rendu.render(scene, vue)
    const [a, b, c, d] = flous
    const { width, height } = this.nette
    this.filtrer(this.clair, this.nette.texture, [1 / width, 1 / height], a)
    this.filtrer(this.flou, a.texture, [1 / a.width, 0], b)
    this.filtrer(this.flou, b.texture, [0, 1 / a.height], a)
    this.filtrer(this.flou, a.texture, [1 / c.width, 0], d)
    this.filtrer(this.flou, d.texture, [0, 1 / c.height], c)
    rendu.setRenderTarget(null)
    rendu.render(this.finale.scene, PLAT)
  }

  liberer(): void {
    for (const cible of [this.nette, this.sousLEau, ...this.flous]) cible.dispose()
    for (const p of [this.clair, this.flou, this.finale]) jeter(p)
  }
}
