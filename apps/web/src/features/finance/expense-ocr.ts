import { createWorker, OEM, type Worker } from "tesseract.js";
import { extractExpenseSuggestion } from "./expense-ocr-text";

export async function readExpenseImage(image: Blob, onProgress: (message: string) => void = () => undefined) {
  const root = new URL("/ocr/v7/", window.location.origin);
  let worker: Worker | undefined;
  let abandoned = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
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
    return { proposal: extractExpenseSuggestion(result.data.text), text: result.data.text.trim().slice(0, 20_000) };
  };
  try {
    let onError: () => void = () => undefined;
    const interruption = new Promise<never>((_, reject) => {
      onError = () => reject(new Error("No se pudo iniciar o completar la lectura local. Vuelve a cargar la página o introduce el desglose manualmente."));
      timer = setTimeout(() => reject(new Error("La lectura local ha tardado demasiado. Prueba con una foto más pequeña o completa el desglose manualmente.")), 60_000);
    });
    return await Promise.race([read(onError), interruption]);
  } finally {
    abandoned = true;
    clearTimeout(timer);
    await worker?.terminate();
  }
}
