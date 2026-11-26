# Meetly v5

Antes cada navegador se conectaba con todos los demás (malla P2P, PeerJS): con 5 personas cada teléfono subía 4 videos. Ahora todos suben **un** video al servidor y el servidor (LiveKit, un SFU) lo reparte según lo que cada quien muestra en pantalla.

## Probar en tu PC
1. Baja el binario de LiveKit (livekit.io, “livekit-server”) y corre: `livekit-server --config livekit.yaml`
2. En esta carpeta: `npm install && npm start`
3. Abre http://localhost:3000 (en dos pestañas para probar).

## Publicarlo
- Un VPS con IP pública. Abre TCP 443, TCP 7881 y UDP 7882.
- La cámara y el micrófono **solo funcionan con HTTPS**: pon Caddy o nginx delante de la página y de LiveKit (wss://).
- Variables: `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET` (las mismas del livekit.yaml, cámbialas), `LIVEKIT_HTTP`, `PUBLIC_LIVEKIT_URL` (wss://tu-dominio).
- Para redes que bloquean UDP, activa el TURN integrado de LiveKit (sección `turn:` en livekit.yaml, necesita certificado).
