/* Meetly v5.5: sirve la página, reparte tokens y deja que los administradores silencien o expulsen.
   El audio y el video NO pasan por aquí: los maneja LiveKit (SFU).
   Este servidor NO guarda nada en memoria: todo se puede reconstruir, así que si Render lo duerme
   o lo reinicia en plena reunión, nadie pierde su código ni sus permisos. */
import express from 'express';
import {randomUUID,randomBytes,createHmac,timingSafeEqual} from 'node:crypto';
import {AccessToken,RoomServiceClient,TrackSource,TokenVerifier} from 'livekit-server-sdk';

const {LIVEKIT_API_KEY:KEY='devkey',LIVEKIT_API_SECRET:SECRET='cambia-esta-clave-por-una-de-32-caracteres-o-mas',
  LIVEKIT_HTTP='http://localhost:7880',PUBLIC_LIVEKIT_URL='ws://localhost:7880',PORT=3000}=process.env;
const rs=new RoomServiceClient(LIVEKIT_HTTP,KEY,SECRET),verifier=new TokenVerifier(KEY,SECRET);

/* el código lleva 4 letras al azar + 2 de verificación firmadas con el secreto:
   un código mal escrito se detecta sin consultar nada, y uno válido nunca "deja de existir" */
const ALPH='ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const mac=s=>createHmac('sha256',SECRET).update(s).digest();
const check=c=>{const b=mac('c:'+c);return ALPH[b[0]%32]+ALPH[b[1]%32]};
const okRoom=r=>typeof r==='string'&&/^[A-HJ-NP-Z2-9]{6}$/.test(r)&&check(r.slice(0,4))===r.slice(4);
const okName=n=>typeof n==='string'&&n.trim().length>0&&n.length<=30;
const keyOf=r=>mac('h:'+r).toString('hex').slice(0,32); /* llave del dueño: se calcula, no se guarda */
const eqKey=(a,b)=>typeof a==='string'&&a.length===b.length&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
/* para comparar nombres sin importar mayúsculas, tildes ni espacios de más */
const norm=s=>String(s).normalize('NFD').replace(/\p{M}/gu,'').trim().toLowerCase().replace(/\s+/g,' ');
const isAdminMeta=m=>{try{return !!JSON.parse(m||'{}').host}catch{return false}};

async function newCode(){
  for(let i=0;i<8;i++){
    let c='';for(const x of randomBytes(4))c+=ALPH[x%32];c+=check(c);
    try{if(!(await rs.listRooms([c])).length)return c}catch{return c}
  }
  throw new Error('sin código');
}
async function roleOf(room,hostKey,token){
  if(eqKey(hostKey,keyOf(room)))return 'owner';
  try{
    const c=await verifier.verify(token);
    if(!c.video||c.video.room!==room)return null;
    return isAdminMeta((await rs.getParticipant(room,c.sub)).metadata)?'admin':null;
  }catch{return null}
}

/* límite sencillo por IP: frena a quien intente adivinar códigos */
const hits=new Map();
setInterval(()=>hits.clear(),6e4).unref();
const limit=(req,res,next)=>{const n=(hits.get(req.ip)||0)+1;hits.set(req.ip,n);n>40?res.status(429).json({error:'Demasiados intentos, espera un minuto'}):next()};

const app=express();
app.disable('x-powered-by');
app.set('trust proxy',1);
app.use(express.json({limit:'2kb'}));
/* permite que la página hable con este servidor si está alojada en otro sitio; ALLOW_ORIGIN = https://TUUSUARIO.github.io */
app.use((req,res,next)=>{
  const o=process.env.ALLOW_ORIGIN;
  if(o){res.set({'Access-Control-Allow-Origin':o,'Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'GET,POST,OPTIONS'});
    if(req.method==='OPTIONS')return res.sendStatus(204)}
  next();
});
/* la página no se guarda en caché: así cada cambio nuevo se ve de inmediato */
app.use(express.static('public',{maxAge:0,etag:true,setHeaders:r=>r.setHeader('Cache-Control','no-cache')}));
app.get('/api/ping',(q,s)=>s.send('ok')); /* la página lo llama cada pocos minutos para que Render no se duerma en plena reunión */

app.post('/api/token',limit,async(req,res)=>{
  let{room,name,create,hostKey,prevToken}=req.body||{};
  if(!okName(name))return res.status(400).json({error:'Escribe tu nombre'});
  let host=false,key=null;
  try{
    if(create){room=await newCode();key=keyOf(room);host=true}
    else if(!okRoom(room))return res.status(404).json({error:'Ese código no es válido, revisa las letras'});
    else if(eqKey(hostKey,keyOf(room))){host=true;key=hostKey}
  }catch{return res.status(500).json({error:'No se pudo crear la reunión'})}
  const clean=name.replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,30);
  /* no se puede entrar con un nombre que ya está dentro; LiveKit es la fuente de verdad.
     Si la persona se cayó y vuelve, su token anterior (que solo ella tiene) le permite reemplazar su sesión vieja */
  if(!create){
    try{
      const same=(await rs.listParticipants(room)).filter(p=>norm(p.name||'')===norm(clean));
      if(same.length){
        let prev=null;
        try{const c=await verifier.verify(prevToken);if(c.video&&c.video.room===room)prev=c.sub}catch{}
        if(prev&&same.every(p=>p.identity===prev))for(const p of same)await rs.removeParticipant(room,p.identity).catch(()=>{});
        else return res.status(409).json({error:'Ya hay alguien con ese nombre en la reunión. Elige otro nombre'});
      }
    }catch{}
  }
  const at=new AccessToken(KEY,SECRET,{identity:randomUUID(),name:clean,ttl:'6h',metadata:JSON.stringify({host})});
  at.addGrant({room,roomJoin:true,canPublish:true,canSubscribe:true,canPublishData:true,
    canPublishSources:[TrackSource.MICROPHONE,TrackSource.CAMERA,TrackSource.SCREEN_SHARE,TrackSource.SCREEN_SHARE_AUDIO]});
  res.json({token:await at.toJwt(),url:PUBLIC_LIVEKIT_URL,host,hostKey:key,code:room});
});

/* owner = quien creó la sala (tiene la llave); admin = alguien que el owner promovió (queda en los datos de LiveKit) */
app.post('/api/admin',limit,async(req,res)=>{
  const{room,hostKey,token,action,identity}=req.body||{};
  if(!okRoom(room))return res.status(403).json({error:'No autorizado'});
  const role=await roleOf(room,hostKey,token);
  if(!role)return res.status(403).json({error:'No autorizado'});
  try{
    const list=await rs.listParticipants(room);
    if(action==='promote'||action==='demote'){
      if(role!=='owner')return res.status(403).json({error:'Solo quien creó la sala puede hacerlo'});
      if(!list.some(p=>p.identity===identity))return res.status(404).json({error:'Esa persona ya no está'});
      await rs.updateParticipant(room,identity,{metadata:JSON.stringify({host:action==='promote'})});
      return res.json({ok:true});
    }
    const pool=list.filter(p=>!isAdminMeta(p.metadata));
    const targets=action==='muteall'?pool:list.filter(p=>p.identity===identity&&(role==='owner'||!isAdminMeta(p.metadata)));
    for(const p of targets){
      if(action==='kick')await rs.removeParticipant(room,p.identity);
      else for(const t of p.tracks)if(t.source===TrackSource.MICROPHONE&&!t.muted)await rs.mutePublishedTrack(room,p.identity,t.sid,true);
    }
    res.json({ok:true});
  }catch(e){res.status(500).json({error:'No se pudo completar'})}
});

app.listen(PORT,()=>console.log('Meetly en http://localhost:'+PORT));
