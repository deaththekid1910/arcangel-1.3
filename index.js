// index.js - Arcangel 1.3 versión nube (Render ready)

// ---------------- IMPORTS ----------------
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
const client = new Twilio(process.env.TWILIO_ACCOUNT_SID, process.env.TWILIO_AUTH_TOKEN);

// ---------------- CONFIGURACIÓN GOOGLE ----------------
if (!process.env.GOOGLE_PRIVATE_KEY || !process.env.GOOGLE_CLIENT_EMAIL || !process.env.GOOGLE_PROJECT_ID) {
    console.error("Faltan variables de entorno de Google Cloud (GOOGLE_PRIVATE_KEY, GOOGLE_CLIENT_EMAIL, GOOGLE_PROJECT_ID)");
    process.exit(1);
}

const creds = {
    type: "service_account",
    project_id: process.env.GOOGLE_PROJECT_ID,
    private_key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, "\n"),
    client_email: process.env.GOOGLE_CLIENT_EMAIL
};

// Google Vision
const visionClient = new vision.ImageAnnotatorClient({ credentials: creds });

// Google Sheets
const SPREADSHEET_ID = process.env.SPREADSHEET_ID;
const authSheets = new google.auth.GoogleAuth({
    credentials: creds,
    scopes: ["https://www.googleapis.com/auth/spreadsheets"]
});
const sheets = google.sheets({ version: "v4", auth: authSheets });

// ---------------- Carpetas ----------------
const UPLOADS_DIR = path.join(__dirname, "uploads");
const RECIBOS_DIR = path.join(__dirname, "recibos");
if (!fs.existsSync(UPLOADS_DIR)) fs.mkdirSync(UPLOADS_DIR);
if (!fs.existsSync(RECIBOS_DIR)) fs.mkdirSync(RECIBOS_DIR);

// ---------------- CONFIGURACIÓN EXPRESS ----------------
const app = express();
app.use(bodyParser.urlencoded({ extended: false }));
app.use(bodyParser.json());
app.use("/recibos", express.static(RECIBOS_DIR));
app.use("/uploads", express.static(UPLOADS_DIR));

// ---------------- FUNCIONES ----------------

// Descargar imagen del comprobante
async function descargarImagen(mediaUrl, telefono) {
    try {
        const response = await axios.get(mediaUrl, {
            responseType: "arraybuffer",
            auth: { username: process.env.TWILIO_ACCOUNT_SID, password: process.env.TWILIO_AUTH_TOKEN },
        });

        const filePath = path.join(UPLOADS_DIR, `${telefono}.jpg`);
        fs.writeFileSync(filePath, response.data);

        const textoOCR = await extraerTextoOCR(filePath);
        await generarReciboYRegistrar(telefono, filePath, textoOCR);
    } catch (error) {
        console.error("Error descargando la imagen:", error.message);
    }
}

// OCR interno
async function extraerTextoOCR(filePath) {
    try {
        const [result] = await visionClient.textDetection(filePath);
        return result.fullTextAnnotation ? result.fullTextAnnotation.text : "";
    } catch (error) {
        console.error("Error OCR interno:", error.message);
        return "";
    }
}

// Generar recibo y registrar en Google Sheets
async function generarReciboYRegistrar(telefono, filePath, textoOCR) {
    try {
        const fechaRespuesta = new Date();
        const idOperacion = `ARC-${telefono}-${uuidv4().split('-')[0]}`;
        const reciboPath = path.join(RECIBOS_DIR, `${telefono}.png`);

        const html = `
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <style>
                body { background: #f9f9f9; font-family: Arial, Helvetica, sans-serif; padding: 40px; }
                .recibo { background: #ffffff; max-width: 600px; margin: auto; padding: 30px; border-radius: 12px; box-shadow: 0 10px 30px rgba(0,0,0,0.1); color: #333; }
                .header { text-align: center; margin-bottom: 25px; }
                .header h1 { margin: 0; font-size: 26px; color: #1f3a5f; }
                .header p { margin: 5px 0 0; font-size: 14px; color: #666; }
                .divider { border-top: 2px solid #e6e6e6; margin: 25px 0; }
                .row { display: flex; justify-content: space-between; margin-bottom: 12px; font-size: 15px; }
                .row span { color: #555; }
                .row strong { color: #111; }
                .footer { text-align: center; font-size: 12px; color: #777; margin-top: 25px; }
            </style>
        </head>
        <body>
            <div class="recibo">
                <div class="header">
                    <h1>Arcángel Funeraria</h1>
                    <p>Recibo de Confirmación de Pago</p>
                </div>

                <div class="divider"></div>

                <div class="row">
                    <span>Cliente:</span>
                    <strong>${telefono}</strong>
                </div>

                <div class="row">
                    <span>ID de operación:</span>
                    <strong>${idOperacion}</strong>
                </div>

                <div class="row">
                    <span>Fecha de respuesta:</span>
                    <strong>${fechaRespuesta.toLocaleDateString()} ${fechaRespuesta.toLocaleTimeString()}</strong>
                </div>

                <div class="row">
                    <span>Estado del pago:</span>
                    <strong>Recibido (En validación)</strong>
                </div>

                <div class="footer">
                    Este recibo confirma la recepción del comprobante, no la validación final del pago.<br>
                    Gracias por confiar en nosotros.
                </div>
            </div>
        </body>
        </html>
        `;

        const browser = await puppeteer.launch({
            headless: true,
            args: ['--no-sandbox', '--disable-setuid-sandbox']
        });
        const page = await browser.newPage();
        await page.setContent(html, { waitUntil: "networkidle0" });
        await page.screenshot({ path: reciboPath, fullPage: true, omitBackground: false });
        await browser.close();

        await enviarReciboWhatsApp(telefono, reciboPath);
        await registrarEnSheets(idOperacion, telefono, fechaRespuesta, `${process.env.APP_URL}/recibos/${telefono}.png`);
    } catch (error) {
        console.error("Error generando recibo o registrando:", error.message);
    }
}

// Registrar en Google Sheets
async function registrarEnSheets(idOperacion, telefono, fechaRespuesta, comprobanteUrl) {
    try {
        const authClient = await authSheets.getClient();
        await sheets.spreadsheets.values.append({
            auth: authClient,
            spreadsheetId: SPREADSHEET_ID,
            range: "A:D",
            valueInputOption: "USER_ENTERED",
            insertDataOption: "INSERT_ROWS",
            resource: { values: [[idOperacion, telefono, fechaRespuesta.toLocaleString(), comprobanteUrl]] }
        });
        console.log("Registro agregado a Google Sheets:", idOperacion);
    } catch (error) {
        console.error("Error registrando en Google Sheets:", error.message);
    }
}

// Enviar recibo vía WhatsApp
async function enviarReciboWhatsApp(telefono, reciboPath) {
    try {
        const mediaUrl = `${process.env.APP_URL}/recibos/${telefono}.png`;
        await client.messages.create({
            from: "whatsapp:+14155238886",
            to: `whatsapp:+${telefono}`,
            body: "Gracias por tu pago. Aquí está tu recibo de confirmación.",
            mediaUrl: [mediaUrl],
        });
        console.log("Recibo enviado al cliente:", telefono);
    } catch (error) {
        console.error("Error enviando recibo:", error.message);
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
        console.error("Error en webhook:", error.message);
        res.sendStatus(500);
    }
});

// ---------------- INICIO SERVIDOR ----------------
const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Servidor activo en puerto ${PORT}`);
});
