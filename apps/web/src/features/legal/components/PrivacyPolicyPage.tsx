export function PrivacyPolicyPage() {
  return (
    <article className="legal-page">
      <a className="legal-page__back" href="#/">← Volver a Hogaria</a>
      <header>
        <span className="eyebrow">Información legal</span>
        <h1>Política de privacidad</h1>
        <p>Última actualización: 12 de diciembre de 2026</p>
      </header>

      <aside>
        Esta política refleja el funcionamiento actual de Hogaria. Antes de publicarla como versión definitiva deben
        incorporarse la identidad legal y el domicilio profesional del responsable, y verificarse las regiones de
        tratamiento y garantías de los proveedores tecnológicos.
      </aside>

      <section>
        <h2>1. Responsable del tratamiento</h2>
        <p>
          El responsable del tratamiento es la persona titular de la marca Hogaria y del sitio web hogaria.design. La
          identidad legal completa y el domicilio profesional están pendientes de incorporación. Puedes realizar cualquier
          consulta sobre privacidad escribiendo a <a href="mailto:info@hogaria.design">info@hogaria.design</a>.
        </p>
      </section>

      <section>
        <h2>2. A quién se aplica esta política</h2>
        <p>
          Esta información se dirige a quienes contactan con Hogaria, clientes y usuarios del área privada, así como a
          profesionales, empleados, autónomos y personal de empresas subcontratadas cuyos datos se gestionen en la aplicación.
        </p>
      </section>

      <section>
        <h2>3. Datos tratados y finalidades</h2>
        <ul>
          <li><strong>Solicitudes comerciales:</strong> nombre, correo, teléfono, tipo y descripción del proyecto y datos técnicos de la petición, para responder, valorar el encargo y preparar una propuesta.</li>
          <li><strong>Cuentas y acceso:</strong> identidad, contacto, rol, estado de la cuenta y evidencias de activación o recuperación, para crear y proteger el acceso al área privada.</li>
          <li><strong>Presupuestos y relación contractual:</strong> oportunidades, direcciones de obra, partidas, importes, versiones, decisiones, motivos de rechazo y comunicaciones, para preparar y gestionar propuestas y contratos.</li>
          <li><strong>Firma de propuestas:</strong> identidad y correo del firmante, declaración de aceptación, representación gráfica de la firma, fecha, dirección IP, navegador y evidencias de integridad, para acreditar la decisión adoptada. La imagen de firma no se utiliza para identificar biométricamente al firmante.</li>
          <li><strong>Obras y documentación:</strong> datos del proyecto, fechas, hitos, progreso, órdenes de cambio, fotografías y documentos compartidos, para planificar, ejecutar y comunicar el avance de la obra.</li>
          <li><strong>Profesionales y control del trabajo:</strong> relación profesional, oficio, asignaciones, inicios y finales de jornada, pausas, partes, unidades, observaciones, revisiones, tarifas históricas y costes, para organizar el trabajo, cumplir las obligaciones laborales y controlar costes.</li>
          <li><strong>Control económico interno:</strong> contrapartes, referencias documentales, previsiones de coste, derechos y obligaciones de cobro o pago, movimientos y conciliaciones, para controlar la situación económica de cada obra, evitar duplicidades y mantener trazabilidad administrativa. Este módulo no sustituye la contabilidad oficial.</li>
          <li><strong>Seguridad y auditoría:</strong> usuario, acción, fecha, dirección IP, navegador y cambios realizados, para controlar accesos, prevenir abusos, investigar incidencias y mantener la trazabilidad.</li>
          <li><strong>Comunicaciones de servicio:</strong> correo e información del evento comunicado, para enviar invitaciones, avisos de seguridad y novedades relevantes de presupuestos, documentos u obras.</li>
        </ul>
      </section>

      <section>
        <h2>4. Bases jurídicas</h2>
        <ul>
          <li>Las solicitudes iniciadas por el interesado se tratan para aplicar medidas precontractuales a petición suya.</li>
          <li>Las cuentas, presupuestos, obras, documentos, firmas y comunicaciones necesarias se tratan para ejecutar la relación contractual.</li>
          <li>El registro de jornada del personal empleado se trata para cumplir las obligaciones legales aplicables. La gestión de autónomos y subcontratas se basa en su relación contractual y en las obligaciones legales correspondientes.</li>
          <li>La seguridad, prevención del fraude y auditoría se basan en el cumplimiento de obligaciones legales y en el interés legítimo de proteger la aplicación, a sus usuarios y las operaciones de Hogaria.</li>
          <li>Cuando una finalidad requiera consentimiento, se solicitará de forma separada y podrá retirarse sin afectar al tratamiento realizado anteriormente.</li>
        </ul>
        <p>No se adoptan decisiones basadas únicamente en tratamientos automatizados que produzcan efectos jurídicos o similares sobre las personas.</p>
      </section>

      <section>
        <h2>5. Conservación</h2>
        <ul>
          <li>Las solicitudes se conservarán mientras se atienden y, después, mientras sean necesarias para acreditar la gestión o atender posibles responsabilidades.</li>
          <li>Los datos de cuentas, clientes, presupuestos, firmas, obras y documentos se conservarán durante la relación y los plazos legales o de prescripción aplicables.</li>
          <li>Los registros económicos internos se conservarán mientras sean necesarios para gestionar la obra y durante los plazos fiscales, contables o de responsabilidad que valide el gestor; las anulaciones y reversiones conservan la trazabilidad del registro original.</li>
          <li>Los registros de jornada del personal empleado se conservarán durante cuatro años.</li>
          <li>Los tokens de activación o recuperación dejarán de ser válidos al utilizarse o caducar y se eliminarán conforme al proceso de seguridad de cuentas.</li>
          <li>Los registros de seguridad y auditoría se conservarán durante el periodo necesario para investigar incidencias, mantener la trazabilidad y atender responsabilidades. El plazo concreto está pendiente de validación por el gestor o responsable de protección de datos.</li>
        </ul>
        <p>Cuando deje de ser necesario conservar información identificable, se eliminará o anonimizará de forma segura.</p>
      </section>

      <section>
        <h2>6. Destinatarios y proveedores</h2>
        <p>
          No vendemos datos personales. Para prestar el servicio utilizamos Vercel para alojar la web y la API y almacenar
          archivos privados, Neon para la base de datos y Resend para el correo transaccional. También podrán comunicarse
          datos a administraciones públicas, juzgados o autoridades cuando exista una obligación legal.
        </p>
        <p>
          La lectura local de justificantes se realiza en el navegador. Si Hogaria habilita el análisis con OpenAI y un
          administrador confirma el envío, el justificante seleccionado se transmite a ese proveedor para proponer su
          desglose. Un administrador revisa los datos y decide si los incorpora al control económico.
        </p>
        <p>
          Puedes consultar las condiciones de tratamiento de los proveedores.
          {" "}<a href="https://vercel.com/legal/dpa" target="_blank" rel="noreferrer">Vercel</a>{" · "}
          <a href="https://neon.com/docs/introduction/regions" target="_blank" rel="noreferrer">Regiones de Neon</a>{" · "}
          <a href="https://resend.com/legal/dpa" target="_blank" rel="noreferrer">Resend</a>{" · "}
          <a href="https://openai.com/policies/data-processing-addendum/" target="_blank" rel="noreferrer">OpenAI</a>.
        </p>
        <p>
          La identificación de las transferencias fuera del Espacio Económico Europeo y de las garantías aplicables a
          las cuentas de Hogaria está pendiente de confirmación. Puedes solicitar información por correo a
          {" "}<a href="mailto:info@hogaria.design">info@hogaria.design</a>.
        </p>
      </section>

      <section>
        <h2>7. Procedencia de los datos</h2>
        <p>
          Normalmente obtenemos los datos directamente de la persona interesada. Una cuenta de cliente o profesional también puede
          ser creada por administración a partir de una relación comercial o profesional. En ese caso, la persona recibirá la
          información de privacidad a través de la invitación o al acceder por primera vez. Si se registra una ficha
          profesional sin cuenta, los datos pueden proceder de la relación profesional con Hogaria.
        </p>
      </section>

      <section>
        <h2>8. Derechos</h2>
        <p>
          Puedes solicitar acceso, rectificación, supresión, oposición, limitación o portabilidad, así como retirar un consentimiento
          cuando sea la base del tratamiento, escribiendo a <a href="mailto:info@hogaria.design">info@hogaria.design</a>. La solicitud
          debe permitir identificarte y concretar el derecho que deseas ejercer. Podremos pedir información adicional cuando sea
          necesaria para comprobar tu identidad.
        </p>
        <p>
          También puedes presentar una reclamación ante la <a href="https://www.aepd.es" target="_blank" rel="noreferrer">Agencia Española de Protección de Datos</a>.
        </p>
      </section>

      <section>
        <h2>9. Seguridad y almacenamiento en el navegador</h2>
        <p>
          Aplicamos medidas técnicas y organizativas destinadas a limitar el acceso, proteger documentos y mantener la trazabilidad.
          Las contraseñas no son visibles ni recuperables por Hogaria o sus administradores: se almacenan mediante hash y, si se olvidan, la persona usuaria define una nueva mediante un enlace personal, temporal y de un solo uso enviado a su email.
          El área privada utiliza almacenamiento de sesión del navegador para mantener el acceso y completar procesos de activación.
          Actualmente no utilizamos cookies analíticas ni publicitarias. Si se incorporan tecnologías no necesarias, se informará y
          solicitará el consentimiento antes de activarlas.
        </p>
      </section>

      <section>
        <h2>10. Enlaces externos y cambios</h2>
        <p>
          Los enlaces a redes sociales conducen a servicios de terceros con sus propias condiciones y políticas. Esta política podrá
          actualizarse cuando cambien los tratamientos, proveedores o requisitos legales; la fecha de la versión vigente aparecerá al inicio.
        </p>
      </section>
    </article>
  );
}
