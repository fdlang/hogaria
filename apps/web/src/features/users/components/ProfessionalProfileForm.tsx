import { useId, useState } from "react";
import { MAX_PROFESSIONAL_TRADE_LENGTH, normalizeProfessionalTrade, professionalTradeLabel, PROFESIONES_LIST } from "@reformapro/domain";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { Button, Input, Modal } from "@/shared/ui";
import type { ProfessionalProfileDTO, UsersApi } from "../api/users.api";

export function ProfessionalProfileForm({ api, existingTrades, onClose, onCreated }: {
  api: UsersApi; existingTrades: string[]; onClose: () => void; onCreated: (profile: ProfessionalProfileDTO) => void;
}) {
  const [nombre, setNombre] = useState("");
  const [profesion, setProfesion] = useState("");
  const [email, setEmail] = useState("");
  const [telefono, setTelefono] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const tradeList = useId();
  const hints = [...new Set([...PROFESIONES_LIST.map(item => item.label), ...existingTrades.map(professionalTradeLabel)])]
    .sort((a, b) => a.localeCompare(b, "es"));
  const trade = normalizeProfessionalTrade(profesion);
  const isNewTrade = trade && !trade.standard && !hints.some(item => normalizeProfessionalTrade(item)?.key === trade.key);
  const close = useGuardedClose(onClose, Boolean(nombre || profesion || email || telefono), "la ficha profesional");
  return <Modal open title="Añadir profesional" onClose={saving ? undefined : close} unclosable={saving}>
    <form style={{ display: "grid", gap: 12 }} onSubmit={async event => {
      event.preventDefault();
      if (saving || !nombre.trim() || !trade) return;
      setSaving(true);
      setError("");
      try { onCreated(await api.createProfessionalProfile({ nombre, profesion, email, telefono })); }
      catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo guardar la ficha."); }
      finally { setSaving(false); }
    }}>
      <p>La ficha estará disponible para asignarla a una obra. El acceso al área privada se gestiona por separado.</p>
      <Input label="Nombre" value={nombre} maxLength={120} required disabled={saving} onChange={event => setNombre(event.target.value)} />
      <Input label="Oficio" value={profesion} required disabled={saving} list={tradeList} maxLength={MAX_PROFESSIONAL_TRADE_LENGTH}
        placeholder="Ej. Fontanero" aria-describedby={`${tradeList}-help`} onChange={event => setProfesion(event.target.value)} />
      <datalist id={tradeList}>{hints.map(item => <option key={item} value={item} />)}</datalist>
      <p id={`${tradeList}-help`}>{isNewTrade ? `«${trade.name}» se añadirá al guardar la ficha.` : "Elige un oficio existente o escribe uno nuevo."}</p>
      <Input label="Teléfono (opcional)" type="tel" value={telefono} maxLength={30} disabled={saving} onChange={event => setTelefono(event.target.value)} />
      <Input label="Correo electrónico (opcional)" type="email" value={email} maxLength={254} disabled={saving} onChange={event => setEmail(event.target.value)} />
      {error && <p role="alert">{error}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <Button type="button" variant="ghost" disabled={saving} onClick={close}>Cancelar</Button>
        <Button type="submit" disabled={saving || !nombre.trim() || !trade} loading={saving}>Guardar ficha</Button>
      </div>
    </form>
  </Modal>;
}
