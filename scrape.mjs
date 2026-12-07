import https from 'node:https';
import fs from 'node:fs/promises';
import path from 'node:path';
import * as cheerio from 'cheerio';
import { z } from 'zod';

const BCV_URL = 'https://www.bcv.org.ve/';
const OUTPUT_PATH = path.resolve('docs/rates.json');

const RateEntrySchema = z.object({
  usd: z.number().positive(),
  eur: z.number().positive(),
  fecha_valor: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const OutputSchema = z.object({
  vigente: RateEntrySchema,
  proxima: RateEntrySchema.nullable(),
  actualizado_el: z.string(),
});

function fetchHtml(url) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        rejectUnauthorized: false, // El BCV suele tener cadena SSL incompleta
        timeout: 15000,
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; BillulloBot/1.0)' },
      },
      (res) => {
        if (res.statusCode !== 200) {
          reject(new Error(`HTTP ${res.statusCode} al consultar BCV`));
          return;
        }
        let data = '';
        res.on('data', (chunk) => (data += chunk));
        res.on('end', () => resolve(data));
      }
    );
    req.on('error', reject);
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Timeout al consultar BCV'));
    });
  });
}

function parseBcvNumber(text) {
  const cleaned = text.trim().replace(/\./g, '').replace(',', '.');
  return Number(cleaned);
}

function getCaracasToday() {
  // Devuelve YYYY-MM-DD en hora de Venezuela (UTC-4)
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Caracas',
  }).format(new Date());
}

async function readExistingData() {
  try {
    const raw = await fs.readFile(OUTPUT_PATH, 'utf-8');
    return OutputSchema.parse(JSON.parse(raw));
  } catch {
    return null;
  }
}

async function main() {
  const html = await fetchHtml(BCV_URL);
  const $ = cheerio.load(html);

  const usdText = $('#dolar strong').text();
  const eurText = $('#euro strong').text();
  // El BCV incluye el atributo ISO `content="2026-12-07T00:00:00-04:00"`
  const dateAttr = $('.date-display-single').attr('content');

  if (!usdText || !eurText || !dateAttr) {
    throw new Error('No se encontraron los selectores esperados en el HTML del BCV');
  }

  const scraped = RateEntrySchema.parse({
    usd: parseBcvNumber(usdText),
    eur: parseBcvNumber(eurText),
    fecha_valor: dateAttr.slice(0, 10),
  });

  const today = getCaracasToday();
  const previous = await readExistingData();

  let vigente = previous?.vigente ?? scraped;
  let proxima = previous?.proxima ?? null;

  // Si ya llegamos a la fecha de la tasa que estaba en `proxima`, pasa a ser `vigente`
  if (proxima && proxima.fecha_valor <= today) {
    vigente = proxima;
    proxima = null;
  }

  // Clasificar la tasa recién descargada
  if (scraped.fecha_valor > today) {
    proxima = scraped;
  } else {
    vigente = scraped;
    if (proxima && proxima.fecha_valor <= scraped.fecha_valor) {
      proxima = null;
    }
  }

  const payload = OutputSchema.parse({
    vigente,
    proxima,
    actualizado_el: new Date().toISOString(),
  });

  await fs.mkdir(path.dirname(OUTPUT_PATH), { recursive: true });
  await fs.writeFile(OUTPUT_PATH, JSON.stringify(payload, null, 2) + '\n', 'utf-8');
  console.log('Tasas actualizadas correctamente:', payload);
}

main().catch((err) => {
  console.error('Error en scraper BCV:', err.message);
  process.exit(1);
});