import { createWorker, OEM, type Worker } from "tesseract.js";
import { extractExpenseSuggestion } from "./expense-ocr-text";

export async function readExpenseImage(image: Blob) {
  const root = new URL("/ocr/v7/", window.location.origin);
  let worker: Worker | undefined;
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const read = async () => {
    worker = await createWorker("spa", OEM.LSTM_ONLY, {
      workerPath: new URL("worker.min.js", root).href,
      corePath: root.href,
      langPath: root.href,
      workerBlobURL: false,
      errorHandler: () => undefined,
    });
    if (abandoned) {
      await worker.terminate();
      return null;
    }
    const result = await worker.recognize(image);
    return extractExpenseSuggestion(result.data.text);
  };
  try {
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("La lectura local ha tardado demasiado. Prueba con una foto más pequeña o completa el desglose manualmente.")), 60_000);
    });
    return await Promise.race([read(), timeout]);
  } finally {
    abandoned = true;
    clearTimeout(timer);
    await worker?.terminate();
  }
}
