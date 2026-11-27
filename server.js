/* Meetly v5: sirve la página, reparte tokens y deja al anfitrión silenciar o expulsar.
   El audio y el video NO pasan por aquí: los maneja LiveKit (SFU). */
import express from 'express';
import {randomUUID,randomBytes} from 'node:crypto';
import {AccessToken,RoomServiceClient,TrackSource,TokenVerifier} from 'livekit-server-sdk';

const {LIVEKIT_API_KEY:KEY='devkey',LIVEKIT_API_SECRET:SECRET='cambia-esta-clave-por-una-de-32-caracteres-o-mas',
  LIVEKIT_HTTP='http://localhost:7880',PUBLIC_LIVEKIT_URL='ws://localhost:7880',PORT=3000}=process.env;
const rs=new RoomServiceClient(LIVEKIT_HTTP,KEY,SECRET),verifier=new TokenVerifier(KEY,SECRET);
const rooms=new Map(); /* código -> {hostKey, t} */
setInterval(()=>{for(const[k,v]of rooms)if(Date.now()-v.t>12*36e5)rooms.delete(k)},36e5).unref();

const app=express();
app.disable('x-powered-by');
app.use(express.json({limit:'2kb'}));
/* permite que la página en GitHub Pages hable con este servidor; ALLOW_ORIGIN = https://TUUSUARIO.github.io */
app.use((req,res,next)=>{
  const o=process.env.ALLOW_ORIGIN;
  if(o){res.set({'Access-Control-Allow-Origin':o,'Access-Control-Allow-Headers':'content-type','Access-Control-Allow-Methods':'POST,OPTIONS'});
    if(req.method==='OPTIONS')return res.sendStatus(204)}
  next();
});
/* la página no se guarda en caché: así cada cambio nuevo se ve de inmediato */
app.use(express.static('public',{maxAge:0,etag:true,setHeaders:r=>r.setHeader('Cache-Control','no-cache')}));

const okRoom=r=>typeof r==='string'&&/^[A-Z2-9]{6}$/.test(r);
const okName=n=>typeof n==='string'&&n.trim().length>0&&n.length<=30;

app.post('/api/token',async(req,res)=>{
  const{room,name,create,hostKey}=req.body||{};
  if(!okRoom(room)||!okName(name))return res.status(400).json({error:'Datos inválidos'});
  let host=false,key=null;
  if(create&&!rooms.has(room)){key=randomBytes(16).toString('hex');rooms.set(room,{hostKey:key,admins:new Set(),t:Date.now()});host=true}
  else if(!rooms.has(room))return res.status(404).json({error:'Esa reunión no existe'});
  else if(hostKey&&hostKey===rooms.get(room).hostKey){host=true;key=hostKey}
  const identity=randomUUID();
  if(host)rooms.get(room).admins.add(identity);
  const clean=name.replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,30);
  const at=new AccessToken(KEY,SECRET,{identity,name:clean,ttl:'6h',metadata:JSON.stringify({host})});
  at.addGrant({room,roomJoin:true,canPublish:true,canSubscribe:true,canPublishData:true,
    canPublishSources:[TrackSource.MICROPHONE,TrackSource.CAMERA,TrackSource.SCREEN_SHARE,TrackSource.SCREEN_SHARE_AUDIO]});
  res.json({token:await at.toJwt(),url:PUBLIC_LIVEKIT_URL,host,hostKey:key});
});

/* acciones de administrador.
   owner = quien creó la sala (tiene la hostKey); admin = alguien que el owner promovió.
   El admin se identifica con su propio token de LiveKit, que el servidor verifica. */
app.post('/api/admin',async(req,res)=>{
  const{room,hostKey,token,action,identity}=req.body||{};
  const r=rooms.get(room);if(!r)return res.status(403).json({error:'No autorizado'});
  let role=null;
  if(hostKey&&hostKey===r.hostKey)role='owner';
  else if(typeof token==='string'){try{const c=await verifier.verify(token);if(c.video&&c.video.room===room&&r.admins.has(c.sub))role='admin'}catch{}}
  if(!role)return res.status(403).json({error:'No autorizado'});
  try{
    const list=await rs.listParticipants(room);
    if(action==='promote'||action==='demote'){
      if(role!=='owner')return res.status(403).json({error:'Solo quien creó la sala puede hacerlo'});
      if(!list.some(p=>p.identity===identity))return res.status(404).json({error:'Esa persona ya no está'});
      action==='promote'?r.admins.add(identity):r.admins.delete(identity);
      await rs.updateParticipant(room,identity,{metadata:JSON.stringify({host:action==='promote'})});
      return res.json({ok:true});
    }
    /* un admin no puede silenciar ni expulsar a otros admins; el owner sí puede expulsar */
    const pool=list.filter(p=>!r.admins.has(p.identity));
    const targets=action==='muteall'?pool:list.filter(p=>p.identity===identity&&(role==='owner'||!r.admins.has(p.identity)));
    for(const p of targets){
      if(action==='kick')await rs.removeParticipant(room,p.identity);
      else for(const t of p.tracks)if(t.source===TrackSource.MICROPHONE&&!t.muted)await rs.mutePublishedTrack(room,p.identity,t.sid,true);
    }
    res.json({ok:true});
  }catch(e){res.status(500).json({error:'No se pudo completar'})}
});

app.listen(PORT,()=>console.log('Meetly en http://localhost:'+PORT));
