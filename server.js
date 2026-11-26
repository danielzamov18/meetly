/* Meetly v5: sirve la página, reparte tokens y deja al anfitrión silenciar o expulsar.
   El audio y el video NO pasan por aquí: los maneja LiveKit (SFU). */
import express from 'express';
import {randomUUID,randomBytes} from 'node:crypto';
import {AccessToken,RoomServiceClient,TrackSource} from 'livekit-server-sdk';

const {LIVEKIT_API_KEY:KEY='devkey',LIVEKIT_API_SECRET:SECRET='cambia-esta-clave-por-una-de-32-caracteres-o-mas',
  LIVEKIT_HTTP='http://localhost:7880',PUBLIC_LIVEKIT_URL='ws://localhost:7880',PORT=3000}=process.env;
const rs=new RoomServiceClient(LIVEKIT_HTTP,KEY,SECRET);
const rooms=new Map(); /* código -> {hostKey, t} */
setInterval(()=>{for(const[k,v]of rooms)if(Date.now()-v.t>12*36e5)rooms.delete(k)},36e5).unref();

const app=express();
app.disable('x-powered-by');
app.use(express.json({limit:'2kb'}));
app.use(express.static('public',{maxAge:'1h'}));

const okRoom=r=>typeof r==='string'&&/^[A-Z2-9]{6}$/.test(r);
const okName=n=>typeof n==='string'&&n.trim().length>0&&n.length<=30;

app.post('/api/token',async(req,res)=>{
  const{room,name,create,hostKey}=req.body||{};
  if(!okRoom(room)||!okName(name))return res.status(400).json({error:'Datos inválidos'});
  let host=false,key=null;
  if(create&&!rooms.has(room)){key=randomBytes(16).toString('hex');rooms.set(room,{hostKey:key,t:Date.now()});host=true}
  else if(!rooms.has(room))return res.status(404).json({error:'Esa reunión no existe'});
  else if(hostKey&&hostKey===rooms.get(room).hostKey){host=true;key=hostKey}
  const clean=name.replace(/[\u0000-\u001f<>]/g,'').trim().slice(0,30);
  const at=new AccessToken(KEY,SECRET,{identity:randomUUID(),name:clean,ttl:'6h',metadata:JSON.stringify({host})});
  at.addGrant({room,roomJoin:true,canPublish:true,canSubscribe:true,canPublishData:true,
    canPublishSources:[TrackSource.MICROPHONE,TrackSource.CAMERA,TrackSource.SCREEN_SHARE,TrackSource.SCREEN_SHARE_AUDIO]});
  res.json({token:await at.toJwt(),url:PUBLIC_LIVEKIT_URL,host,hostKey:key});
});

/* acciones de anfitrión: se validan con la llave que solo recibió quien creó la sala */
app.post('/api/admin',async(req,res)=>{
  const{room,hostKey,action,identity}=req.body||{};
  const r=rooms.get(room);
  if(!r||!hostKey||hostKey!==r.hostKey)return res.status(403).json({error:'No autorizado'});
  try{
    const list=await rs.listParticipants(room);
    const targets=action==='muteall'?list.filter(p=>!JSON.parse(p.metadata||'{}').host):list.filter(p=>p.identity===identity);
    for(const p of targets){
      if(action==='kick')await rs.removeParticipant(room,p.identity);
      else for(const t of p.tracks)if(t.source===TrackSource.MICROPHONE&&!t.muted)await rs.mutePublishedTrack(room,p.identity,t.sid,true);
    }
    res.json({ok:true});
  }catch(e){res.status(500).json({error:'No se pudo completar'})}
});

app.listen(PORT,()=>console.log('Meetly en http://localhost:'+PORT));
