// ============================================================================
// Clasificación de la CAUSA de un rebote de email (DGG-117 / 2026-11-30)
//
// El banner "Emails rebotados" del Inicio de gerencia muestra, por cada rebote,
// una línea chica con la causa (o causa probable) para entender el fenómeno sin
// tener que leer el DSN técnico crudo. Esta función traduce el `error_msg`
// (texto que dejó el webhook de Gmail/Workspace o el feedback de SES) + el estado
// a una etiqueta corta en español + una causa probable.
//
// Es PRESENTACIÓN pura (string → etiqueta), por eso vive en el front y es
// reutilizable por cualquier superficie que liste rebotes (widget, cola de
// envíos, correos suprimidos). No decide nada de negocio.
//
// Orden de evaluación = de más específico a más genérico. El fallback nunca
// miente: si no hay detalle, lo dice ("sin detalle técnico").
// ============================================================================

export interface CausaRebote {
  /** Etiqueta corta, p.ej. "Bandeja de entrada llena". */
  etiqueta: string;
  /** Causa probable / qué hacer, p.ej. "La casilla no tiene espacio; suele ser temporal". */
  probable: string;
}

export function clasificarCausaRebote(
  errorMsg: string | null | undefined,
  estado: string,
): CausaRebote {
  const m = (errorMsg ?? '').toLowerCase();

  // Queja de spam: no es un rebote de entrega, el destinatario nos marcó.
  if (estado === 'complained') {
    return {
      etiqueta: 'Marcado como spam',
      probable: 'El destinatario marcó un correo nuestro como spam',
    };
  }

  // Bandeja llena / sin cuota (típicamente temporal).
  if (/bandeja.*(llena|complet)|mailbox.*full|over.?quota|cuota|sin espacio|insufficient storage|452|4\.2\.2/.test(m)) {
    return {
      etiqueta: 'Bandeja de entrada llena',
      probable: 'La casilla del destinatario no tiene espacio; suele ser temporal',
    };
  }

  // Casilla inexistente (hard bounce clásico). OJO: acotado para NO comerse
  // casos temporales (4xx "mailbox unavailable, try again"), de reputación
  // (5.7.1 "recipient") ni de dominio (5.1.2) — esas caen en los bloques de
  // abajo. Ancla la rama de "dirección" a verbos para no atrapar cualquier DSN
  // en español que contenga "dirección … no".
  if (/no existe|does ?n[o']?t exist|user unknown|usuario desconocido|no such user|address not found|no se encontr[oó] la direcci[oó]n|direcci[oó]n (no se (encuentra|encontr)|inexist|inv[aá]lid)|recipient.*(reject|not ?found)|5\.1\.1|550.*(user unknown|unknown user|no such|mailbox)/.test(m)) {
    return {
      etiqueta: 'La casilla no existe',
      probable: 'Dirección mal escrita o dada de baja; corregí el mail en la ficha',
    };
  }

  // Dominio sin correo (MX inexistente).
  if (/no such domain|domain not ?found|dominio.*(no|inexist)|mx record|5\.1\.2/.test(m)) {
    return {
      etiqueta: 'El dominio no recibe correo',
      probable: 'El dominio del destinatario no tiene un servidor de correo válido',
    };
  }

  // Falla de autenticación del REMITENTE (SPF/DKIM/DMARC): es NUESTRA
  // configuración de envío/DNS, no la casilla ni el filtro del cliente. Va
  // ANTES del bloque de reputación para no re-etiquetarse como "del lado del
  // cliente" (sería un aviso↔realidad mentiroso, §6-e).
  if (/spf|dkim|dmarc|5\.7\.26/.test(m)) {
    return {
      etiqueta: 'Rechazado por autenticación del remitente',
      probable: 'Posible problema de nuestra config. de envío (SPF/DKIM/DMARC), no de la casilla del cliente',
    };
  }

  // Bloqueo por reputación / antispam del lado del destinatario.
  if (/spam|black.?list|lista negra|reputa|blocked|bloque|policy|5\.7|rejected due to/.test(m)) {
    return {
      etiqueta: 'Bloqueado por el servidor del destinatario',
      probable: 'Filtro antispam o de reputación del lado del cliente',
    };
  }

  // Rechazo temporal / diferido (el servidor del destinatario no aceptó aún).
  if (/intenta.*(m[aá]s tarde|luego|de nuevo)|try again|temporar|deferred|timeout|no respon|unavailable|4\.\d\.\d|421|450/.test(m)) {
    return {
      etiqueta: 'El servidor del destinatario rechazó el envío',
      probable: 'Puede ser temporal; conviene verificar la casilla con el cliente',
    };
  }

  // Sin detalle útil en el DSN.
  return {
    etiqueta: 'Rebote sin detalle técnico',
    probable: 'Verificá la casilla con el cliente',
  };
}
