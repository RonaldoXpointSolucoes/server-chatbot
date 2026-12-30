/**
 * Multi-Tenant SaaS HR Workforce, Operational Mind-Map & 5x2 Monthly Schedule UI Module.
 *
 * Pure props-driven React components backed by `src/utils/hrWorkforceEngine.mjs` and
 * `src/types/hrWorkforce.ts` so `ChecklistHrPlanner.tsx` can wire workspace state and
 * async persistence (`hrWorkforceService.ts`) cleanly.
 *
 * Exported Components & Prop Contracts:
 * - `HrWorkforceRosterTab` (`HrWorkforceRosterTabProps`):
 *   Executive KPIs (Headcount vs. Vacancies, CLT 5x2 Legal Normal vs. Daily/Monthly Overtime,
 *   Base Payroll + Overtime Cost), Sector/Status filters, preserved Totem PIN & Chat badges,
 *   pulsing Open Vacancy hire CTA, inline 1-click salary update, and Cards/Table view modes.
 * - `HrRoadmapMindMapTab` (`HrRoadmapMindMapTabProps`):
 *   Interactive hierarchical Mind-Map tree (Company -> Sectors -> Shifts -> Slots/Vacancies -> Checklists),
 *   Sector 5x2 rotation bottleneck diagnosis (71.4% active ratio & uncovered operating windows),
 *   Priority Hiring Roadmap Queue, Open-Vacancy Checklist Tasks at Risk, and generic SaaS Headcount Sizing Calculator.
 * - `HrMonthlyScheduleTab` (`HrMonthlyScheduleTabProps`):
 *   Empty-by-default (`draft_empty`) unlocked monthly matrix (`01`..`31` grouped by sector),
 *   1-click editable 5x2 simulator, 1st-week replication, collaborator day swap, 1-click clear/reset,
 *   interactive Day & Relief Inspector (`quem cobre quem` via `suggestReliefCandidates` & `assignOffDayRelief`),
 *   and live Monthly Schedule Audit panel (leadership double-off collisions, uncovered off-days, actual HE & payroll).
 * - `HrSlotEditorModal` (`HrSlotEditorModalProps`, `HrSlotUpsertPayload`, `HrCollaboratorProfileOption`, `HrCargoOption`, `HrSectorRecord`):
 *   Create/edit hired or open-vacancy positions with live Legal vs. Contractual daily/monthly HE & salary preview.
 * - `HrHireVacancyModal` (`HrHireVacancyModalProps`, `HrHireVacancyPayload`):
 *   1-click hiring modal linking an existing collaborator profile (preserving PIN/Chat access) or registering a new collaborator.
 * - `HrSectorHoursModal` (`HrSectorHoursModalProps`, `HrSectorOperatingHoursPatch`, `HrCreateSectorPayload`):
 *   Configure sector operating hours, operating days, minimum active headcount, and create new SaaS sectors.
 */

export {
  HrWorkforceRosterTab,
  type HrWorkforceRosterTabProps
} from './HrWorkforceRosterTab';

export {
  HrRoadmapMindMapTab,
  type HrRoadmapMindMapTabProps
} from './HrRoadmapMindMapTab';

export {
  HrMonthlyScheduleTab,
  type HrMonthlyScheduleTabProps
} from './HrMonthlyScheduleTab';

export {
  HrSlotEditorModal,
  type HrSlotEditorModalProps,
  type HrSlotUpsertPayload,
  type HrCollaboratorProfileOption,
  type HrCargoOption,
  type HrSectorRecord
} from './HrSlotEditorModal';

export {
  HrHireVacancyModal,
  type HrHireVacancyModalProps,
  type HrHireVacancyPayload
} from './HrHireVacancyModal';

export {
  HrSectorHoursModal,
  type HrSectorHoursModalProps,
  type HrSectorOperatingHoursPatch,
  type HrCreateSectorPayload
} from './HrSectorHoursModal';

export {
  HrEstablishmentOnboardingModal,
  computeEstablishmentReadinessDiagnostics,
  type HrEstablishmentOnboardingModalProps,
  type EstablishmentReadinessDiagnostics
} from './HrEstablishmentOnboardingModal';
