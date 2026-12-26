import { createWorker, OEM, type Worker } from "tesseract.js";
import { extractExpenseSuggestion } from "./expense-ocr-text";

async function cropReceipt(image: Blob) {
  const bitmap = await createImageBitmap(image);
  try {
    if (bitmap.width >= bitmap.height) return null;
    const width = Math.round(bitmap.width * 0.427);
    const height = Math.round(bitmap.height * 0.915);
    const left = Math.round(bitmap.width * 0.255);
    const top = Math.round(bitmap.height * 0.043);
    const canvas = document.createElement("canvas");
    const scale = Math.min(1, 1800 / width);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, left, top, width, height, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob | null>(resolve => canvas.toBlob(resolve, "image/jpeg", 0.75));
  } finally {
    bitmap.close();
  }
}

export async function readExpenseImage(image: Blob, onProgress: (message: string) => void = () => undefined) {
  const root = new URL("/ocr/v7/", window.location.origin);
  let worker: Worker | undefined;
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let firstReading: { proposal: ReturnType<typeof extractExpenseSuggestion>; text: string } | undefined;
  const read = async (onError: () => void) => {
    onProgress("Cargando motor de lectura local…");
    worker = await createWorker("spa", OEM.LSTM_ONLY, {
      workerPath: new URL("worker.min.js", root).href,
      corePath: root.href,
      langPath: root.href,
      workerBlobURL: false,
      errorHandler: onError,
      logger: ({ status, progress }) => {
        if (!abandoned && status === "recognizing text") onProgress(`Leyendo la foto… ${Math.round(progress * 100)} %`);
      },
    });
    if (abandoned) {
      await worker.terminate();
      return null;
    }
    onProgress("Leyendo la foto…");
    const result = await worker.recognize(image);
    const original = {
      proposal: extractExpenseSuggestion(result.data.text),
      text: result.data.text.trim().slice(0, 20_000),
    };
    firstReading = original;
    const { supplierName, baseCents, taxCents, grossCents, lines } = original.proposal;
    if (supplierName !== "OBRAMAT" || baseCents === null || taxCents === null || grossCents === null ||
      baseCents + taxCents !== grossCents || lines.reduce((sum, line) => sum + (line.grossCents ?? 0), 0) === grossCents) return original;

    // Keep the first reading unless the second independently reads a full breakdown for the verified total.
    try {
      const crop = await cropReceipt(image);
      if (!crop || abandoned) return original;
      onProgress("Comprobando los importes de la foto…");
      const { data } = await worker.recognize(crop);
      const candidate = extractExpenseSuggestion(data.text, grossCents);
      if (candidate.supplierName !== supplierName || candidate.grossCents !== grossCents ||
        candidate.lines.length < lines.length || candidate.lines.some(line => line.grossCents === null) ||
        candidate.lines.reduce((sum, line) => sum + (line.grossCents ?? 0), 0) !== grossCents) return original;
      return {
        proposal: { ...original.proposal, lines: candidate.lines },
        text: `${original.text}\n\n--- Relectura de conceptos ---\n\n${data.text.trim()}`.slice(0, 20_000),
      };
    } catch {
      return original;
    }
  };
  try {
    let onError: () => void = () => undefined;
    const interruption = new Promise<never>((_, reject) => {
      onError = () => reject(new Error("No se pudo iniciar o completar la lectura local. Vuelve a cargar la página o introduce el desglose manualmente."));
      timer = setTimeout(() => reject(new Error("La lectura local ha tardado demasiado. Prueba con una foto más pequeña o completa el desglose manualmente.")), 60_000);
    });
    return await Promise.race([read(onError), interruption]);
  } catch (error) {
    if (firstReading) return firstReading;
    throw error;
  } finally {
    abandoned = true;
    clearTimeout(timer);
    await worker?.terminate();
  }
}
