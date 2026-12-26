import { forwardRef, useEffect, useId, useImperativeHandle, useRef, useState } from "react";
import { Button } from "@/shared/ui";

interface Props { onChange?: (dataUrl: string) => void; width?: number; height?: number; disabled?: boolean; }
export interface SignatureCanvasHandle { clear: () => void; getData: () => string; isEmpty: () => boolean; }

export const SignatureCanvas = forwardRef<SignatureCanvasHandle, Props>(function SignatureCanvas({ onChange, width: requestedWidth = 480, height = 160, disabled }, ref) {
  const wrapperRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const pointer = useRef<{ id: number; x: number; y: number; drew: boolean } | null>(null);
  const [hasContent, setHasContent] = useState(false);
  const hasContentRef = useRef(false);
  const onChangeRef = useRef(onChange);
  const [width, setWidth] = useState(requestedWidth);
  const instructionsId = useId();
  const keyboardPoint = useRef({ x: requestedWidth / 2, y: height / 2 });

  useEffect(() => { onChangeRef.current = onChange; }, [onChange]);

  useEffect(() => {
    const element = wrapperRef.current; if (!element) return;
    const resize = () => setWidth(Math.max(1, Math.min(requestedWidth, Math.floor(element.getBoundingClientRect().width))));
    resize(); const observer = new ResizeObserver(resize); observer.observe(element); return () => observer.disconnect();
  }, [requestedWidth]);
  useEffect(() => {
    const canvas = canvasRef.current; if (!canvas) return;
    const snapshot = document.createElement("canvas");
    if (hasContentRef.current && canvas.width && canvas.height) {
      snapshot.width = canvas.width;
      snapshot.height = canvas.height;
      snapshot.getContext("2d")?.drawImage(canvas, 0, 0);
    }
    const ratio = window.devicePixelRatio || 1;
    canvas.width = width * ratio; canvas.height = height * ratio;
    const context = canvas.getContext("2d"); if (!context) return;
    context.scale(ratio, ratio); context.lineWidth = 2; context.lineCap = "round"; context.lineJoin = "round"; context.strokeStyle = "#302d29";
    if (hasContentRef.current && snapshot.width && snapshot.height) {
      context.drawImage(snapshot, 0, 0, snapshot.width, snapshot.height, 0, 0, width, height);
      onChangeRef.current?.(canvas.toDataURL("image/png"));
    }
    keyboardPoint.current = { x: width / 2, y: height / 2 };
  }, [width, height]);
  const clear = () => { const canvas = canvasRef.current; const context = canvas?.getContext("2d"); if (canvas && context) context.clearRect(0, 0, canvas.width, canvas.height); keyboardPoint.current = { x: width / 2, y: height / 2 }; hasContentRef.current = false; setHasContent(false); onChangeRef.current?.(""); };
  useImperativeHandle(ref, () => ({ clear, getData: () => canvasRef.current?.toDataURL("image/png") ?? "", isEmpty: () => !hasContent }), [hasContent]);
  const position = (event: React.PointerEvent<HTMLCanvasElement>) => { const rect = event.currentTarget.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; };
  const start = (event: React.PointerEvent<HTMLCanvasElement>) => {
    if (disabled || pointer.current || event.button !== 0) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    pointer.current = { id: event.pointerId, ...position(event), drew: false };
  };
  const move = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = pointer.current;
    if (!stroke || stroke.id !== event.pointerId || disabled) return;
    const context = event.currentTarget.getContext("2d");
    if (!context) return;
    const point = position(event);
    if (point.x === stroke.x && point.y === stroke.y) return;
    context.beginPath(); context.moveTo(stroke.x, stroke.y); context.lineTo(point.x, point.y); context.stroke();
    pointer.current = { ...stroke, ...point, drew: true };
  };
  const finish = (event: React.PointerEvent<HTMLCanvasElement>) => {
    const stroke = pointer.current;
    if (!stroke || stroke.id !== event.pointerId) return;
    pointer.current = null;
    if (!stroke.drew) return;
    hasContentRef.current = true; setHasContent(true); onChangeRef.current?.(event.currentTarget.toDataURL("image/png"));
  };
  const drawWithKeyboard = (event: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (disabled || !["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
    event.preventDefault();
    const canvas = canvasRef.current; const context = canvas?.getContext("2d"); if (!canvas || !context) return;
    const from = keyboardPoint.current;
    const step = event.shiftKey ? 12 : 4;
    const next = {
      x: Math.max(0, Math.min(width, from.x + (event.key === "ArrowRight" ? step : event.key === "ArrowLeft" ? -step : 0))),
      y: Math.max(0, Math.min(height, from.y + (event.key === "ArrowDown" ? step : event.key === "ArrowUp" ? -step : 0))),
    };
    if (next.x === from.x && next.y === from.y) return;
    context.beginPath(); context.moveTo(from.x, from.y); context.lineTo(next.x, next.y); context.stroke();
    keyboardPoint.current = next; hasContentRef.current = true; setHasContent(true); onChangeRef.current?.(canvas.toDataURL("image/png"));
  };

  return <div ref={wrapperRef} style={{ width: "100%" }}>
    <canvas ref={canvasRef} tabIndex={disabled ? -1 : 0} aria-label="Firma manuscrita" aria-describedby={instructionsId} onKeyDown={drawWithKeyboard} onPointerDown={start} onPointerMove={move} onPointerUp={finish} onPointerCancel={finish} style={{ display:"block", width:"100%", height, background:"#fffaf4", border:"1px dashed #d8c4ad", borderRadius:8, cursor:disabled ? "not-allowed" : "crosshair", touchAction:"none", opacity:disabled ? .5 : 1 }} />
    <p id={instructionsId} style={{ margin:"6px 0", color:"#71685e", fontSize:12 }}>Dibuja con el dedo, lápiz o ratón. Con teclado, usa las flechas; mantén Mayús para trazos largos.</p>
    <div style={{ display:"flex", justifyContent:"flex-end" }}><Button small variant="ghost" onClick={clear} disabled={disabled || !hasContent}>Borrar firma</Button></div>
  </div>;
});
