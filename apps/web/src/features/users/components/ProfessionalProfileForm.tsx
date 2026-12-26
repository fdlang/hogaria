import { useState } from "react";
import { PROFESIONES_LIST } from "@reformapro/domain";
import { useGuardedClose } from "@/shared/hooks/useGuardedClose";
import { Button, Input, Modal, Select } from "@/shared/ui";
import type { ProfessionalProfileDTO, UsersApi } from "../api/users.api";

export function ProfessionalProfileForm({ api, onClose, onCreated }: {
  api: UsersApi; onClose: () => void; onCreated: (profile: ProfessionalProfileDTO) => void;
}) {
  const [nombre, setNombre] = useState("");
  const [profesion, setProfesion] = useState("");
  const [email, setEmail] = useState("");
  const [telefono, setTelefono] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const close = useGuardedClose(onClose, Boolean(nombre || profesion || email || telefono), "la ficha profesional");
  return <Modal open title="Añadir profesional" onClose={saving ? undefined : close} unclosable={saving}>
    <form style={{ display: "grid", gap: 12 }} onSubmit={async event => {
      event.preventDefault();
      if (saving || !nombre.trim() || !profesion) return;
      setSaving(true);
      setError("");
      try { onCreated(await api.createProfessionalProfile({ nombre, profesion, email, telefono })); }
      catch (cause) { setError((cause as { message?: string }).message ?? "No se pudo guardar la ficha."); }
      finally { setSaving(false); }
    }}>
      <p>La ficha estará disponible para asignarla a una obra. El acceso al área privada se gestiona por separado.</p>
      <Input label="Nombre" value={nombre} maxLength={120} required disabled={saving} onChange={event => setNombre(event.target.value)} />
      <Select label="Oficio" value={profesion} required disabled={saving} onChange={event => setProfesion(event.target.value)}>
        <option value="">Selecciona un oficio</option>
        {PROFESIONES_LIST.map(item => <option key={item.value} value={item.value}>{item.label}</option>)}
      </Select>
      <Input label="Teléfono (opcional)" type="tel" value={telefono} maxLength={30} disabled={saving} onChange={event => setTelefono(event.target.value)} />
      <Input label="Correo electrónico (opcional)" type="email" value={email} maxLength={254} disabled={saving} onChange={event => setEmail(event.target.value)} />
      {error && <p role="alert">{error}</p>}
      <div style={{ display: "flex", flexWrap: "wrap", justifyContent: "flex-end", gap: 8 }}>
        <Button type="button" variant="ghost" disabled={saving} onClick={close}>Cancelar</Button>
        <Button type="submit" disabled={saving || !nombre.trim() || !profesion} loading={saving}>Guardar ficha</Button>
      </div>
    </form>
  </Modal>;
}
