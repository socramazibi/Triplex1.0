
"use strict";

const fs = require("fs");
const path = require("path");

// =====================================================
// CONFIGURACIÓN
// =====================================================

const MONTHS = [
  "enero", "febrero", "marzo", "abril", "mayo", "junio",
  "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"
];

const DATA_DIR = path.join(__dirname, "data");

const currentYear = new Intl.DateTimeFormat("en-US", {
  timeZone: "Europe/Madrid",
  year: "numeric"
}).format(new Date());

const HISTORICO_PATH = path.join(
  DATA_DIR,
  `historico${currentYear}.json`
);

const DAYS_TO_CHECK = 7;
const MAX_RETRIES = 4;
const REQUEST_TIMEOUT = 30000;

// =====================================================
// FECHAS
// =====================================================

function pad(n) {
  return String(n).padStart(2, "0");
}

function getSpainDateString(offsetDays = 0) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Madrid",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date());

  const values = {};
  for (const part of parts) {
    values[part.type] = part.value;
  }

  const date = new Date(Date.UTC(
    Number(values.year),
    Number(values.month) - 1,
    Number(values.day) + offsetDays
  ));

  return [
    date.getUTCFullYear(),
    pad(date.getUTCMonth() + 1),
    pad(date.getUTCDate())
  ].join("-");
}

function slugForDate(value) {
  const [year, month, day] = value.split("-").map(Number);
  return `${day}-${MONTHS[month - 1]}-${year}`;
}

function getAllDatesOfCurrentYear() {
  const dates = [];
  const today = getSpainDateString();

  let date = `${currentYear}-01-01`;

  while (date <= today) {
    dates.push(date);

    const [y, m, d] = date.split("-").map(Number);
    const next = new Date(Date.UTC(y, m - 1, d + 1));

    date = [
      next.getUTCFullYear(),
      pad(next.getUTCMonth() + 1),
      pad(next.getUTCDate())
    ].join("-");
  }

  return dates;
}

// =====================================================
// HISTÓRICO
// =====================================================

function loadHistorico() {
  if (!fs.existsSync(HISTORICO_PATH)) {
    return {};
  }

  try {
    return JSON.parse(
      fs.readFileSync(HISTORICO_PATH, "utf8")
    );
  } catch (error) {
    console.error("ERROR leyendo el histórico:", error.message);
    throw error;
  }
}

function saveHistorico(historico) {
  fs.mkdirSync(DATA_DIR, { recursive: true });

  const sorted = Object.keys(historico)
    .sort()
    .reduce((result, date) => {
      result[date] = historico[date];
      return result;
    }, {});

  const temporaryPath = `${HISTORICO_PATH}.tmp`;

  fs.writeFileSync(
    temporaryPath,
    JSON.stringify(sorted, null, 2),
    "utf8"
  );

  fs.renameSync(temporaryPath, HISTORICO_PATH);
}

// =====================================================
// EXTRACCIÓN DE LOS CINCO SORTEOS
// =====================================================

function extractResults(text) {
  const patterns = [
    /primer\s+sorteo\s+del\s+Triplex\s*:\s*(\d)\s*,\s*(\d)\s*,\s*(\d)/i,
    /segundo\s+sorteo\s+del\s+Triplex\s*:\s*(\d)\s*,\s*(\d)\s*,\s*(\d)/i,
    /tercer\s+sorteo\s+del\s+Triplex\s*:\s*(\d)\s*,\s*(\d)\s*,\s*(\d)/i,
    /cuarto\s+sorteo\s+del\s+Triplex\s*:\s*(\d)\s*,\s*(\d)\s*,\s*(\d)/i,
    /quinto\s+sorteo\s+del\s+Triplex\s*:\s*(\d)\s*,\s*(\d)\s*,\s*(\d)/i
  ];

  return patterns.map(regex => {
    const match = text.match(regex);

    if (!match) {
      return null;
    }

    return `${match[1]}${match[2]}${match[3]}`;
  });
}

// =====================================================
// DESCARGA CON REINTENTOS
// =====================================================

function wait(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function downloadPage(url) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      REQUEST_TIMEOUT
    );

    try {
      const response = await fetch(url, {
        signal: controller.signal,
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; TriplexBot/1.0)"
        }
      });

      if (!response.ok) {
        throw new Error(`HTTP ${response.status}`);
      }

      return await response.text();

    } catch (error) {
      console.error(
        `[INTENTO ${attempt}/${MAX_RETRIES}] ${error.message}`
      );

      if (attempt === MAX_RETRIES) {
        throw error;
      }

      await wait(attempt * 3000);

    } finally {
      clearTimeout(timeout);
    }
  }

  return null;
}

// =====================================================
// COMPROBACIÓN Y ACTUALIZACIÓN DE CADA FECHA
// =====================================================

async function processDate(dateStr, historico) {
  const slug = slugForDate(dateStr);

  const officialUrl =
    `https://www.juegosonce.es/resultados-triplex-${slug}`;

  const proxyUrl =
    `https://r.jina.ai/${officialUrl}?_=${Date.now()}`;

  console.log(`\n[CONSULTANDO] ${dateStr}`);

  try {
    const text = await downloadPage(proxyUrl);

    if (!text) {
      return false;
    }

    const values = extractResults(text);

    const previous = historico[dateStr] || {};
    const previousValues = Array.isArray(previous.values)
      ? previous.values
      : [null, null, null, null, null];

    const mergedValues = Array.from({ length: 5 }, (_, index) => {
      return values[index] !== null
        ? values[index]
        : previousValues[index] ?? null;
    });

    const foundNewResult = values.some(
      (value, index) =>
        value !== null && value !== previousValues[index]
    );

    const hasAnyResult = mergedValues.some(value => value !== null);

    if (!hasAnyResult) {
      console.log(`[PENDIENTE] Sin resultados disponibles: ${dateStr}`);
      return false;
    }

    const previousCount = previousValues.filter(
      value => value !== null && value !== undefined
    ).length;

    const currentCount = mergedValues.filter(
      value => value !== null
    ).length;

    historico[dateStr] = {
      ...previous,
      values: mergedValues,
      officialUrl
    };

    if (foundNewResult || !previous.values) {
      console.log(
        `[ACTUALIZADO] ${dateStr}: ${currentCount}/5 sorteos`
      );
    } else {
      console.log(
        `[SIN CAMBIOS] ${dateStr}: ${currentCount}/5 sorteos`
      );
    }

    if (currentCount < 5) {
      console.log(
        `[INCOMPLETO] Faltan ${5 - currentCount} sorteos. Se volverán a comprobar.`
      );
    }

    return foundNewResult || currentCount > previousCount;

  } catch (error) {
    console.error(`[ERROR] ${dateStr}: ${error.message}`);
    return false;
  }
}

// =====================================================
// PROCESO PRINCIPAL
// =====================================================

async function run() {
  console.log("======================================");
  console.log(" ACTUALIZACIÓN HISTÓRICO TRÍPLEX");
  console.log("======================================");

  const fileExists = fs.existsSync(HISTORICO_PATH);
  const historico = loadHistorico();

  let daysToCheck;

  if (!fileExists) {
    console.log(
      `[INICIO] Importando histórico completo del año ${currentYear}`
    );

    daysToCheck = getAllDatesOfCurrentYear();

  } else {
    console.log(
      `[RUTINA] Comprobando los últimos ${DAYS_TO_CHECK} días`
    );

    daysToCheck = [];

    for (let i = 0; i < DAYS_TO_CHECK; i++) {
      daysToCheck.push(getSpainDateString(-i));
    }
  }

  let updated = 0;
  let errors = 0;

  for (const date of daysToCheck) {
    const result = await processDate(date, historico);

    if (result) {
      updated++;
    }

    await wait(500);
  }

  saveHistorico(historico);

  console.log("\n======================================");
  console.log(" RESUMEN DE ACTUALIZACIÓN");
  console.log("======================================");
  console.log(`Fechas comprobadas: ${daysToCheck.length}`);
  console.log(`Fechas actualizadas: ${updated}`);

  for (const date of daysToCheck) {
    const values = historico[date]?.values || [];
    const count = values.filter(v => v !== null).length;

    if (count < 5) {
      errors++;
      console.log(`[PENDIENTE] ${date}: ${count}/5 sorteos`);
    }
  }

  console.log(`Fechas incompletas: ${errors}`);
  console.log("Histórico guardado correctamente.");
  console.log("======================================");
}

run().catch(error => {
  console.error("ERROR GENERAL:", error);
  process.exitCode = 1;
});
