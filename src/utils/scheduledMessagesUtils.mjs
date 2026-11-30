/**
 * Utilitários de Agendamento de Mensagens WhatsApp e Governança de Horário Comercial
 * (Seg–Sex, 08:00 às 18:00).
 */

export function pad2(n) {
  return String(n).padStart(2, '0');
}

export function toDateInputStrings(dateInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    const fallback = new Date(Date.now() + 30 * 60 * 1000);
    return toDateInputStrings(fallback);
  }
  const dateStr = `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  const timeStr = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return { dateStr, timeStr };
}

export function isWithinBusinessHours(dateInput, { startHour = 8, endHour = 18 } = {}) {
  const d = dateInput instanceof Date ? new Date(dateInput.getTime()) : new Date(dateInput);
  if (Number.isNaN(d.getTime())) {
    return {
      isBusinessHours: false,
      isWeekend: false,
      isBeforeHours: false,
      isAfterHours: false,
      reason: 'Data/hora inválida'
    };
  }
  const day = d.getDay(); // 0 = Dom, 6 = Sáb
  const hour = d.getHours();
  const minute = d.getMinutes();
  const timeDecimal = hour + minute / 60;

  const isWeekend = day === 0 || day === 6;
  const isBeforeHours = !isWeekend && timeDecimal < startHour;
  const isAfterHours = !isWeekend && timeDecimal >= endHour;
  const isBusinessHours = !isWeekend && !isBeforeHours && !isAfterHours;

  let reason = 'Dentro do horário comercial (Seg–Sex, 08h às 18h)';
  if (isWeekend) {
    reason = day === 0 ? 'Domingo (fora do expediente comercial)' : 'Sábado (fora do expediente comercial)';
  } else if (isBeforeHours) {
    reason = `Antes do expediente comercial (abre às ${pad2(startHour)}:00)`;
  } else if (isAfterHours) {
    reason = `Após o expediente comercial (encerra às ${pad2(endHour)}:00)`;
  }

  return {
    isBusinessHours,
    isWeekend,
    isBeforeHours,
    isAfterHours,
    reason
  };
}

/**
 * Ajusta qualquer data/hora para o próximo horário comercial válido (Seg–Sex, 08:30 por padrão).
 */
export function adjustToNextBusinessHour(
  dateInput = new Date(),
  { startHour = 8, startMinute = 30, endHour = 18, now = new Date() } = {}
) {
  const refNow = now instanceof Date ? new Date(now.getTime()) : new Date(now);
  let target = dateInput instanceof Date ? new Date(dateInput.getTime()) : new Date(dateInput);
  if (Number.isNaN(target.getTime()) || target.getTime() <= refNow.getTime()) {
    target = new Date(refNow.getTime() + 15 * 60 * 1000);
  }

  const check = isWithinBusinessHours(target, { startHour, endHour });
  if (check.isBusinessHours) {
    return target;
  }

  const adjusted = new Date(target.getTime());
  const day = adjusted.getDay();
  const timeDecimal = adjusted.getHours() + adjusted.getMinutes() / 60;

  // Se for dia útil antes do início do expediente, agenda para hoje às 08:30
  if (day >= 1 && day <= 5 && timeDecimal < startHour) {
    adjusted.setHours(startHour, startMinute, 0, 0);
    if (adjusted.getTime() > refNow.getTime()) {
      return adjusted;
    }
  }

  // Caso contrário, avança para o próximo dia útil às 08:30
  adjusted.setDate(adjusted.getDate() + 1);
  adjusted.setHours(startHour, startMinute, 0, 0);
  while (adjusted.getDay() === 0 || adjusted.getDay() === 6) {
    adjusted.setDate(adjusted.getDate() + 1);
  }
  return adjusted;
}

export function getSmartSchedulePresets(nowInput = new Date()) {
  const now = nowInput instanceof Date ? new Date(nowInput.getTime()) : new Date(nowInput);

  // 1. Próximo Horário Comercial
  const nextBusiness = adjustToNextBusinessHour(new Date(now.getTime() + 5 * 60 * 1000), { now });

  // 2. Amanhã às 08:30
  const tomorrowMorning = new Date(now.getTime());
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(8, 30, 0, 0);

  // 3. Amanhã às 14:00
  const tomorrowAfternoon = new Date(now.getTime());
  tomorrowAfternoon.setDate(tomorrowAfternoon.getDate() + 1);
  tomorrowAfternoon.setHours(14, 0, 0, 0);

  // 4. Próxima Segunda às 08:30
  const nextMonday = new Date(now.getTime());
  const currentDay = nextMonday.getDay();
  const daysUntilMonday = currentDay === 0 ? 1 : 8 - currentDay;
  nextMonday.setDate(nextMonday.getDate() + daysUntilMonday);
  nextMonday.setHours(8, 30, 0, 0);

  // 5. Daqui a 30 min
  const in30Min = new Date(now.getTime() + 30 * 60 * 1000);

  // 6. Hoje às 14:00 (se ainda for antes das 13:45) ou Hoje às 16:00 (se antes das 15:45)
  const todayAfternoon = new Date(now.getTime());
  todayAfternoon.setHours(14, 0, 0, 0);
  if (todayAfternoon.getTime() <= now.getTime() + 15 * 60 * 1000) {
    todayAfternoon.setHours(16, 0, 0, 0);
  }

  const presets = [
    {
      id: 'next_business',
      label: 'Próximo Horário Comercial',
      sublabel: formatScheduledShortPtBr(nextBusiness, now),
      date: nextBusiness,
      isBusinessBadge: true
    },
    {
      id: 'tomorrow_morning',
      label: 'Amanhã de Manhã (08:30)',
      sublabel: formatScheduledShortPtBr(tomorrowMorning, now),
      date: tomorrowMorning,
      isBusinessBadge: tomorrowMorning.getDay() >= 1 && tomorrowMorning.getDay() <= 5
    },
    {
      id: 'tomorrow_afternoon',
      label: 'Amanhã à Tarde (14:00)',
      sublabel: formatScheduledShortPtBr(tomorrowAfternoon, now),
      date: tomorrowAfternoon,
      isBusinessBadge: tomorrowAfternoon.getDay() >= 1 && tomorrowAfternoon.getDay() <= 5
    },
    {
      id: 'next_monday',
      label: 'Próxima Segunda (08:30)',
      sublabel: formatScheduledShortPtBr(nextMonday, now),
      date: nextMonday,
      isBusinessBadge: true
    },
    {
      id: 'in_30m',
      label: 'Daqui a 30 minutos',
      sublabel: formatScheduledShortPtBr(in30Min, now),
      date: in30Min,
      isBusinessBadge: isWithinBusinessHours(in30Min).isBusinessHours
    }
  ];

  if (todayAfternoon.getTime() > now.getTime() + 15 * 60 * 1000) {
    presets.splice(1, 0, {
      id: 'today_afternoon',
      label: `Hoje à Tarde (${pad2(todayAfternoon.getHours())}:00)`,
      sublabel: formatScheduledShortPtBr(todayAfternoon, now),
      date: todayAfternoon,
      isBusinessBadge: isWithinBusinessHours(todayAfternoon).isBusinessHours
    });
  }

  return presets;
}

const WEEKDAYS_SHORT = ['Dom', 'Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb'];

export function formatScheduledShortPtBr(dateInput, nowInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  if (Number.isNaN(d.getTime())) return 'Horário inválido';

  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const tomorrow = new Date(now.getTime());
  tomorrow.setDate(tomorrow.getDate() + 1);
  const isTomorrow =
    d.getFullYear() === tomorrow.getFullYear() &&
    d.getMonth() === tomorrow.getMonth() &&
    d.getDate() === tomorrow.getDate();

  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  const dm = `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}`;
  const wk = WEEKDAYS_SHORT[d.getDay()];

  if (sameDay) return `Hoje (${dm}) às ${hm}`;
  if (isTomorrow) return `Amanhã (${wk}, ${dm}) às ${hm}`;
  return `${wk}, ${dm} às ${hm}`;
}

export function formatScheduledCountdownPtBr(dateInput, nowInput = new Date()) {
  const d = dateInput instanceof Date ? dateInput : new Date(dateInput);
  const now = nowInput instanceof Date ? nowInput : new Date(nowInput);
  if (Number.isNaN(d.getTime())) return '';

  const diffMs = d.getTime() - now.getTime();
  if (diffMs <= 0) return 'Disparando agora...';

  const totalMin = Math.ceil(diffMs / 60000);
  if (totalMin < 60) return `em ${totalMin} min`;

  const hours = Math.floor(totalMin / 60);
  const mins = totalMin % 60;
  if (hours < 24) {
    return mins > 0 ? `em ${hours}h ${mins}m` : `em ${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const remHours = hours % 24;
  return remHours > 0 ? `em ${days}d ${remHours}h` : `em ${days} dia(s)`;
}
