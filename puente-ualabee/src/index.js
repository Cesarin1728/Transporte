require('dotenv').config({ path: require('path').resolve(__dirname, '../../.env') });
const express = require('express');

const app = express();
app.use(express.json());

const PORT = process.env.PORT || 3000;
const CITY_ID = process.env.UALABEE_CITY_ID || '';
const TOKEN = process.env.UALABEE_TOKEN || '';
const DRY_RUN = process.env.DRY_RUN === 'true';
const SEND_INTERVAL_MS = Number(process.env.SEND_INTERVAL_MS) || 20000;
const MAX_AGE_SECONDS = Number(process.env.MAX_AGE_SECONDS) || 60;

const URL_UALABEE = `https://feed.ualabee.com/${CITY_ID}/realtimeFeed/vehiclePositions`;

const bufferPosiciones = new Map();

app.get('/health', (req, res) => {
    res.json({
        status: 'ok',
        dryRun: DRY_RUN,
        cityId: CITY_ID,
        pendientes: bufferPosiciones.size
    });
});

app.post('/trama-traccar', (req, res) => {
    const { position, device, group } = req.body || {};

    if (!position || !device) {
        return res.status(400).json({ status: 'ignored', reason: 'Falta position o device' });
    }

    const vehicleId = String(device.name || '').trim();
    const routeId = String(device.attributes?.route_id || group?.name || '').trim();

    if (!vehicleId || !routeId || position.latitude == null || position.longitude == null) {
        console.warn(`[IGNORADO] Datos incompletos -> vehicle_id="${vehicleId}", route_id="${routeId}"`);
        return res.status(400).json({ status: 'ignored', reason: 'Datos incompletos o sin route_id' });
    }

    const nowSec = Math.floor(Date.now() / 1000);
    const timestamp = position.fixTime
        ? Math.floor(new Date(position.fixTime).getTime() / 1000)
        : nowSec;

    // Descartar paquetes históricos (re-envíos tras perder señal)
    const desfase = nowSec - timestamp;
    if (desfase > MAX_AGE_SECONDS) {
        console.warn(`[IGNORADO HISTÓRICO] ${vehicleId} | desfase de ${desfase}s (> ${MAX_AGE_SECONDS}s)`);
        return res.status(200).json({ status: 'ignored_stale' });
    }

    const speedMs = Number(((position.speed || 0) * 0.514444).toFixed(2));

    const registroUalabee = {
        latitude: Number(position.latitude),
        longitude: Number(position.longitude),
        route_id: routeId,
        timestamp,
        vehicle_id: vehicleId,
        direction_id: 0,
        speed: speedMs,
        bearing: Number(position.course || 0)
    };

    const bufferKey = `${routeId}|${vehicleId}`;
    bufferPosiciones.set(bufferKey, registroUalabee);
    console.log(`[TRACCAR -> BUFFER] ${vehicleId} (${routeId}) | ${registroUalabee.latitude}, ${registroUalabee.longitude} | ${speedMs} m/s`);

    return res.status(200).json({ status: 'buffered' });
});

async function enviarAUalabee() {
    if (bufferPosiciones.size === 0) return;

    const payload = Array.from(bufferPosiciones.values());
    bufferPosiciones.clear();

    if (DRY_RUN) {
        console.log(`\n[DRY_RUN] Se enviarían ${payload.length} posiciones a ${URL_UALABEE}:`);
        console.log(JSON.stringify(payload, null, 2));
        return;
    }

    if (!CITY_ID || !TOKEN) {
        console.error('[UALABEE ERROR] Falta UALABEE_CITY_ID o UALABEE_TOKEN en .env');
        return;
    }

    try {
        const resp = await fetch(URL_UALABEE, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${TOKEN}`
            },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(10000)
        });

        const texto = await resp.text();
        console.log(`[UALABEE] Enviadas ${payload.length} posiciones -> HTTP ${resp.status} ${texto}`);
    } catch (err) {
        console.error(`[UALABEE ERROR] ${err.message}`);
    }
}

setInterval(enviarAUalabee, SEND_INTERVAL_MS);

app.listen(PORT, () => {
    console.log(`Puente Ualabee escuchando en puerto ${PORT} (DRY_RUN=${DRY_RUN}, city_id=${CITY_ID}, intervalo=${SEND_INTERVAL_MS}ms)`);
});