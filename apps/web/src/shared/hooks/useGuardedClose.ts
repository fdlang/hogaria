import { useCallback, useEffect } from "react";
import { useConfirm } from "@/shared/ui/confirm";

export function useGuardedClose(onClose: () => void, dirty: boolean, subject = "este formulario") {
  const confirm = useConfirm();

  useEffect(() => {
    if (!dirty) return;
    const preventAccidentalNavigation = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", preventAccidentalNavigation);
    return () => window.removeEventListener("beforeunload", preventAccidentalNavigation);
  }, [dirty]);

  return useCallback(() => {
    if (!dirty) {
      onClose();
      return;
    }
    void confirm({
      title: "Descartar cambios",
      message: `Los cambios de ${subject} todavía no se han guardado. ¿Quieres descartarlos?`,
      confirmLabel: "Descartar cambios",
      cancelLabel: "Seguir editando",
      variant: "danger",
    }).then(confirmed => {
      if (confirmed) onClose();
    });
  }, [confirm, dirty, onClose, subject]);
}
