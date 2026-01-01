// index.js - Arcangel 1.3 online
require('dotenv').config(); // Para leer variables de entorno

const express = require("express");
const bodyParser = require("body-parser");
const axios = require("axios");
const fs = require("fs");
const path = require("path");
const puppeteer = require("puppeteer");
const Twilio = require("twilio");
const { v4: uuidv4 } = require("uuid");
const vision = require("@google-cloud/vision");
const { google } = require("googleapis");

// ---------------- CONFIGURACIÓN TWILIO ----------------
const client = new Twilio(process.env.TWILIO_SID, process.env.TWILIO_AUTH);

// ---------------- CONFIGURACIÓN GOOGLE ----------------
process.env.GOOGLE_APPLICATION_CREDENTIALS = process.env.GOOGLE_APPLICATION_CREDENTIALS;

const visionClient = new vision.ImageAnnotatorClient();
const authSheets = new google.auth.GoogleAuth({
    keyFile: process.env.GOOGLE_APPLICATION_CREDENTIALS,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"]
});
const sheets = google.sheets({ version: "v4", auth: authSheets });

// ---------------- URL ----------------
const ngrokUrl = process.env.NGROK_URL;

// ---------------- Carpetas ----------------
const UPLOADS_DIR = path.join(__dirname, "uploads");
const RECIBOS_DIR = path.join(__dirname, "recibos");
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);
if (!fs.existsSync(RECIBOS_DIR)) fs.mkdirSync(RECIBOS_DIR);

// ---------------- EXPRESS ----------------
const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use("/recibos", express.static(RECIBOS_DIR));
app.use("/uploads", express.static(UPLOADS_DIR));

// ---------------- FUNCIONES ----------------
async function descargarImagen(mediaUrl, telefono) {
    try {
        const response = await axios.get(mediaUrl, {
            responseType: "arraybuffer",
            auth: { username: process.env.TWILIO_SID, password: process.env.TWILIO_AUTH },
        });
        const filePath = path.join(UPLOADS_DIR, `${telefono}.jpg`);
        fs.writeFileSync(filePath, response.data);

        const textoOCR = await extraerTextoOCR(filePath);
        await generarReciboYRegistrar(telefono, filePath, textoOCR);

    } catch (error) {
        console.error("Error descargando la imagen:", error.message);
    }
}

async function extraerTextoOCR(filePath) {
    try {
        const [result] = await visionClient.textDetection(filePath);
        return result.fullTextAnnotation ? result.fullTextAnnotation.text : "";
    } catch (error) {
        console.error("Error OCR:", error.message);
        return "";
    }
}

async function generarReciboYRegistrar(telefono, filePath, textoOCR) {
    try {
        const fechaRespuesta = new Date();
        const idOperacion = `ARC-${telefono}-${uuidv4().split('-')[0]}`;
        const comprobanteUrl = `${ngrokUrl}/uploads/${telefono}.jpg`;

        const html = `
        <html><body>
        <h1>Recibo Arcángel</h1>
        <p>Cliente: ${telefono}</p>
        <p>ID: ${idOperacion}</p>
        <p>Fecha: ${fechaRespuesta.toLocaleString()}</p>
        </body></html>`;

        const browser = await puppeteer.launch({ headless: true, args: ['--no-sandbox'] });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "networkidle0" });
        const reciboPath = path.join(RECIBOS_DIR, `${telefono}.png`);
        await page.screenshot({ path: reciboPath });
        await browser.close();

        await enviarReciboWhatsApp(telefono, reciboPath);
        await registrarEnSheets(idOperacion, telefono, fechaRespuesta, comprobanteUrl);

    } catch (error) {
        console.error("Error generando recibo:", error.message);
    }
}

async function registrarEnSheets(idOperacion, telefono, fechaRespuesta, comprobanteUrl) {
    try {
        const authClient = await authSheets.getClient();
        await sheets.spreadsheets.values.append({
            auth: authClient,
            spreadsheetId: process.env.SPREADSHEET_ID,
            range: "A:D",
            valueInputOption: "USER_ENTERED",
            insertDataOption: "INSERT_ROWS",
            resource: { values: [[idOperacion, telefono, fechaRespuesta.toLocaleString(), comprobanteUrl]] }
        });
        console.log("Registrado en Sheets:", idOperacion);
    } catch (error) {
        console.error("Error Sheets:", error.message);
    }
}

async function enviarReciboWhatsApp(telefono, reciboPath) {
    try {
        const mediaUrl = `${ngrokUrl}/recibos/${telefono}.png`;
        await client.messages.create({
            from: "whatsapp:+14155238886",
            to: `whatsapp:+${telefono}`,
            body: "Gracias por tu pago. Aquí está tu recibo.",
            mediaUrl: [mediaUrl],
        });
        console.log("Recibo enviado a:", telefono);
    } catch (error) {
        console.error("Error Twilio:", error.message);
    }
}

// ---------------- ENDPOINT ----------------
app.post("/whatsapp", async (req, res) => {
    try {
        const from = req.body.From.replace("whatsapp:+", "");
        const numMedia = parseInt(req.body.NumMedia || "0");

        if (numMedia > 0) {
            const mediaUrl = req.body.MediaUrl0;
            await descargarImagen(mediaUrl, from);
        }

        res.send("<Response></Response>");
    } catch (error) {
        console.error("Webhook error:", error.message);
        res.sendStatus(500);
    }
});

// ---------------- INICIO SERVIDOR ----------------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`Servidor activo en puerto ${PORT}`));
